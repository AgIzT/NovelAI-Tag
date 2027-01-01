'use strict';

// 共创机审接口：土耳其服务器凭 COMMUNITY_MODERATOR_TOKEN 拉待审稿、取待审稿的原图、写回结论。
// 口令只能碰待审稿；通过、退回是否真的执行由审核页开关决定，服务器自己只能把「自动处理」降成「只给建议」。
// NSFW 区开着时，常规区判成 NSFW 的账号稿由这里改投到 NSFW 区（只改 nsfw 和 zoneMovedAt，仍是待审）。
// 唯一例外是 originals：给已有稿件标「原图被改过」（去掉标识）、补标「重绘/放大」，或让服务器重读原图、读不出参数就去掉标注；
// 都不会伪造已验证，也不动别的字段。

import {
  json, err, requireScopedToken, requireStorage, validId, cleanLine, normImageParams, PARAMS_DERIVED,
  findCommunityRecord, writeCommunityRecord, moveCommunityRecord, hasPublicHistory, rebuildCommunityAfterWrite,
  communityDuplicateHints, listCommunityRecords, setImageModel, defaultSubmissionTitle, DEFAULT_COMMUNITY_CATEGORY, PROTECTED_COMMUNITY_MEDIA_PREFIX,
} from '../../../_lib.js';
import {
  readModerationSettings, writeModerationSettings, touchModerationHeartbeat, moderationCandidates, moderationReviewProtocol,
  moderationDigest, normalizeModeration, serveCommunityAsset, prepareModerationPublication, repairModerationPublications,
  MODERATION_REJECT_REASONS, MODERATION_REVIEW_PROTOCOL, MODERATION_NSFW_PROTOCOL,
} from '../../../_community-moderation.js';
import { nsfwZoneEnabled } from '../../../_community-hub.js';
import { ImageStreamError, readStreamParams } from '../../../_params_stream.js';
import { submissionOwner } from '../../../_account-submissions.js';
import { accountsReady } from '../../../_account.js';
import { NSFW_ZONE_GUEST_REJECTED } from '../../../../site/assets/community/constants.js';
import { queueCommunityNotification, sendModerationAlert } from '../../../_community-notify.js';
import { APPEAL_REASON } from '../../../_community-owner.js';
import { amendmentCandidates, applyAmendmentResult, finishAmendmentRun, readAmendmentSettings, mergeAmendment } from '../../../_community-amendment.js';
import { moderationItem, moderationProtocolFor } from '../../../_community-moderation.js';
import { listAmendmentRecords, requireWritable } from '../../../_store.js';
import { attachStyleContext, readStyleReview } from '../../../_community-style-review.js';

const TOKEN_ENV = 'COMMUNITY_MODERATOR_TOKEN';
const MAX_ITEMS = 10;
const MAX_RESULTS = 20;

export async function onRequestGet(context) {
  const denied = await requireScopedToken(context, TOKEN_ENV);
  if (denied) return denied;
  const noStorage = requireStorage(context.env);
  if (noStorage) return noStorage;

  // 迁移备份不能成为机审队列或审核图片来源。独立心跳仍允许报告服务状态。
  try { await requireWritable(context.env); }
  catch (error) { return err(error.message, error.status || 503); }
  const route = routeName(context);
  if (route === 'asset') return pendingAsset(context);
  // 旧服务不带版本，保持协议 3 的既有流程。已登记的新版进程在换版空窗不能按旧顺序领新稿。
  // 已领任务的取图和写回仍走原来的稿件版本校验。
  const applied=context.request.headers.get('x-moderation-configuration');
  if(applied!==null) {
    try {
      const latest=await context.env.COMMUNITY_DB.prepare(`SELECT json_extract(manifest,'$.applied.review') AS v
        FROM ai_versions WHERE state='live' ORDER BY version DESC LIMIT 1`).first();
      if(applied!==String(latest?.v||0))return err('模型配置正在切换，请按新版重新领取',409);
    } catch {return err('暂时不能核对审核配置',503);}
  }
  if (route === 'amendments') return amendmentQueue(context);
  if (route) return err('未知审核接口', 404);

  const env = context.env;
  const protocol = moderationReviewProtocol(context.request);
  if (protocol < MODERATION_REVIEW_PROTOCOL) await touchModerationHeartbeat(env.STRINGS_BUCKET, context.request);
  try { await repairModerationPublications(env); }
  catch { console.warn(JSON.stringify({ event: 'community_moderation_projection_retry_failed' })); }
  const settings = await readModerationSettings(env.STRINGS_BUCKET);
  // 关着时不给稿件，服务器也就不会花钱调模型。
  // 回报服务器自己用的协议号（2 或 3）；更旧的服务器照旧拿到 2，知道该更新了。
  const served = Math.max(protocol, MODERATION_REVIEW_PROTOCOL);
  const url = new URL(context.request.url);
  const zone = url.searchParams.get('zone') || '';
  if (zone && !['safe', 'nsfw'].includes(zone)) return err('分区无效');
  if (settings.mode === 'off') return json({ ok: true, protocol: served, mode: 'off', pendingTotal: 0, items: [], ...(zone && { zone }) });
  const limit = Math.max(1, Math.min(MAX_ITEMS, Math.floor(Number(url.searchParams.get('limit')) || MAX_ITEMS)));
  const { pendingTotal, items } = await moderationCandidates(env, limit, protocol, zone);
  if (context.request.headers.get('x-moderation-style') === '1') await attachStyleContext(env, items);
  const revisions = await imageRevisions(env, limit - items.length, protocol, zone);
  return json({ ok: true, protocol: served, mode: settings.mode, pendingTotal: pendingTotal + revisions.length,
    ...(zone && { zone }), items: items.concat(revisions) });
}

export async function onRequestPost(context) {
  const denied = await requireScopedToken(context, TOKEN_ENV);
  if (denied) return denied;
  const noStorage = requireStorage(context.env);
  if (noStorage) return noStorage;

  const route = routeName(context);
  const protocol = moderationReviewProtocol(context.request);
  if (route === 'heartbeat') {
    if (protocol < MODERATION_REVIEW_PROTOCOL) return err('机审程序需要更新', 409);
    const bucket = context.env.STRINGS_BUCKET;
    if (!await touchModerationHeartbeat(bucket, context.request)) return err('心跳写入失败', 503);
    const settings = await readModerationSettings(bucket);
    return json({ ok: true, protocol, mode: settings.mode });
  }
  let body;
  try { body = await context.request.json(); } catch { return err('请求格式错误'); }
  try { await requireWritable(context.env); }
  catch (error) { return err(error.message, error.status || 503); }
  if (route === 'downgrade') return downgrade(context, body);
  if (route === 'amendments') return amendmentResults(context, body);
  if (route === 'originals') return originalMarks(context, body);
  if (route) return err('未知审核接口', 404);

  const env = context.env;
  const results = Array.isArray(body?.results) ? body.results.slice(0, MAX_RESULTS) : [];
  if (!results.length) return err('没有要写回的结论');
  const settings = await readModerationSettings(env.STRINGS_BUCKET);
  const run = { protocol, publications: [], hold: null, duplicateIds: null, nsfwZone: null };
  const out = [];
  for (const result of results) {
    try {
      out.push(await applyResult(env, settings, result, run));
    } catch (e) {
      out.push({ id: cleanLine(result?.id, 40), ok: false, status: e.status || 503, error: e.message || '写回失败' });
    }
  }
  let syncError = '';
  if (run.publications.length) {
    try { await repairModerationPublications(env, [...new Set(run.publications)]); }
    catch (e) { syncError = e.message || '公开列表同步未确认'; }
  }
  if (run.hold) await defer(context, queueCommunityNotification(env, run.hold, 'hold'));
  if (run.amendmentHold) await defer(context, queueCommunityNotification(env, run.amendmentHold, 'amendment_hold'));
  return json({ ok: true, mode: settings.mode, results: out, ...(syncError && { syncError }) });
}

// 服务器拿到的 revision 和现在的对不上，说明作者撤回、改稿或维护者已经处理过：这次结论作废。
async function applyResult(env, settings, input, run) {
  const id = String(input?.id || '');
  if (!validId(id)) throw httpError('无效的内容 id');
  const { mode } = settings;
  const bucket = env.STRINGS_BUCKET;
  const found = await findCommunityRecord(env, id, ['pending', 'approved', 'rejected']);
  const revision = Number(input.revision);
  if (!found || found.record.withdrawnAt) throw httpError('稿件已不在待审，结论作废', 409);
  if (found.status === 'approved' && found.record.amendment?.artwork) {
    return applyImageRevision(env, settings, found, input, run);
  }
  if (found.status !== 'pending') {
    const saved = found.record.moderation;
    const status = saved?.applied === 'approve' ? 'approved' : 'rejected';
    if (!saved || found.status !== status || found.revision !== revision + 1
      || saved.sourceRevision !== revision || saved.applied !== input.decision) {
      throw httpError('稿件已不在待审，结论作废', 409);
    }
    if (saved.applied === 'approve') {
      const publication = await prepareModerationPublication(bucket, id, revision, { alreadyCommitted: true });
      if (publication) run.publications.push(publication);
    }
    return { id, ok: true, decision: saved.decision, applied: saved.applied };
  }
  if (revision !== Number(found.revision || 0)) throw httpError('稿件已更新，结论作废', 409);
  if (mode === 'off') throw httpError('机审已关闭，结论未写入', 409);

  const digest = await moderationDigest(found.record);
  const currentProtocol = run.protocol >= MODERATION_REVIEW_PROTOCOL;
  if (currentProtocol && input.digest !== digest) throw httpError('稿件摘要已更新，结论作废', 409);
  const moderation = normalizeModeration(input, { digest, mode });
  moderation.sourceRevision = revision;
  moderation.protocol = run.protocol;
  const style = await readStyleReview(env, run, found.record, input);
  if (style) moderation.styleReview = style;
  // NSFW 区：NSFW 稿不按尺度退回。常规区的稿判成 NSFW、NSFW 区又开着时，记下「建议改投 NSFW 区」。
  if (moderation.decision === 'reject' && moderation.rejectCode === 'scale') {
    if (found.record.nsfw) holdForReview(moderation, 'NSFW 区的稿不按尺度退回，等待人工处理');
    else if (run.nsfwZone ??= await nsfwZoneEnabled(env)) moderation.suggestZone = 'nsfw';
  }
  // 维护者通过过的稿件，作者改说明回到待审时，机审不替他推翻原来的决定。
  if (moderation.decision === 'reject' && hasPublicHistory(found.record)) {
    holdForReview(moderation, '这篇曾经公开过，退回交给人工');
  }
  // 作者请求过人工复审的稿，机审结论只作参考。
  if (found.record.appeal && moderation.decision !== 'hold') holdForReview(moderation, APPEAL_REASON);
  if (mode === 'enforce') {
    if (!currentProtocol) {
      holdForReview(moderation, '机审程序需要更新，等待人工处理');
    } else if (moderation.decision === 'approve' && found.record.images.some(image => image.contentHash)) {
      // 取稿后可能又有同图提交。写回时以当前队列为准，每批只算一次。
      run.duplicateIds ||= await duplicatePendingIds(env);
      if (run.duplicateIds.has(id)) holdForReview(moderation, '发现相同图片，等待人工核对');
    }
  }
  const zoneMove = mode === 'enforce' && moderation.decision === 'reject' && moderation.suggestZone === 'nsfw'
    && await zoneMoveAllowed(env, id, run.protocol, moderation);
  const record = { ...found.record, moderation, ...(currentProtocol && paramsRecheck(found.record, input.params)) };
  const base = { id, ok: true, decision: moderation.decision };
  // 本条进入写入阶段后可以完成，开关变动会阻止批次内随后到达写入点的稿件。
  const checkMode = async () => {
    const current = await readModerationSettings(bucket);
    if (current.mode !== mode || current.etag !== settings.etag) throw httpError('机审设置已更新，结论未写入', 409);
  };

  if (zoneMove) {
    // 改投后摘要跟着变，下一轮取稿按 NSFW 区规则重审；这一步不推转人工通知。
    holdForReview(moderation, '判为 NSFW，已改投 NSFW 区，等待重新机审');
    await checkMode();
    await writeCommunityRecord(env, 'pending', { ...record, nsfw: true, zoneMovedAt: moderation.checkedAt }, found);
    return { id, ok: true, decision: moderation.decision, applied: 'zone' };
  }

  if (mode !== 'enforce' || moderation.decision === 'hold') {
    await checkMode();
    const saved = await writeCommunityRecord(env, 'pending', record, found);
    if (mode === 'enforce') run.hold = run.hold || saved;
    return { ...base, applied: '' };
  }

  const now = moderation.checkedAt;
  if (moderation.decision === 'approve') {
    const fields = { ...record, reviewedAt: now, publishedAt: now, hiddenAt: 0, deletedAt: 0 };
    const current = (record.category || [])[0] || DEFAULT_COMMUNITY_CATEGORY;
    const suggested = moderation.suggestedCategory;
    // 投稿人选了具体分类的照旧；留在默认分类的换成模型建议的，标题也是默认的就跟着换。
    if (current === DEFAULT_COMMUNITY_CATEGORY && suggested && suggested !== current) {
      fields.category = [suggested];
      if (record.title === defaultSubmissionTitle({ category: [current] })) fields.title = defaultSubmissionTitle({ category: [suggested] });
      moderation.categoryFrom = current;
    }
    moderation.applied = 'approve';
    const publication = await prepareModerationPublication(bucket, id, revision);
    await checkMode();
    await moveCommunityRecord(env, found, 'approved', { now, fields, rebuild: false });
    run.publications.push(publication);
    return { ...base, applied: 'approve', ...(fields.category !== record.category && { category: fields.category[0] }) };
  }

  moderation.applied = 'reject';
  await checkMode();
  await moveCommunityRecord(env, found, 'rejected', {
    now,
    fields: {
      ...record,
      adminNote: record.adminNote || cleanLine(`机审退回：${moderation.reasons.join('；') || moderation.rejectCode}`, 200),
      // 建议改投却走到退回的只有游客稿：NSFW 区只收账号稿。
      publicReason: moderation.suggestZone === 'nsfw' ? NSFW_ZONE_GUEST_REJECTED : MODERATION_REJECT_REASONS[moderation.rejectCode],
    },
    rebuild: false,
  });
  return { ...base, applied: 'reject' };
}

// 局部图文修改和单图稿换图走与投稿相同的看图协议。整组换图、人工复审、旧协议都不可自动更新公开作品。
function canReviewImages(record, protocol) {
  const a = record?.amendment;
  return a?.state === 'pending' && a.artwork && !a.allReplaced && !a.appeal && !a.moderation
    && !record.withdrawnAt && protocol >= moderationProtocolFor(record);
}

async function imageRevisions(env, limit, protocol, zone) {
  if (limit <= 0 || protocol < MODERATION_REVIEW_PROTOCOL || (await readAmendmentSettings(env.STRINGS_BUCKET)).mode === 'off') return [];
  const matches = row => canReviewImages(row, protocol) && (!zone || !!row.nsfw === (zone === 'nsfw'));
  const rows = (await listAmendmentRecords(env)).filter(matches)
    .sort((a, b) => a.amendment.at - b.amendment.at).slice(0, limit);
  const items = [];
  for (const row of rows) {
    const found = await findCommunityRecord(env, row.id, ['approved']);
    if (!matches(found?.record)) continue;
    const record = mergeAmendment(found.record);
    delete record.moderation;
    items.push(moderationItem({ ...found, record }, await moderationDigest(record)));
  }
  return items;
}

async function applyImageRevision(env, settings, found, input, run) {
  const current = found.record.amendment;
  const id = found.record.id;
  const review = await readAmendmentSettings(env.STRINGS_BUCKET);
  const revision = Number(found.revision || 0);
  const candidate = mergeAmendment(found.record);
  const digest = await moderationDigest(candidate);
  if (!canReviewImages(found.record, run.protocol) || review.mode === 'off' || settings.mode === 'off'
      || Number(input.revision) !== revision || input.digest !== digest) {
    throw httpError('修改已更新或需要人工审核，结论作废', 409);
  }
  const mode = review.mode === 'enforce' && settings.mode === 'enforce' ? 'enforce' : 'shadow';
  const moderation = normalizeModeration(input, { digest, mode });
  const complete = candidate.images.every((_, i) => moderation.images.some(v => v.index === i && v.outcome === 'approve'));
  if (moderation.decision === 'approve' && !complete) holdForReview(moderation, '逐图结论不完整，请人工核对');
  if (mode === 'enforce' && moderation.decision === 'approve') {
    const pending = await listCommunityRecords(env, 'pending');
    const [hints] = await communityDuplicateHints(env, [candidate], [...pending, candidate], true);
    if (hints?.duplicateImages?.length) holdForReview(moderation, '发现相同图片，等待人工核对');
  }
  const approve = mode === 'enforce' && moderation.decision === 'approve';
  const publication = approve && await prepareModerationPublication(env.STRINGS_BUCKET, id, revision);
  const [latest, amended] = await Promise.all([readModerationSettings(env.STRINGS_BUCKET), readAmendmentSettings(env.STRINGS_BUCKET)]);
  if (settings.etag !== latest.etag || review.etag !== amended.etag || latest.mode !== settings.mode || amended.mode !== review.mode) {
    throw httpError('审核设置已变更，刷新后重试', 409);
  }
  if (approve) {
    await writeCommunityRecord(env, 'approved', { ...candidate, ...paramsRecheck(candidate, input.params) }, found);
    run.publications.push(publication);
  } else {
    // 已公开作品的争议变更留给人工，机审结论只附在修改上，不改变原作品的审核记录。
    const saved = await writeCommunityRecord(env, 'approved', {
      ...found.record, amendment: { ...current, moderation },
    }, found);
    if (mode === 'enforce') run.amendmentHold = saved;
  }
  return { id, ok: true, decision: moderation.decision, applied: approve ? 'approve' : '' };
}

async function duplicatePendingIds(env) {
  const pending = await listCommunityRecords(env, 'pending');
  const reviewed = await communityDuplicateHints(env, pending, pending, true);
  return new Set(reviewed.filter(record => record.duplicateImages?.length).map(record => record.id));
}

const ZONE_SUGGESTION = '建议改投 NSFW 区';

// 自动处理下常规区判成 NSFW 的稿：账号稿改投（返回 true）；游客稿照退回（返回 false，理由换成 NSFW 区只收账号稿）。
// 查不到归属、或服务器还不认得 NSFW 区规则时转人工，由维护者在后台改投。
async function zoneMoveAllowed(env, id, protocol, moderation) {
  let owner;
  try {
    if (!accountsReady(env)) throw new Error('accounts unavailable');
    owner = await submissionOwner(env, id);
  } catch {
    holdForReview(moderation, ZONE_SUGGESTION);
    return false;
  }
  if (!owner) return false;
  if (protocol < MODERATION_NSFW_PROTOCOL) {
    holdForReview(moderation, ZONE_SUGGESTION);
    return false;
  }
  return true;
}

function holdForReview(moderation, reason) {
  moderation.decision = 'hold';
  moderation.rejectCode = '';
  if (!moderation.reasons.includes(reason)) moderation.reasons = [reason, ...moderation.reasons].slice(0, 8);
}

// 服务器读原图隐写的结果，做法同审核页浏览器复检：读到 → 标成已验证；读不到 → 去掉标注和跟着它报上来的模型。只改还没验证过的。
// 条目带 tampered:true 是服务器核出原图被改过：去掉「原图参数」标识（见 _lib.js normImageParams）。
// 条目带 derived:'inpaint'|'upscale' 是服务器核出 NovelAI 重绘或放大：保留参数并补标详情提示。
function paramsRecheck(record, list) {
  if (!Array.isArray(list) || !list.length) return {};
  const images = (record.images || []).map(image => ({ ...image }));
  const next = { images, model: record.model };
  let perImagePrompts = record.perImagePrompts;
  let changed = false;
  for (const entry of list.slice(0, images.length)) {
    const index = Math.floor(Number(entry?.index));
    const image = images[index];
    if (!image?.origKey) continue;
    if (Object.hasOwn(entry, 'params') && image.params?.via === 'stealth' && !image.params.verified && !image.params.tampered) {
      const params = entry.params === null ? null : normImageParams({ ...entry.params, verified: true });
      if (entry.params === null || params?.via === 'stealth') {
        if (params) image.params = params;
        else {
          delete image.params;
          if (image.modelBy !== 'author') setImageModel(next, index);
          perImagePrompts = false;
        }
        changed = true;
      }
    }
    if (entry.tampered === true) {
      if (markTampered(image)) changed = true;
    } else if (PARAMS_DERIVED.includes(entry.derived) && markDerived(image, entry.derived)) {
      changed = true;
    }
  }
  return changed ? { ...next, perImagePrompts } : {};
}

function markTampered(image) {
  if (!image?.origKey || !image.params || image.params.tampered) return false;
  image.params = normImageParams({ ...image.params, tampered: true });
  return true;
}

function markDerived(image, derived) {
  if (!image?.origKey || !image.params || image.params.tampered || !PARAMS_DERIVED.includes(derived)) return false;
  if (image.params.derived === derived) return false;
  image.params = normImageParams({ ...image.params, derived });
  return true;
}

const MAX_MARKS = 50;
const MAX_REREADS = 10; // 重读要从 R2 取整张原图，一次请求限量
const REREAD_VIAS = ['text', 'exif'];

// 重读：服务器用现行识别核心读一遍原图的文本块 / EXIF，读不出生成参数就去掉标注。
// 2026-12-07 之前，截图、修图 App 写的 EXIF UserComment 被误认成 SD-WebUI 参数并记成已验证。
// 只会去掉，读得出就原样保留；隐写要全图像素，这里不碰。返回 cleared / kept / skipped。
async function rereadParams(env, image) {
  const params = image?.params;
  if (!image?.origKey || !params?.verified || params.tampered || !REREAD_VIAS.includes(params.via)) return 'skipped';
  const object = await env.STRINGS_BUCKET.get(image.origKey);
  if (!object?.body) throw httpError('原图不在', 404);
  try { if ((await readStreamParams(object.body)).params) return 'kept'; }
  catch (error) { if (!(error instanceof ImageStreamError)) throw error; }
  delete image.params;
  return 'cleared';
}

// 补查工具（工具箱/共创机审/复查原图签名.bat）给已有稿件标「原图被改过」或补标「重绘/放大」。
// origKey 必须对得上；记录里存了 contentHash 的还要和工具下载到的原图摘要一致，图换过就不标。
async function originalMarks(context, body) {
  const env = context.env;
  const marks = Array.isArray(body?.marks) ? body.marks.slice(0, MAX_MARKS) : [];
  if (!marks.length) return err('没有要写入的标记');
  const results = [];
  let rebuild = false;
  let rereads = 0;
  for (const mark of marks) {
    const id = String(mark?.id || '');
    const index = Math.floor(Number(mark?.index));
    const hasDerived = Object.hasOwn(mark || {}, 'derived') && mark.derived !== undefined && mark.derived !== '';
    const derived = hasDerived ? String(mark.derived) : '';
    const reread = mark?.reread === true;
    const result = { id: cleanLine(id, 40), index: Number.isFinite(index) ? index : -1 };
    try {
      if (!validId(id) || !Number.isFinite(index) || index < 0) throw httpError('无效的标记');
      if (hasDerived && !PARAMS_DERIVED.includes(derived)) throw httpError('无效的标记');
      if (reread && hasDerived) throw httpError('无效的标记');
      if (reread && ++rereads > MAX_REREADS) throw httpError(`一次最多重读 ${MAX_REREADS} 张`);
      const found = await findCommunityRecord(env, id, ['pending', 'approved', 'hidden']);
      if (!found || found.record.withdrawnAt) throw httpError('稿件不在', 404);
      const images = (found.record.images || []).map(image => ({ ...image }));
      const image = images[index];
      if (!image?.origKey || image.origKey !== String(mark.origKey || '')) throw httpError('原图已变化', 409);
      if (image.contentHash && image.contentHash !== String(mark.contentHash || '')) throw httpError('原图已变化', 409);
      const outcome = reread ? await rereadParams(env, image) : '';
      const applied = reread ? outcome === 'cleared' : hasDerived ? markDerived(image, derived) : markTampered(image);
      if (!applied) {
        // 已标过：上次公开列表可能没同步上，工具重发时补一次重建。
        const already = reread ? !image.params
          : hasDerived ? image.params?.derived === derived : Boolean(image.params?.tampered);
        if (found.status === 'approved' && already) rebuild = true;
        results.push({ ...result, ok: true, changed: false, ...(outcome === 'kept' && { kept: true }) });
        continue;
      }
      // 去掉标注后这篇不再每张都有参数，和后台清标注一样关掉逐图提示词
      const next = { ...found.record, images, ...(reread && { perImagePrompts: false }) };
      const saved = await writeCommunityRecord(env, found.status, next, found);
      if (found.status === 'approved' || hasPublicHistory(saved)) rebuild = true;
      results.push({ ...result, ok: true, changed: true });
    } catch (e) {
      results.push({ ...result, ok: false, status: e.status || 503, error: e.message || '写入失败' });
    }
  }
  let syncError = '';
  if (rebuild) {
    try { await rebuildCommunityAfterWrite(env); }
    catch (e) { syncError = e.message || '公开列表同步未确认'; }
  }
  return json({ ok: true, results, ...(syncError && { syncError }) });
}

// 只给服务器读待审稿或可机审修改中的图。
async function pendingAsset(context) {
  const key = String(new URL(context.request.url).searchParams.get('key') || '');
  const id = key.split('/')[2] || '';
  const found = validId(id) ? await findCommunityRecord(context.env, id, ['pending', 'approved']) : null;
  const images = found?.status === 'pending' ? found.record.images
    : canReviewImages(found?.record, moderationReviewProtocol(context.request)) ? found.record.amendment.artwork.images : [];
  const owned = images?.some(image => image.key === key || image.origKey === key);
  if (!owned || (key.startsWith(PROTECTED_COMMUNITY_MEDIA_PREFIX) && (!found.canonical || found.record.withdrawnAt))) {
    return err('只能读取待审稿件的图片', 404);
  }
  return serveCommunityAsset(context.env, key);
}

// 修改审：已公开作品的标题、话题标签、创作说明改动。开关和投稿机审分开，关着时不给，服务器也就不调模型。
async function amendmentQueue(context) {
  const settings = await readAmendmentSettings(context.env.STRINGS_BUCKET);
  if (settings.mode === 'off') return json({ ok: true, mode: 'off', items: [] });
  const url = new URL(context.request.url);
  const limit = Math.max(1, Math.min(MAX_ITEMS, Math.floor(Number(url.searchParams.get('limit')) || MAX_ITEMS)));
  return json({ ok: true, mode: settings.mode, items: await amendmentCandidates(context.env, limit) });
}

async function amendmentResults(context, body) {
  const env = context.env;
  const results = Array.isArray(body?.results) ? body.results.slice(0, MAX_RESULTS) : [];
  if (!results.length) return err('没有要写回的结论');
  const settings = await readAmendmentSettings(env.STRINGS_BUCKET);
  const run = { publications: [], held: [] };
  const out = [];
  for (const result of results) {
    try {
      out.push(await applyAmendmentResult(env, settings, result, run));
    } catch (e) {
      out.push({ id: cleanLine(result?.id, 40), ok: false, status: e.status || 503, error: e.message || '写回失败' });
    }
  }
  const syncError = await finishAmendmentRun(env, run);
  return json({ ok: true, mode: settings.mode, results: out, ...(syncError && { syncError }) });
}

// 服务器每天复跑固定样本，结论和基准对不上就调这里：只能从「自动处理」降到「只给建议」。
async function downgrade(context, body) {
  const bucket = context.env.STRINGS_BUCKET;
  const settings = await readModerationSettings(bucket);
  if (settings.mode !== 'enforce' || !settings.etag) return json({ ok: true, mode: settings.mode, changed: false });
  const note = cleanLine(body?.reason, 200) || '服务器每日自检没通过';
  const written = await writeModerationSettings(bucket, 'shadow', { by: 'runner', note, expectedEtag: settings.etag });
  if (!written) {
    const current = await readModerationSettings(bucket);
    return json({ ok: true, mode: current.mode, changed: false });
  }
  await defer(context, sendModerationAlert(context.env, `${note}。机审已从「自动处理」改成「只给建议」，新投稿照常推送。在审核页看过原因后可以再切回来。`));
  return json({ ok: true, mode: 'shadow', changed: true });
}

// 有 waitUntil 就放到响应之后；本机测试没有，就地等完。
async function defer(context, promise) {
  if (typeof context.waitUntil === 'function') context.waitUntil(promise);
  else await promise;
}

function routeName(context) {
  const raw = context.params && context.params.path;
  const parts = Array.isArray(raw) ? raw : (raw == null ? [] : String(raw).split('/'));
  return parts.filter(Boolean).join('/');
}

function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
