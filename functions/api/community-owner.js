import { json, err, validId, requireStorage, LIMITS, findCommunityRecord, moveCommunityRecord, writeCommunityRecord,
  normalizeCommunityRecord, hasPublicHistory, rebuildCommunityAfterWrite, recoverLegacyPublicHistory, imageUrl, normalizeImageFile } from '../_lib.js';
import { notifyCommunitySubmission, queueCommunityNotification } from '../_community-notify.js';
import { aiRejected, appealFields, matchesOwnerToken, ownerReceipt, restorable, withdrawSubmission } from '../_community-owner.js';
import { currentModerationMode, ownerReviewStage } from '../_community-moderation.js';
import { amendmentMode, applyApprovedEdit, applyPendingEdit, notifyAmendment, parseOwnerEdit } from '../_community-amendment.js';
import { submissionOwner, submissionOwnerLink, submissionSession } from '../_account-submissions.js';
import { nsfwZoneEnabled, safeForActivity, zoneNsfwEntry } from '../_community-hub.js';
import { sessionHeaders } from '../_account.js';
import { countPending } from '../_store.js';
import { attachWorkStats } from '../_work-stats.js';
import { returnSources, validateReturnSources } from '../_community-return-sources.js';
import { reservePendingSlot, releasePendingSlot } from '../_submission_guards.js';

const ACTIONS = ['status', 'draft', 'edit', 'discard', 'withdraw', 'appeal', 'dismiss', 'restore'];

export async function onRequestPost(context) {
  const { request, env } = context;
  const unavailable = requireStorage(env);
  if (unavailable) return unavailable;
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '')?.[1];
  let body;
  try { body = await request.json(); } catch { return err('请求格式无效'); }
  if (typeof body?.id !== 'string' || !validId(body.id)) return err('投稿凭据无效', 403);
  try {
    const session = token ? null : await submissionSession(env, request);
    if (!token && !session) return err('缺少本次投稿的管理凭据', 403);
    let found = await findCommunityRecord(env, body.id);
    // 永久删除后没有凭据可核对；单独回 GONE，前端据此清掉本机凭据，不再当成可加入账号的稿。
    if (!found) return json({ ok: false, code: 'GONE', error: '这篇投稿已被永久删除' }, 410);
    let account = session;
    if (!await matchesOwnerToken(token, found.record.ownerDigest)) {
      if (token) account = await submissionSession(env, request);
      if (!account || await submissionOwner(env, body.id) !== account.userId) return err('投稿凭据无效', 403);
    }
    const receipt = async item => {
      const [mode, amendment] = await Promise.all([currentModerationMode(env), amendmentMode(env)]);
      const result = ownerReceipt(item, await ownerReviewStage(item, mode), amendment);
      await attachWorkStats(env, [result]);
      return json({ ok: true, ...result }, 200, sessionHeaders(account));
    };
    if (!ACTIONS.includes(body.action)) return err('未知投稿操作');
    if (body.action === 'status') return await receipt(found);
    // 子处理函数的失败要落到下面的 catch，所以都 await。
    if (body.action === 'appeal') return await (found.status === 'approved' ? appealAmendment(context, found, receipt) : appeal(context, found, receipt));
    if (body.action === 'withdraw') {
      found = await withdrawSubmission(env, found);
      // 写权威记录成功、更新公开列表失败后，重复撤回只需再同步列表。
      await rebuildCommunityAfterWrite(env);
      return receipt(found);
    }
    // 只有登录投稿时选署名的那个账号能改署名；认领、后台关联的稿一律用账号署名。
    const byline = async () => {
      if (found.record.anonymizedAt) return false;
      const owner = account || await submissionSession(env, request);
      if (!owner) return false;
      const link = await submissionOwnerLink(env, found.record.id);
      return link?.userId === owner.userId && link.via === 'submit';
    };
    if (body.action === 'draft') return await draft(context, found, byline, account);
    if (body.action === 'discard') return await discard(context, found, receipt);
    if (body.action === 'dismiss') return await dismiss(context, found, receipt);
    if (body.action === 'restore') return await restore(context, found, receipt);
    return await edit(context, found, body, byline, receipt);
  } catch (error) {
    if (error.publicSyncFailed) return err(error.message, error.status);
    return err(error.status === 409 ? '审核状态刚刚变化，刷新后重试' : '暂时未能确认结果，刷新后重试', error.status || 503);
  }
}

const editable = found => !found.record.withdrawnAt && ['approved', 'pending'].includes(found.status);

// 编辑表单的起始值：公开稿有修改（待审或未通过）就从修改接着改。
async function draft({ env }, found, byline, account) {
  if (!editable(found)) return err('此状态不能编辑', 409);
  const record = found.record;
  const pending = record.amendment?.fields || {};
  const showImages = safeForActivity(record) || (zoneNsfwEntry(record) && await nsfwZoneEnabled(env));
  const nsfw = !safeForActivity(record);
  return json({
    ok: true, id: record.id, status: found.status, scope: found.status === 'pending' ? 'full' : 'amend', nsfw,
    createdAt: record.createdAt, firstPublishedAt: Number(record.firstPublishedAt) || 0,
    fields: {
      title: pending.title ?? record.title, tags: pending.tags ?? record.tags, comment: pending.comment ?? record.comment,
      category: record.category[0], coverIndex: record.coverIndex, anonymous: Boolean(record.anonymous || record.anonymizedAt),
      returnSourceIds: returnSources(record),
    },
    canByline: await byline(),
    // 公开版的三段文字：编辑区据此说明哪些改动要审核。
    ...(found.status === 'approved' && { published: { title: record.title, tags: record.tags, comment: record.comment } }),
    prompt: record.prompt, negative: record.negative,
    characters: (record.characterPrompts || []).length,
    images: record.images.map(image => showImages ? (image.key ? imageUrl(env, image.key) : normalizeImageFile(image.file)) : ''),
    limits: { title: LIMITS.title, tags: LIMITS.tagCount, comment: LIMITS.comment, prompt: LIMITS.prompt, negative: LIMITS.negative },
  }, 200, sessionHeaders(account));
}

async function edit(context, found, body, byline, receipt) {
  const { env } = context;
  const parsed = parseOwnerEdit(body);
  if (parsed.error) return err(parsed.error);
  const fields = parsed.fields;
  found = await recoverLegacyPublicHistory(env, found);
  if (!editable(found)) {
    if (hasPublicHistory(found.record)) await rebuildCommunityAfterWrite(env);
    return err('此状态不能编辑', 409);
  }
  if ('anonymous' in fields) {
    if (fields.anonymous === Boolean(found.record.anonymous || found.record.anonymizedAt)) delete fields.anonymous;
    else if (!await byline()) return err('只有投稿时登录的账号能改署名', 403);
  }
  if ('returnSourceIds' in fields) {
    const error = await validateReturnSources(env, found.record, fields.returnSourceIds, { edit: true });
    if (error) return err(error);
  }
  const now = Date.now();
  if (found.status === 'pending') {
    const result = applyPendingEdit(found.record, fields, now);
    if (result.error) return err(result.error);
    const before = JSON.stringify({ ...normalizeCommunityRecord(found.record, 'pending'), updatedAt: 0 });
    const after = JSON.stringify({ ...normalizeCommunityRecord(result.record, 'pending'), updatedAt: 0 });
    if (before === after) {
      if (hasPublicHistory(found.record)) await rebuildCommunityAfterWrite(env);
      return receipt(found);
    }
    // 内容摘要变了，机审会重新审这篇。
    const saved = await writeCommunityRecord(env, 'pending', result.record, found);
    if (hasPublicHistory(saved)) await rebuildCommunityAfterWrite(env);
    return receipt({ status: 'pending', record: saved });
  }
  const result = applyApprovedEdit(found.record, fields, { now });
  if (result.error) return err(result.error, result.status || 400);
  if (result.unchanged) {
    // 上一次即时改动已保存、公开列表没同步成：同样的请求再来一次时补上。
    if (['category', 'coverIndex', 'anonymous', 'returnSourceIds'].some(key => key in fields)) await rebuildCommunityAfterWrite(env);
    return receipt(found);
  }
  const saved = await writeCommunityRecord(env, 'approved', result.record, found);
  if (result.instant) await rebuildCommunityAfterWrite(env);
  if (result.amendment === 'created') await defer(context, notifyAmendment(env, saved));
  return receipt({ status: 'approved', record: saved });
}

// 放弃修改：待审的、未通过的都可以去掉，广场一直是原版。
async function discard({ env }, found, receipt) {
  if (found.status !== 'approved' || found.record.withdrawnAt || !found.record.amendment) return receipt(found);
  const { amendment: _amendment, ...record } = found.record;
  const saved = await writeCommunityRecord(env, 'approved', { ...record, updatedAt: Date.now() }, found);
  return receipt({ status: 'approved', record: saved });
}

// 已撤回的稿：作者从「我的投稿」移除。只记时间，记录和图片留给后台。
async function dismiss({ env }, found, receipt) {
  if (!found.record.withdrawnAt) return err('只有已撤回的投稿可以移除', 409);
  if (found.record.ownerDismissedAt) return receipt(found);
  const saved = await writeCommunityRecord(env, found.status, { ...found.record, ownerDismissedAt: Date.now() }, found);
  return receipt({ status: found.status, record: saved });
}

// 已撤回的稿：作者恢复后回到待审，按现行规则重审（记 rerunAt，内容没变机审也再审一遍）。
// 公开过的稿保留首发时间；请求过人工复审的稿仍只交给维护者。
async function restore(context, found, receipt) {
  const { env } = context;
  if (!restorable(found.record)) return err('只有撤回前在审核或已公开的投稿可以恢复', 409);
  const count = await countPending(env, 'community', LIMITS.pendingMax);
  if (count >= LIMITS.pendingMax) return err('待审队列已满，稍后再试', 429);
  const slot = await reservePendingSlot(env, { queue: 'community', pendingCount: count, max: LIMITS.pendingMax });
  if (slot && !slot.reserved) return err('待审队列已满，稍后再试', 429);
  const now = Date.now();
  const moderation = found.record.moderation;
  let saved;
  try {
    saved = await moveCommunityRecord(env, found, 'pending', { now, rebuild: false, fields: {
      withdrawnAt: 0, deletedAt: 0, hiddenAt: 0, restoredAt: now, ...(moderation && { moderation: { ...moderation, rerunAt: now } }),
    } });
  } catch (error) {
    if (error.status === 409 || error.canonicalNotAttempted) await releasePendingSlot(env, { queue: 'community', id: slot?.id });
    throw error;
  }
  await defer(context, notifyCommunitySubmission(env, saved));
  return receipt({ status: 'pending', record: saved });
}

// 修改被 AI 退回：作者可以请求一次人工复审，回到待审交给维护者，机审不再碰。
async function appealAmendment(context, found, receipt) {
  const amendment = found.record.amendment;
  if (found.record.withdrawnAt || amendment?.appeal) return err('这份修改已经请求过人工复审', 409);
  if (amendment?.state !== 'rejected' || amendment.by !== 'ai') return err('只有 AI 机审退回的修改可以请求人工复审', 409);
  const saved = await writeCommunityRecord(context.env, 'approved',
    { ...found.record, amendment: { ...amendment, state: 'pending', appeal: { at: Date.now() } } }, found);
  await defer(context, notifyAmendment(context.env, saved, 'amendment_appeal'));
  return receipt({ status: 'approved', record: saved });
}

// AI 自动退回的稿，作者可以请求一次人工复审：回到待审，交给维护者。
async function appeal(context, found, receipt) {
  const { env } = context;
  if (found.record.withdrawnAt || found.status !== 'rejected') {
    if (found.record.appeal) return err('这篇已经请求过人工复审', 409);
    return err('只有 AI 审核退回的投稿可以请求人工复审', 409);
  }
  if (found.record.appeal) return err('这篇已经请求过人工复审', 409);
  if (!aiRejected(found.record, found.status)) return err('只有 AI 审核退回的投稿可以请求人工复审', 409);
  const count = await countPending(env, 'community', LIMITS.pendingMax);
  if (count >= LIMITS.pendingMax) return err('待审队列已满，稍后再试', 429);
  const slot = await reservePendingSlot(env, { queue: 'community', pendingCount: count, max: LIMITS.pendingMax });
  if (slot && !slot.reserved) return err('待审队列已满，稍后再试', 429);
  let saved;
  try {
    saved = await moveCommunityRecord(env, found, 'pending', { fields: appealFields(found.record, Date.now()), rebuild: false });
  } catch (error) {
    if (error.status === 409 || error.canonicalNotAttempted) await releasePendingSlot(env, { queue: 'community', id: slot?.id });
    throw error;
  }
  await defer(context, queueCommunityNotification(env, saved, 'appeal'));
  return receipt({ status: 'pending', record: saved });
}

// 有 waitUntil 就放到响应之后；本机测试没有，就地等完。
function defer(context, promise) {
  if (typeof context.waitUntil === 'function') context.waitUntil(promise);
  else return promise;
}
