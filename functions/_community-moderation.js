'use strict';

// 共创机审：审核页开关、服务器心跳、待审稿内容摘要、机审结论的清洗，以及机审 / 管理两边共用的取图。
// 结论存进投稿记录的 moderation 字段：管理端可见，公开列表（toEntry）和作者回执（ownerReceipt）都不带。

import { NSFW_SUBMISSIONS_CLOSED } from '../site/assets/community/constants.js';
import { SUBMISSION_LIMITS } from '../site/assets/community/submission-limits.js';
import {
  err, cleanLine, findCommunityRecord, imagePromptFields, listCommunityRecords, normalizeCommunityRecord, writeCommunityRecord, resolveCommunityCategory,
  communityDuplicateHints,
  rebuildCommunityAfterWrite, validId, COMMUNITY_ASSET_KEY_RE, protectedCommunityContentType, PROTECTED_COMMUNITY_MEDIA_PREFIX,
} from './_lib.js';
import { recordRevision } from './_store.js';

export const MODERATION_MODES = ['off', 'shadow', 'enforce'];
export const MODERATION_REVIEW_PROTOCOL = 2;
// 协议 3：服务器认得 NSFW 区的稿（送审内容带 nsfw: true，走 GPT、按 NSFW 区规则审）。协议 2 的服务器拿不到 NSFW 稿。
export const MODERATION_NSFW_PROTOCOL = 3;
const MODERATION_PROTOCOLS = [MODERATION_REVIEW_PROTOCOL, MODERATION_NSFW_PROTOCOL];
export const MODERATION_SETTINGS_KEY = 'community/settings/moderation.json';
export const MODERATION_HEARTBEAT_KEY = 'community/settings/moderation-heartbeat.json';
// 服务器每分钟来一次；超过这个时长没来就当离线，投稿通知恢复马上推。
export const HEARTBEAT_FRESH_MS = 10 * 60 * 1000;

const DECISIONS = ['approve', 'reject', 'hold'];
// 自动退回时给作者看的理由只从这里取，服务器只能传代号，传不进任意文字。
export const MODERATION_REJECT_REASONS = {
  scale: NSFW_SUBMISSIONS_CLOSED,
  gore: '请谅解，本站不接收重口类投稿',
  mismatch: '提示词和图片对不上，可以在原稿里修改后重新提交。',
};

const JSON_META = { httpMetadata: { contentType: 'application/json; charset=utf-8' } };
const PUBLICATION_PREFIX = 'community/moderation-publication/v1/';

export async function readModerationSettings(bucket) {
  try {
    const object = await bucket.get(MODERATION_SETTINGS_KEY);
    if (!object) return { mode: 'off', updatedAt: 0, by: '', note: '' };
    const value = await object.json();
    return {
      mode: MODERATION_MODES.includes(value?.mode) ? value.mode : 'off',
      etag: object.etag,
      updatedAt: Number(value?.updatedAt) || 0,
      by: cleanLine(value?.by, 20),
      note: cleanLine(value?.note, 200),
    };
  } catch {
    return { mode: 'off', updatedAt: 0, by: '', note: '' };
  }
}

// by：admin 是维护者在审核页切的，runner 是服务器自检不过自动降档。
export async function writeModerationSettings(bucket, mode, { now = Date.now(), by = 'admin', note = '', expectedEtag } = {}) {
  if (!MODERATION_MODES.includes(mode)) throw Object.assign(new Error('机审开关只能是关、只给建议或自动处理'), { status: 400 });
  const value = { mode, updatedAt: now, by: cleanLine(by, 20), note: cleanLine(note, 200), revision: crypto.randomUUID() };
  const written = await bucket.put(MODERATION_SETTINGS_KEY, JSON.stringify(value), {
    ...JSON_META, ...(expectedEtag && { onlyIf: { etagMatches: expectedEtag } }),
  });
  return written ? value : null;
}

// 先于稿件状态写下重建任务。结果未知时保留，下一轮取稿可以恢复公开投影。
export async function prepareModerationPublication(bucket, id, revision, { alreadyCommitted = false } = {}) {
  const key = `${PUBLICATION_PREFIX}${id}/${revision}.json`;
  if (alreadyCommitted) return await bucket.head(key) ? key : '';
  await bucket.put(key, '{}', { onlyIf: new Headers({ 'if-none-match': '*' }) });
  return key;
}

export async function repairModerationPublications(env, committed = null) {
  const bucket = env.STRINGS_BUCKET;
  let keys = committed;
  if (!keys) {
    const page = await bucket.list({ prefix: PUBLICATION_PREFIX, limit: 400 });
    keys = [];
    for (let index = 0; index < page.objects.length; index += 6) {
      const group = page.objects.slice(index, index + 6);
      const ready = await Promise.all(group.map(async ({ key }) => {
        const [id, file] = key.slice(PUBLICATION_PREFIX.length).split('/');
        if (!validId(id) || !/^\d+\.json$/.test(file || '')) return null;
        return await recordRevision(env, 'community', id) > Number.parseInt(file, 10) ? key : null;
      }));
      keys.push(...ready.filter(Boolean));
    }
  }
  if (!keys.length) return;
  await rebuildCommunityAfterWrite(env);
  await bucket.delete(keys);
}

export async function readModerationHeartbeat(bucket) {
  try {
    const object = await bucket.get(MODERATION_HEARTBEAT_KEY);
    if (!object) return null;
    const value = await object.json();
    const at = Number(value?.at) || 0;
    return at ? { at, runner: cleanLine(value.runner, 60), model: cleanLine(value.model, 80), policy: cleanLine(value.policy, 40),
      protocol: Number(value.protocol) || 1, available: value.available !== false, blocked: value.blocked === true,
      ...(typeof value.nsfwAvailable === 'boolean' && { nsfwAvailable: value.nsfwAvailable, nsfwModel: cleanLine(value.nsfwModel, 80) }),
      ...(typeof value.editAvailable === 'boolean' && { editAvailable: value.editAvailable, editModel: cleanLine(value.editModel, 80) }),
    } : null;
  } catch {
    return null;
  }
}

export function moderationReviewProtocol(request) {
  const value = request.headers.get('x-moderation-protocol');
  return MODERATION_PROTOCOLS.find(protocol => value === String(protocol)) || 1;
}

// 这篇稿要哪一版服务器来审：NSFW 稿要认得 NSFW 区规则的那一版。
export function moderationProtocolFor(record) {
  return record?.nsfw ? MODERATION_NSFW_PROTOCOL : MODERATION_REVIEW_PROTOCOL;
}

export async function touchModerationHeartbeat(bucket, request, now = Date.now()) {
  const header = name => cleanLine(request.headers.get(name), 80);
  const value = { at: now, runner: header('x-moderation-runner'), model: header('x-moderation-model'), policy: header('x-moderation-policy'),
    protocol: moderationReviewProtocol(request), available: header('x-moderation-available') !== '0',
    // 自动处理下每日自检没过、服务器停审：后台显示原因，投稿提醒照常推（服务器同时报不可用）。
    ...(header('x-moderation-nsfw-available') && { nsfwAvailable: header('x-moderation-nsfw-available') === '1',
      nsfwModel: header('x-moderation-nsfw-model') }),
    ...(header('x-moderation-edit-available') && { editAvailable: header('x-moderation-edit-available') === '1',
      editModel: header('x-moderation-edit-model') }),
    blocked: header('x-moderation-blocked') === '1' };
  try { return Boolean(await bucket.put(MODERATION_HEARTBEAT_KEY, JSON.stringify(value), JSON_META)); }
  catch { console.warn(JSON.stringify({ event: 'moderation_heartbeat_unwritable' })); }
  return false;
}

export function heartbeatFresh(heartbeat, now = Date.now()) {
  return Boolean(heartbeat && now - heartbeat.at < HEARTBEAT_FRESH_MS);
}

// 自动处理开着、服务器 10 分钟内来过：投稿时先不推通知，转人工时再推。读不到就照旧推。
// NSFW 稿只有协议 3 的服务器会审，服务器还没升级就照旧推。
export async function moderationDefersNotice(env, now = Date.now(), record = null) {
  const bucket = env?.STRINGS_BUCKET;
  if (!bucket) return false;
  const settings = await readModerationSettings(bucket);
  if (settings.mode !== 'enforce') return false;
  const heartbeat = await readModerationHeartbeat(bucket);
  if (!heartbeatFresh(heartbeat, now) || heartbeat.protocol < moderationProtocolFor(record) || heartbeat.blocked) return false;
  return record?.nsfw ? (heartbeat.nsfwAvailable ?? heartbeat.available) : heartbeat.available;
}

function reviewText(record) {
  return { title: record.title || '', comment: record.comment || '', submitter: record.submitter || '',
    authorUrl: record.authorUrl || '', tags: record.tags || [] };
}

// 影响审核结论的内容摘要：作者改说明、维护者改提示词后摘要变化，稿件会重新进入机审。
// 先按落库规则规整，列表读到的原始记录和写回时读到的记录才算得出同一个摘要。
export async function moderationDigest(input) {
  const record = normalizeCommunityRecord(input, input?.status);
  const images = (record.images || []).map(image => ({
    key: String(image?.key || ''), hash: String(image?.contentHash || ''), ...imagePromptFields(image),
  }));
  // 分区也影响结论（NSFW 区按另一套规则审）。只在 NSFW 稿上带这一项，常规稿的摘要和以前一样，不会整批重审。
  const payload = JSON.stringify({
    ...reviewText(record), category: (record.category || [])[0] || '', prompt: record.prompt || '',
    negative: record.negative || '', characterPrompts: record.characterPrompts || [], images,
    ...(record.nsfw && { nsfw: true }),
  });
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// 这篇现在的退回是不是 AI 自动做的。AI 退回时退回时间就是机审时间；
// 被改判公开后又由维护者退回的，退回时间晚于机审，算人工退回。
export function rejectedByAi(record) {
  const moderation = record?.moderation;
  return moderation?.applied === 'reject' && !(Number(record.rejectedAt) > Number(moderation.checkedAt));
}

// 作者在「我的投稿」里看到的审核进度：只给阶段，不带机审理由和分数（免得照着试探）。
// 待审：appeal 已请求人工复审 / held 自动处理下机审转人工 / machine 等待机审 / manual 等待人工审核。
// 已公开、退回：ai 机审直接处理 / appeal 人工复审后处理 / manual 人工审核。
export async function ownerReviewStage(found, mode) {
  try { return await reviewStage(found, mode); } catch { return ''; }  // 算不出就只显示状态
}

async function reviewStage({ record, status }, mode) {
  if (!record || record.withdrawnAt) return '';
  const moderation = record.moderation;
  if (status === 'pending') {
    // 机审不碰请求过复审的稿；复审通过公开后作者再改说明，就是普通的人工审核。
    if (record.appeal) return Number(record.publishedAt) > Number(record.appeal.at) ? 'manual' : 'appeal';
    if (moderation?.decision && !moderation.rerunAt && moderation.digest === await moderationDigest(record)) {
      return moderation.mode === 'enforce' && moderation.decision === 'hold' ? 'held' : 'manual';
    }
    return mode === 'enforce' ? 'machine' : 'manual';
  }
  if (status === 'approved') {
    if (record.appeal) return 'appeal';
    return moderation?.applied === 'approve' && Number(record.reviewedAt) === Number(moderation.checkedAt) ? 'ai' : 'manual';
  }
  if (status === 'rejected') {
    if (record.appeal) return 'appeal';
    return rejectedByAi(record) ? 'ai' : 'manual';
  }
  return '';
}

export async function currentModerationMode(env) {
  return env?.STRINGS_BUCKET ? (await readModerationSettings(env.STRINGS_BUCKET)).mode : 'off';
}

// 待审里还没审过、或审过之后内容变了的稿件，先投先审。
// NSFW 稿只交给协议 3 的服务器；旧服务器审过的 NSFW 稿，换成新服务器后重审一次。
export async function moderationCandidates(env, limit, protocol, zone = '') {
  const records = await listCommunityRecords(env, 'pending');
  records.sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
  const candidates = [];
  for (const record of records) {
    // 作者请求过人工复审的稿只交给维护者，改了说明也不再机审。
    if (record.withdrawnAt || record.appeal || (zone && !!record.nsfw !== (zone === 'nsfw'))) continue;
    if (record.nsfw && protocol < MODERATION_NSFW_PROTOCOL) continue;
    const digest = await moderationDigest(record);
    if (record.moderation?.digest === digest
      && (Number(record.moderation.protocol) || 1) >= Math.min(protocol, moderationProtocolFor(record))
      && !record.moderation.rerunAt) continue;
    const found = await findCommunityRecord(env, record.id, ['pending']);
    if (found && !found.record.withdrawnAt && !(found.record.nsfw && protocol < MODERATION_NSFW_PROTOCOL)
        && (!zone || !!found.record.nsfw === (zone === 'nsfw'))) candidates.push(found);
    if (candidates.length >= limit) break;
  }
  const hints = protocol >= MODERATION_REVIEW_PROTOCOL
    ? await communityDuplicateHints(env, candidates.map(candidate => candidate.record), records, true)
    : [];
  const items = await Promise.all(candidates.map(async (candidate, index) =>
    moderationItem(candidate, await moderationDigest(candidate.record), hints[index]?.duplicateImages)));
  return { pendingTotal: records.length, items };
}

// 交给服务器的稿件内容：只带审核要用的字段，不带作者凭据和账号。
export function moderationItem(found, digest, duplicateImages = []) {
  const record = found.record;
  return {
    id: record.id,
    revision: Number(found.revision || 0),
    digest,
    ...reviewText(record),
    duplicateImages: duplicateImages.map(({ index }) => ({ index })),
    category: (record.category || [])[0] || '',
    prompt: record.prompt || '',
    negative: record.negative || '',
    characterPrompts: record.characterPrompts || [],
    perImagePrompts: record.perImagePrompts === true,
    ...(record.refEntry && { refEntry: { codexId: record.refEntry.codexId, entryId: record.refEntry.entryId } }),
    ...(record.returnSourceIds?.length && { hasWorkSource: true }),
    ...(record.model && { model: record.model }),
    createdAt: Number(record.createdAt || 0),
    ...(record.nsfw && { nsfw: true }),
    images: (record.images || []).map((image, index) => ({
      index,
      key: String(image?.key || ''),
      origKey: String(image?.origKey || ''),
      contentHash: String(image?.contentHash || ''),
      params: image?.params || null,
      ...imagePromptFields(image),
    })),
    previous: record.moderation ? { digest: record.moderation.digest || '', decision: record.moderation.decision || '' } : null,
  };
}

function clampInt(value, max) {
  return Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
}

function normImageVerdict(image) {
  const v = image && typeof image === 'object' ? image : {};
  return {
    index: clampInt(v.index, SUBMISSION_LIMITS.imageCount - 1),
    outcome: DECISIONS.includes(v.outcome) ? v.outcome : 'hold',
    safety: clampInt(v.safety, 3),
    gore: clampInt(v.gore, 3),
    consistent: ['yes', 'partial', 'no'].includes(v.consistent) ? v.consistent : '',
    contradictions: clampInt(v.contradictions, 999),
    judged: clampInt(v.judged, 999),
    signature: ['ok', 'bad', 'swapped', 'none'].includes(v.signature) ? v.signature : '',
    wdExplicit: Math.round(Math.max(0, Math.min(1, Number(v.wdExplicit) || 0)) * 1000) / 1000,
    flags: (Array.isArray(v.flags) ? v.flags : []).slice(0, 8).map(flag => cleanLine(flag, 40)).filter(Boolean),
    reason: cleanLine(v.reason, 160),
    // 哪条渠道、哪个模型判的：主备模型判定口径不同，对账要分开看。
    model: cleanLine(v.model, 80),
    channel: cleanLine(v.channel, 40),
    ...(v.cached === true && { cached: true }),
    ...(v.fallback === true && { fallback: true }),
    ...(Number.isSafeInteger(v.configuration) && v.configuration > 0 && { configuration: v.configuration }),
  };
}

// 清洗服务器送来的结论。退回必须带已知代号，否则降为转人工。
export function normalizeModeration(input, { digest, mode, now = Date.now() }) {
  const v = input && typeof input === 'object' ? input : {};
  let decision = DECISIONS.includes(v.decision) ? v.decision : 'hold';
  const rejectCode = decision === 'reject' && Object.hasOwn(MODERATION_REJECT_REASONS, v.rejectCode) ? v.rejectCode : '';
  if (decision === 'reject' && !rejectCode) decision = 'hold';
  return {
    decision,
    rejectCode,
    reasons: (Array.isArray(v.reasons) ? v.reasons : []).slice(0, 8).map(reason => cleanLine(reason, 120)).filter(Boolean),
    images: (Array.isArray(v.images) ? v.images : []).slice(0, SUBMISSION_LIMITS.imageCount).map(normImageVerdict),
    suggestedCategory: typeof v.suggestedCategory === 'string' ? resolveCommunityCategory(v.suggestedCategory) : '',
    model: cleanLine(v.model, 80),
    policy: cleanLine(v.policy, 40),
    digest: cleanLine(digest, 64),
    mode,
    checkedAt: now,
  };
}

// 管理端浏览器做隐写复检、服务器做签名核验都要原图字节；r2.dev 公开域给不了 CORS 干净的字节流。
export async function serveCommunityAsset(env, key) {
  const protectedImage = typeof key === 'string' && key.startsWith(PROTECTED_COMMUNITY_MEDIA_PREFIX);
  const contentType = protectedImage ? protectedCommunityContentType(key) : '';
  if (!COMMUNITY_ASSET_KEY_RE.test(key) || (protectedImage && !contentType)) return err('图片 key 无效');
  const obj = await env.STRINGS_BUCKET.get(key);
  if (!obj) return err('图片不存在', 404);
  return new Response(obj.body, {
    headers: {
      'content-type': contentType || obj.httpMetadata?.contentType || 'application/octet-stream',
      'cache-control': protectedImage ? 'private, no-store' : 'no-store',
      ...(protectedImage && { 'cdn-cache-control': 'no-store', 'x-content-type-options': 'nosniff' }),
    },
  });
}

// 服务器因中转站断线没审成、写成转人工的稿。新版服务器给这类图标 offline；旧结论只有 failed 和这句理由。
export const RELAY_FAILURE_REASON = '调用中转站失败';

export function relayFailedHold(record) {
  const moderation = record?.moderation;
  if (!moderation || moderation.decision !== 'hold' || moderation.rerunAt || record.withdrawnAt || record.appeal) return false;
  return (Array.isArray(moderation.images) ? moderation.images : []).some(image => {
    const flags = Array.isArray(image?.flags) ? image.flags : [];
    return flags.includes('offline') || (flags.includes('failed') && image.reason === RELAY_FAILURE_REASON);
  });
}

export async function countRelayFailedHolds(env) {
  return (await listCommunityRecords(env, 'pending')).filter(relayFailedHold).length;
}

// 维护者在后台点「重新机审」：给这类稿记上 rerunAt，下一轮取稿时重新交给服务器。
// 服务器写回新结论时整个 moderation 换成新的，rerunAt 随之消失。
export async function requestModerationRerun(env, now = Date.now()) {
  const ids = [];
  for (const listed of await listCommunityRecords(env, 'pending')) {
    if (!relayFailedHold(listed)) continue;
    const found = await findCommunityRecord(env, listed.id, ['pending']);
    if (!found || !relayFailedHold(found.record)) continue;
    try {
      await writeCommunityRecord(env, 'pending', { ...found.record, moderation: { ...found.record.moderation, rerunAt: now } }, found);
      ids.push(listed.id);
    } catch (error) {
      // 同一时刻作者改稿或服务器写回：这篇已有新状态，不用再安排。
      if (Number(error?.status) !== 409) throw error;
    }
  }
  return ids;
}

export async function moderationStatus(env) {
  const bucket = env.STRINGS_BUCKET;
  const [{ etag, ...settings }, heartbeat] = await Promise.all([readModerationSettings(bucket), readModerationHeartbeat(bucket)]);
  return { ...settings, heartbeat, online: heartbeatFresh(heartbeat) };
}
