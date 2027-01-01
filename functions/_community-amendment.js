'use strict';

// 作者编辑投稿（2026-12-06 维护者定）：
//   待审、退回稿由新版表单逐图编辑，修改后整篇重审。旧表单只改待审稿的顶层和首图提示词。
//   已公开：分类、封面、署名和返图来源直接生效；标题、话题标签、创作说明另存成 record.amendment，广场继续显示原版，
//          修改审（人工或机审，开关和投稿机审分开）通过后才替换。
// 文字机审只看修改后的这三段文字。逐图修改随 amendment.artwork 保存，不能靠文字审核直接放行。

import {
  cleanLine, cleanText, normTags, defaultSubmissionTitle, applyCommunityEdits, clearStyleReview, normAmendment, findCommunityRecord,
  writeCommunityRecord, rebuildCommunityAfterWrite, validId, LIMITS, resolveCommunityCategory, AMENDMENT_FIELDS, AMENDMENT_REJECT_CODES,
} from './_lib.js';
import { listAmendmentRecords } from './_store.js';
import {
  MODERATION_MODES, readModerationHeartbeat, heartbeatFresh, prepareModerationPublication, repairModerationPublications,
} from './_community-moderation.js';
import { queueCommunityNotification } from './_community-notify.js';
import { parseReturnSources, returnSources, setReturnSources } from './_community-return-sources.js';

export const AMENDMENT_SETTINGS_KEY = 'community/settings/amendment-moderation.json';
const UNFIT = '标题、话题标签或创作说明里有不适合公开的内容';
export const AMENDMENT_REJECT_REASONS = Object.freeze({
  ads: '标题、话题标签或创作说明里有广告或联系方式',
  violence: UNFIT, politics: UNFIT, sexual: UNFIT, abuse: UNFIT,
});
const OWNER_FIELDS = ['title', 'tags', 'comment', 'category', 'coverIndex', 'anonymous', 'prompt', 'negative', 'returnSourceIds'];
const PENDING_ONLY = ['prompt', 'negative'];
const JSON_META = { httpMetadata: { contentType: 'application/json; charset=utf-8' } };
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* ---- 修改审开关：关 / 只给建议 / 自动处理，和投稿机审各管各的 ---- */

export async function readAmendmentSettings(bucket) {
  try {
    const object = await bucket.get(AMENDMENT_SETTINGS_KEY);
    if (!object) return { mode: 'off', updatedAt: 0, by: '' };
    const value = await object.json();
    return { mode: MODERATION_MODES.includes(value?.mode) ? value.mode : 'off', etag: object.etag,
      updatedAt: Number(value?.updatedAt) || 0, by: cleanLine(value?.by, 20) };
  } catch {
    return { mode: 'off', updatedAt: 0, by: '' };
  }
}

export async function writeAmendmentSettings(bucket, mode, { now = Date.now(), by = 'admin' } = {}) {
  if (!MODERATION_MODES.includes(mode)) throw fail('修改审开关只能是关、只给建议或自动处理');
  const value = { mode, updatedAt: now, by: cleanLine(by, 20) };
  await bucket.put(AMENDMENT_SETTINGS_KEY, JSON.stringify(value), JSON_META);
  return value;
}

export async function amendmentMode(env) {
  return env?.STRINGS_BUCKET ? (await readAmendmentSettings(env.STRINGS_BUCKET)).mode : 'off';
}

/* ---- 作者提交的编辑 ---- */

// 只收白名单字段，规整同投稿。旧前端只传 comment。
export function parseOwnerEdit(body) {
  const src = body?.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? body.fields
    : typeof body?.comment === 'string' ? { comment: body.comment } : null;
  if (!src || !Object.keys(src).length) return { error: '没有要保存的修改' };
  if (Object.keys(src).some(key => !OWNER_FIELDS.includes(key))) return { error: '这一项不能修改' };
  const fields = {};
  if ('title' in src) {
    if (typeof src.title !== 'string' || src.title.trim().length > LIMITS.title) return { error: `作品标题最多 ${LIMITS.title} 字` };
    fields.title = cleanLine(src.title, LIMITS.title);
  }
  if ('tags' in src) {
    const list = Array.isArray(src.tags) ? src.tags : typeof src.tags === 'string' ? src.tags.split(/[,，]/) : null;
    if (!list || list.some(tag => typeof tag !== 'string')) return { error: '话题标签格式无效' };
    if (new Set(list.map(tag => cleanLine(tag, LIMITS.tagLen)).filter(Boolean)).size > LIMITS.tagCount) {
      return { error: `话题标签最多 ${LIMITS.tagCount} 个` };
    }
    fields.tags = normTags(list);
  }
  if ('comment' in src) {
    if (typeof src.comment !== 'string' || src.comment.trim().length > LIMITS.comment) return { error: `创作说明最多 ${LIMITS.comment} 字` };
    fields.comment = cleanText(src.comment, LIMITS.comment);
  }
  if ('category' in src) {
    const resolved = typeof src.category === 'string' ? resolveCommunityCategory(src.category) : '';
    if (!resolved) return { error: '内容分类无效' };
    fields.category = [resolved];
  }
  if ('coverIndex' in src) {
    if (!Number.isInteger(src.coverIndex) || src.coverIndex < 0) return { error: '封面无效' };
    fields.coverIndex = src.coverIndex;
  }
  if ('anonymous' in src) {
    if (typeof src.anonymous !== 'boolean') return { error: '署名格式无效' };
    fields.anonymous = src.anonymous;
  }
  if ('returnSourceIds' in src) {
    fields.returnSourceIds = parseReturnSources(src.returnSourceIds);
    if (!fields.returnSourceIds) return { error: '返图来源格式无效或数量过多' };
  }
  if ('prompt' in src) {
    if (typeof src.prompt !== 'string' || src.prompt.trim().length > LIMITS.prompt) return { error: `正向提示词最多 ${LIMITS.prompt} 字` };
    if (!src.prompt.trim()) return { error: '正向提示词不能为空' };
    fields.prompt = src.prompt;
  }
  if ('negative' in src) {
    if (typeof src.negative !== 'string' || src.negative.trim().length > LIMITS.negative) return { error: `负面提示词最多 ${LIMITS.negative} 字` };
    fields.negative = src.negative;
  }
  return { fields };
}

export const pendingOnlyFields = fields => PENDING_ONLY.filter(key => key in fields);

// 账号投稿时选的署名；关联稿（认领、后台关联）一律用账号署名，不走这里。
export function bylineFields(anonymous) {
  return anonymous ? { anonymous: true, accountByline: false } : { anonymous: false, accountByline: true, submitter: '', authorUrl: '' };
}

// 待审核：全部可改，返回新记录。提示词只改顶层和第 1 张图，同后台改法。
export function applyPendingEdit(record, fields, now = Date.now()) {
  const edits = {};
  for (const key of ['title', 'tags', 'comment', 'category', 'coverIndex', 'prompt', 'negative']) if (key in fields) edits[key] = fields[key];
  const result = applyCommunityEdits(record, edits, now);
  if (result.error) return result;
  if ('anonymous' in fields) Object.assign(result.record, bylineFields(fields.anonymous));
  if ('returnSourceIds' in fields) setReturnSources(result.record, fields.returnSourceIds, now);
  return result;
}

// 已公开：分类、封面、署名、返图来源直接改；三段文字和公开版比，不同的存成修改。
// 返回 { record, instant, amendment: 'kept'|'created'|'cleared'|'none' }。
export function applyApprovedEdit(record, fields, { now = Date.now(), id = crypto.randomUUID(), change } = {}) {
  if (pendingOnlyFields(fields).length) return { error: '公开后不能修改提示词' };
  const rec = { ...record };
  let instant = false;
  if ('category' in fields && !same(fields.category, rec.category)) { rec.category = fields.category; instant = true; }
  if ('coverIndex' in fields) {
    const cover = Math.min(fields.coverIndex, Math.max(0, (rec.images || []).length - 1));
    if (cover !== rec.coverIndex) { rec.coverIndex = cover; instant = true; }
  }
  if ('anonymous' in fields && Boolean(rec.anonymous) !== fields.anonymous) { Object.assign(rec, bylineFields(fields.anonymous)); instant = true; }
  if ('returnSourceIds' in fields && !same(returnSources(record), fields.returnSourceIds)) {
    setReturnSources(rec, fields.returnSourceIds, now);
    instant = true;
  }

  const current = record.amendment;
  let artwork = current?.artwork;
  if (change?.changed) {
    artwork = change.review ? change.artwork : null;
    if (!artwork && !change.sameAsPublished) {
      Object.assign(rec, change.artwork);
      clearStyleReview(rec, true);
      instant = true;
    }
  }
  const wanted = {};
  for (const key of AMENDMENT_FIELDS) wanted[key] = key in fields ? fields[key] : current?.fields[key] ?? record[key];
  wanted.title = defaultSubmissionTitle({ title: wanted.title, category: rec.category, prompt: rec.prompt });
  const diff = Object.fromEntries(AMENDMENT_FIELDS.filter(key => !same(wanted[key], record[key])).map(key => [key, wanted[key]]));
  let amendment = 'none';
  if (!Object.keys(diff).length && !artwork) {
    if (current) { delete rec.amendment; amendment = 'cleared'; }
  } else if (current && same(diff, current.fields) && same(artwork, current.artwork)) {
    // 只改分类、封面、署名时未通过的修改原样留着；原样再交一次才拦。
    if (current.state === 'rejected' && AMENDMENT_FIELDS.some(key => key in fields)) return { error: '这份修改没有通过审核，改动后再保存', status: 409 };
    amendment = 'kept';
  } else {
    rec.amendment = { id, fields: diff, at: now, state: 'pending' };
    if (artwork) Object.assign(rec.amendment, { artwork, allReplaced: change?.changed ? change.allReplaced : current.allReplaced });
    amendment = 'created';
  }
  if (!instant && (amendment === 'none' || amendment === 'kept')) return { record: rec, instant, amendment, unchanged: true };
  rec.updatedAt = now;
  return { record: rec, instant, amendment };
}

// 审核通过：把修改写进公开字段。
export function mergeAmendment(record, now = Date.now()) {
  const rec = { ...record, ...record.amendment.fields, ...record.amendment.artwork, amendedAt: now, updatedAt: now };
  if (record.amendment.artwork) clearStyleReview(rec, true);
  delete rec.amendment;
  return rec;
}

/* ---- 作者回执里的修改摘要 ---- */

// 阶段代号同投稿：appeal 人工复审中 / machine 等待机审 / manual 等待人工审核；退回的分 ai / manual。
export function ownerAmendment(record, mode = 'off', imageMode = 'off') {
  const a = record?.amendment;
  if (!a) return null;
  const fields = Object.keys(a.fields);
  if (a.artwork) fields.push('artwork');
  if (a.state === 'rejected') {
    return { state: 'rejected', fields, reason: a.reason || '', stage: a.by === 'ai' ? 'ai' : 'manual',
      aiRejected: a.by === 'ai' && !a.appeal, appealedAt: Number(a.appeal?.at) || 0 };
  }
  const manual = a.moderation || mode !== 'enforce' || (a.artwork && (a.allReplaced || imageMode !== 'enforce'));
  const stage = a.appeal ? 'appeal' : manual ? 'manual' : 'machine';
  return { state: 'pending', fields, stage, appealedAt: Number(a.appeal?.at) || 0 };
}

/* ---- 提醒：自动处理且机审在线时先不推，转人工或申诉再推 ---- */

export async function notifyAmendment(env, record, kind = 'amendment') {
  try {
    if (kind === 'amendment' && !record.amendment?.artwork && await amendmentMode(env) === 'enforce') {
      const heartbeat = await readModerationHeartbeat(env.STRINGS_BUCKET);
      if (heartbeatFresh(heartbeat) && heartbeat.available) return;
    }
  } catch { /* 读不到开关就照旧推 */ }
  await queueCommunityNotification(env, record, kind);
}

/* ---- 机审：取修改、写回结论 ---- */

// 还没出过结论、作者没申诉的待审修改，先改先审。只给三段文字。
export async function amendmentCandidates(env, limit) {
  const records = await listAmendmentRecords(env);
  return records
    .map(record => ({ record, amendment: normAmendment(record.amendment) }))
    .filter(({ amendment }) => amendment?.state === 'pending' && !amendment.artwork && !amendment.appeal && !amendment.moderation)
    .sort((a, b) => a.amendment.at - b.amendment.at)
    .slice(0, limit)
    .map(({ record, amendment }) => {
      const text = { ...Object.fromEntries(AMENDMENT_FIELDS.map(key => [key, record[key]])), ...amendment.fields };
      return { id: record.id, amendmentId: amendment.id, title: text.title || '', tags: text.tags || [], comment: text.comment || '' };
    });
}

export function normAmendmentResult(input) {
  const decision = ['approve', 'reject', 'hold'].includes(input?.decision) ? input.decision : '';
  const code = AMENDMENT_REJECT_CODES.includes(input?.code) ? input.code : '';
  if (!decision || (decision === 'reject' && !code)) return null;
  return {
    decision, code: decision === 'reject' ? code : '',
    reasons: (Array.isArray(input.reasons) ? input.reasons : []).map(reason => cleanLine(reason, 80)).filter(Boolean).slice(0, 4),
    model: cleanLine(input.model, 80), policy: cleanLine(input.policy, 40),
    ...(input.channel && { channel: cleanLine(input.channel, 40) }),
    ...(Number.isSafeInteger(input.configuration) && input.configuration > 0 && { configuration: input.configuration }),
    ...(input.cached === true && { cached: true }), ...(input.fallback === true && { fallback: true }),
  };
}

// 写回一条结论。修改已换过（id 不同）、撤销或审过了就作废。
export async function applyAmendmentResult(env, settings, input, run, now = Date.now()) {
  const id = String(input?.id || '');
  if (!validId(id)) throw fail('无效的内容 id');
  const result = normAmendmentResult(input);
  if (!result) throw fail('结论格式无效');
  if (settings.mode === 'off') throw fail('修改审已关闭，结论未写入', 409);
  const found = await findCommunityRecord(env, id, ['approved']);
  const current = found?.record.amendment;
  if (!found || found.record.withdrawnAt || current?.id !== cleanLine(input.amendmentId, 40)
    || current.state !== 'pending' || current.artwork || current.appeal || current.moderation) {
    throw fail('修改已更新或已处理，结论作废', 409);
  }
  const moderation = { ...result, mode: settings.mode, checkedAt: now, applied: '' };
  const base = { id, ok: true, decision: result.decision };
  if (settings.mode !== 'enforce' || result.decision === 'hold') {
    await writeCommunityRecord(env, 'approved', { ...found.record, amendment: { ...current, moderation } }, found);
    if (settings.mode === 'enforce') run.held.push(found.record);
    return { ...base, applied: '' };
  }
  if (result.decision === 'approve') {
    moderation.applied = 'approve';
    const publication = await prepareModerationPublication(env.STRINGS_BUCKET, id, Number(found.revision || 0));
    await writeCommunityRecord(env, 'approved', mergeAmendment(found.record, now), found);
    if (publication) run.publications.push(publication);
    return { ...base, applied: 'approve' };
  }
  moderation.applied = 'reject';
  await writeCommunityRecord(env, 'approved', { ...found.record, amendment: {
    ...current, moderation, state: 'rejected', by: 'ai', reason: AMENDMENT_REJECT_REASONS[result.code], rejectedAt: now,
  } }, found);
  return { ...base, applied: 'reject' };
}

export async function finishAmendmentRun(env, run) {
  let syncError = '';
  if (run.publications.length) {
    try { await repairModerationPublications(env, run.publications); }
    catch (error) { syncError = error.message || '公开列表同步未确认'; }
  }
  for (const record of run.held) await notifyAmendment(env, record, 'amendment_hold');
  return syncError;
}

/* ---- 后台：通过 / 退回 ---- */

export async function decideAmendment(env, { id, amendmentId, decision, reason, artworkReviewed }, now = Date.now()) {
  const found = validId(id) ? await findCommunityRecord(env, id, ['approved']) : null;
  const current = found?.record.amendment;
  if (!found || !current || current.id !== cleanLine(amendmentId, 40) || current.state !== 'pending') {
    throw fail('这份修改已更新或已处理，刷新后再看', 409);
  }
  if (decision === 'approve') {
    if (current.artwork && !artworkReviewed) throw fail('请刷新审核页，核对修改后的例图和提示词', 409);
    const saved = await writeCommunityRecord(env, 'approved', mergeAmendment(found.record, now), found);
    await rebuildCommunityAfterWrite(env);
    return saved;
  }
  const text = cleanLine(reason, 200);
  if (!text) throw fail('退回修改要写理由');
  return writeCommunityRecord(env, 'approved', { ...found.record, amendment: {
    ...current, state: 'rejected', by: 'manual', reason: text, rejectedAt: now,
  } }, found);
}
