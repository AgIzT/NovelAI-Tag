'use strict';

import { readAdminDevice } from './_admin-device.js';
import { checkOriginalStyle } from './_style-original.js';
import { communitySnapshot, duplicateHints, invalidateCommunityPublicCache } from './_community-hub.js';
import { filterReturnSources, returnSources } from './_community-return-links.js';
import { cleanLine, cleanText, communityHttpUrl, normalizeImageFile, validId, PROTECTED_COMMUNITY_MEDIA_PREFIX } from './_community-fields.js';
export { cleanLine, cleanText, communityHttpUrl, normalizeImageFile, validId, PROTECTED_COMMUNITY_MEDIA_PREFIX,
  PROTECTED_COMMUNITY_MEDIA_URL_PREFIX, COMMUNITY_ASSET_KEY_RE } from './_community-fields.js';
import {
  CATEGORY_ALIASES, CHECKPOINT_MAX, COMMUNITY_CATEGORIES, DEFAULT_COMMUNITY_CATEGORY, STYLE_RETURN_BOOKS, communityEntryId, isKnownModel, isLocalModel, resolveCommunityCategory,
} from '../site/assets/community/constants.js';
import { readRecord, writeRecord, listRecords, storeMode, requireWritable, requireTombstoneStore, frozenError, approvedDuplicateCandidates, readCommunityPublication } from './_store.js';
import { COMMUNITY_PUBLIC_KEY, confirmPublicSync } from './_community-public-sync.js';
import { recordIndexPrefix } from './_record-index.js';
import { readReviewHintIndex, writeReviewHintIndex, removeReviewHintIndex } from './_community-review-hints.js';
import { finishWithdrawals, withdrawalState } from './_community-withdrawal.js';

// 投稿字段上限（前后端一致）。图片的张数、原图体积和总体积是旧页面一次传完时用的，
// 现行上限在 site/assets/community/submission-limits.js。
export const LIMITS = {
  title: 60,
  prompt: 8000,
  negative: 8000,
  comment: 500,
  submitter: 20,
  category: 60,
  tagLen: 30,
  tagCount: 8,
  imageCount: 6,
  imageBytes: 3 * 1024 * 1024,
  origBytes: 10 * 1024 * 1024,
  totalBytes: 60 * 1024 * 1024,
  pendingMax: 300,
};

// 一条投稿记录的上限：D1 一行最多 2 MB，留出其它列的余量。投稿和合并套图共用。
export const MAX_RECORD_BYTES = 1_800_000;

// 原图生成参数标注：source=生成器，via=读取途径，verified=是否服务端亲自解析确认
// （text/exif 服务端可低成本复验=true；stealth 需全图像素解码，Workers CPU 配额跑不动，
//   只能记录客户端读取结果=false，审核后台会用同一套解析在浏览器里自动复检）
// derived=NovelAI 重绘/图生图（inpaint）或等比放大（upscale）：原图仍含参考参数，卡片与筛选照常算入，
// 详情页明确标出重绘/放大以区别直出复刻原图；仅在 verified:true 时透出到公开列表。
// tampered=机审核出原图被改过（有 NovelAI 签名却验不过，正向清空或文字块被重写）：一律按未验证显示，
// 后台复检跳过它，免得读出参数又打回已验证。只由机审写入，公开投影不带这个字段。
export const PARAMS_VIAS = ['text', 'exif', 'stealth'];
export const PARAMS_DERIVED = ['inpaint', 'upscale'];

export function normImageParams(v) {
  if (!v || typeof v !== 'object') return null;
  const source = cleanLine(v.source, 20);
  const via = PARAMS_VIAS.includes(v.via) ? v.via : '';
  if (!source || !via) return null;
  if (v.tampered === true) return { source, via, verified: false, tampered: true };
  const derived = PARAMS_DERIVED.includes(v.derived) ? v.derived : '';
  return { source, via, verified: !!v.verified, ...(derived && { derived }) };
}

export function publicImageParams(v) {
  const params = normImageParams(v);
  if (!params) return null;
  return {
    source: params.source,
    via: params.via,
    verified: params.verified,
    ...(params.verified && params.derived && { derived: params.derived }),
  };
}

export function communityRef(value) {
  if (!value || typeof value !== 'object') return null;
  const { codexId, entryId } = value;
  if (typeof codexId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(codexId)
    || codexId === 'community' || typeof entryId !== 'string' || !entryId.trim()
    || entryId.length > 160 || cleanLine(entryId, 160) !== entryId) return null;
  return { codexId, entryId, title: cleanLine(value.title, 160) };
}

export function characterSlots(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap((item, index) => {
    const prompt = cleanText(item?.prompt, LIMITS.prompt);
    const negative = cleanText(item?.negative, LIMITS.negative);
    return prompt || negative ? [{ label: cleanLine(item.label, 40) || 'char' + (index + 1), prompt, negative }] : [];
  });
}

// model 是家族名（名单在 constants.js），checkpoint 是具体底模，只有本地模型才有；
// modelBy:'author' 表示图里读不到或认不出底模、由作者自己选的。
export function imagePromptFields(image) {
  const fields = {};
  if (image?.promptEdited === true) fields.promptEdited = true;
  if (typeof image?.rawTag === 'string') fields.rawTag = cleanText(image.rawTag, LIMITS.prompt);
  if (typeof image?.negative === 'string') fields.negative = cleanText(image.negative, LIMITS.negative);
  if (Array.isArray(image?.characterPrompts)) fields.characterPrompts = characterSlots(image.characterPrompts);
  if (image?.model) {
    fields.model = cleanLine(image.model, 80);
    const checkpoint = isLocalModel(fields.model) ? cleanLine(image.checkpoint, CHECKPOINT_MAX) : '';
    if (checkpoint) fields.checkpoint = checkpoint;
    if (image.modelBy === 'author') fields.modelBy = 'author';
  }
  return fields;
}

// 换掉一张图的模型，整套换，不留上一个模型的底模名和「作者填写」。首图的模型同时是整篇的模型。
export function setImageModel(record, index, { model = '', checkpoint = '' } = {}) {
  const image = record.images[index];
  for (const key of ['model', 'checkpoint', 'modelBy']) delete image[key];
  Object.assign(image, imagePromptFields({ model, checkpoint }));
  if (index === 0) record.model = model;
}

function clampDim(v) {
  const n = Math.floor(Number(v || 0));
  return Number.isFinite(n) && n > 0 && n <= 20000 ? n : 0;
}

export function normCommunityImage(im) {
  if (!im || typeof im !== 'object') return null;
  const out = {};
  if (im.key) out.key = String(im.key);
  if (im.file) out.file = String(im.file);
  if (!out.key && !out.file) return null;
  if (im.origKey) out.origKey = String(im.origKey);
  if (Number(im.origBytes) > 0) out.origBytes = Math.floor(Number(im.origBytes));
  const width = clampDim(im.width);
  const height = clampDim(im.height);
  if (width && height) { out.width = width; out.height = height; }
  const params = normImageParams(im.params);
  if (params) out.params = params;
  Object.assign(out, imagePromptFields(im));
  if (/^[a-f0-9]{64}$/.test(im.contentHash || '')) out.contentHash = im.contentHash;
  if (IMAGE_LABELS.includes(im.label)) out.label = im.label; // 旧记录兼容
  return out;
}

export const IMAGE_LABELS = ['gallery', 'face', 'scene', 'nsfw'];
export { COMMUNITY_CATEGORIES, DEFAULT_COMMUNITY_CATEGORY, resolveCommunityCategory };
export const COMMUNITY_STATUSES = ['pending', 'approved', 'hidden', 'rejected', 'deleted'];
export const DEFAULT_COMMUNITY_STATUS = 'pending';
const PROTECTED_IMAGE_TYPES = new Map([['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'], ['webp', 'image/webp']]);

export function protectedCommunityContentType(key) {
  return PROTECTED_IMAGE_TYPES.get(key.split('.').at(-1).toLowerCase()) || '';
}

export function categoryQueryValues(category) {
  const canonical = resolveCommunityCategory(category);
  if (!canonical) return [];
  const values = new Set([canonical]);
  for (const [alias, target] of CATEGORY_ALIASES) {
    if (target === canonical) values.add(alias);
  }
  if (canonical === DEFAULT_COMMUNITY_CATEGORY) values.add('');
  return [...values];
}

// 社区专用 R2 桶的公开访问地址，来自 Pages 环境变量 STRINGS_PUBLIC_BASE
// （线上=新桶的 https://pub-….r2.dev 地址；本地 wrangler dev 在 .dev.vars 设为 /r2，经 functions/r2/ 代理读本地模拟桶）
export function publicBase(env) {
  const raw = String(env.STRINGS_PUBLIC_BASE || '').trim().replace(/\/+$/, '');
  if (!raw || raw.startsWith('/') || /^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return 'https:' + raw;
  return 'https://' + raw;
}

// 存储相关配置齐全则返回 null，否则返回应直接回给客户端的错误 Response
export function requireStorage(env) {
  if (!env.STRINGS_BUCKET) return err('服务暂不可用，稍后重试（服务端未绑定存储桶 STRINGS_BUCKET）', 503);
  if (!publicBase(env)) return err('服务暂不可用，稍后重试（服务端未配置 STRINGS_PUBLIC_BASE）', 503);
  return null;
}

export function imageUrl(env, key) {
  const path = String(key);
  const base = path.startsWith(PROTECTED_COMMUNITY_MEDIA_PREFIX) ? '/r2' : publicBase(env);
  return base + '/' + path.split('/').map(encodeURIComponent).join('/');
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function err(message, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function digestAdminToken(value) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
}

function equalAdminTokenDigests(left, right) {
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(left, right);
  }
  // Node.js 的 WebCrypto 测试环境暂未实现 Workers 的 timingSafeEqual 扩展。
  // 两侧已固定为 SHA-256 的 32 字节摘要，回退循环不会泄露原口令长度。
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a[i] || 0) ^ (b[i] || 0);
  }
  return diff === 0;
}

// 管理接口口令校验；通过返回 null，失败返回应直接回给客户端的 Response
export async function requireAdmin(context) {
  const token = String(context.env.ADMIN_TOKEN || '').trim();
  if (!token) return err('后台未配置管理口令：在 Cloudflare Pages 环境变量中设置 ADMIN_TOKEN', 503);
  const auth = context.request.headers.get('authorization') || '';
  // 显式口令永远单独校验，设备登录仅用于本站管理界面的同源请求。
  if (!context.request.headers.has('authorization')) {
    try {
      if (await readAdminDevice(context)) return null;
    } catch {
      return err('暂时无法验证后台登录，请稍后重试', 503);
    }
  }
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (!m) return err('管理口令无效，重新填写后点「进入后台」', 401);
  const [providedDigest, expectedDigest] = await Promise.all([
    digestAdminToken(m[1].trim()),
    digestAdminToken(token),
  ]);
  if (!equalAdminTokenDigests(providedDigest, expectedDigest)) {
    return err('管理口令无效，重新填写后点「进入后台」', 401);
  }
  return null;
}

// 机审等专用口令：只认 43 位 base64url（32 字节随机数），比对摘要。通过返回 null，失败返回 Response。
export async function requireScopedToken(context, envName) {
  const expected = String(context.env?.[envName] || '').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(expected)) return err('审核口令未配置', 503);
  const match = (context.request.headers.get('authorization') || '').match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  if (!match) return err('审核口令无效', 401);
  const [provided, wanted] = await Promise.all([digestAdminToken(match[1]), digestAdminToken(expected)]);
  return equalAdminTokenDigests(provided, wanted) ? null : err('审核口令无效', 401);
}

export function normCommunityStatus(v, fallback = DEFAULT_COMMUNITY_STATUS) {
  const status = cleanLine(v, 20);
  return COMMUNITY_STATUSES.includes(status) ? status : fallback;
}

/* ---- 字段清洗（投稿与审核编辑共用） ---- */
export function normTags(v) {
  const arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,，]/);
  const out = [];
  for (const t of arr) {
    const s = cleanLine(t, LIMITS.tagLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= LIMITS.tagCount) break;
  }
  return out;
}

export function normCategoryName(v) {
  const s = cleanLine(v, LIMITS.category);
  return resolveCommunityCategory(s) || DEFAULT_COMMUNITY_CATEGORY;
}

export function normCategory(v) {
  const raw = Array.isArray(v) ? v[0] : String(v == null ? '' : v).split('/')[0];
  return [normCategoryName(raw)];
}

export function communityCategoriesFromEntries(entries) {
  const used = new Set((entries || []).map(e => normCategory(e && e.category)[0]));
  return COMMUNITY_CATEGORIES.filter(c => used.has(c));
}

export function defaultSubmissionTitle({ title, category, prompt } = {}) {
  const given = cleanLine(title, LIMITS.title);
  if (given) return given;
  if (category != null && (!Array.isArray(category) || category.length)) {
    const cat = normCategoryName(Array.isArray(category) ? category[0] : category);
    return cat.endsWith('分享') ? cat : `${cat}分享`;
  }
  const promptHead = cleanLine(String(prompt || '').replace(/[{}[\](),，]+/g, ' '), 18);
  return promptHead || DEFAULT_COMMUNITY_CATEGORY;
}

// 原样复用是展示限制，不是免审凭据。即使机审因签名等原因转人工，批准后也只归到词条。
function enforceOriginalStyle(rec) {
  const review = rec.moderation?.styleReview;
  const source = communityRef(rec.styleOriginal || (review?.level === 'same' && review.refEntry));
  if (!STYLE_RETURN_BOOKS.includes(source?.codexId)) {
    delete rec.styleOriginal;
    return;
  }
  // 分区信息只跟随内部比对结果，公开的词条引用仍使用 communityRef 的白名单。
  rec.styleOriginal = rec.styleOriginal?.restricted ? { ...source, restricted: true } : source;
  if (rec.status !== 'approved') return;
  if (rec.refEntry?.codexId !== source.codexId || rec.refEntry?.entryId !== source.entryId) {
    rec.refEntry = source;
    rec.matchedStyle = true;
  }
  rec.returnOnly = true;
  delete rec.featured;
  delete rec.featuredAt;
}

export function normalizeCommunityRecord(record, status = DEFAULT_COMMUNITY_STATUS, now = Date.now()) {
  const rec = record && typeof record === 'object' ? { ...record } : {};
  rec.id = communityEntryId(rec.id);
  rec.status = normCommunityStatus(status, normCommunityStatus(rec.status));
  rec.title = defaultSubmissionTitle({ title: rec.title, category: rec.category, prompt: rec.prompt });
  rec.prompt = cleanText(rec.prompt, LIMITS.prompt);
  rec.negative = cleanText(rec.negative, LIMITS.negative);
  rec.comment = cleanText(rec.comment, LIMITS.comment);
  rec.anonymous = !!rec.anonymous;
  const hideAuthor = rec.anonymous || Boolean(rec.anonymizedAt);
  rec.submitter = hideAuthor ? '' : cleanLine(rec.submitter, LIMITS.submitter);
  rec.authorUrl = hideAuthor ? '' : communityHttpUrl(rec.authorUrl);
  rec.refEntry = communityRef(rec.refEntry);
  enforceOriginalStyle(rec);
  // 返图仍是公开作品。只有明确挂在词条下的稿件才可以从绘集列表移出。
  if (!STYLE_RETURN_BOOKS.includes(rec.refEntry?.codexId) || rec.returnOnly !== true || rec.featured === true) delete rec.returnOnly;
  if (!rec.refEntry || rec.matchedStyle !== true) delete rec.matchedStyle;
  rec.model = cleanLine(rec.model, 80);
  if (Array.isArray(rec.characterPrompts)) rec.characterPrompts = characterSlots(rec.characterPrompts);
  rec.tags = normTags(rec.tags);
  rec.category = normCategory(rec.category);
  rec.nsfw = !!rec.nsfw;
  rec.images = Array.isArray(rec.images) ? rec.images.map(normCommunityImage).filter(Boolean) : [];
  rec.createdAt = Number(rec.createdAt || now);
  rec.updatedAt = Number(rec.updatedAt || rec.createdAt || now);
  rec.reviewedAt = Number(rec.reviewedAt || 0);
  rec.publishedAt = Number(rec.publishedAt || 0);
  rec.hiddenAt = Number(rec.hiddenAt || 0);
  rec.deletedAt = Number(rec.deletedAt || 0);
  rec.coverIndex = clampIndex(rec.coverIndex, rec.images.length);
  rec.adminNote = cleanText(rec.adminNote, LIMITS.comment);
  // 作者对已公开作品的文字修改（见 _community-amendment.js）。离开公开态就作废。
  const amendment = rec.status === 'approved' ? normAmendment(rec.amendment) : null;
  if (amendment) rec.amendment = amendment;
  else delete rec.amendment;
  return rec;
}

export const AMENDMENT_FIELDS = Object.freeze(['title', 'tags', 'comment']);
const AMENDMENT_DECISIONS = ['approve', 'reject', 'hold'];
export const AMENDMENT_REJECT_CODES = Object.freeze(['ads', 'violence', 'politics', 'sexual', 'abuse']);

// 修改只存和公开版不同的那几项；state 是 pending（待审）或 rejected（未通过）。
export function normAmendment(value) {
  if (!value || typeof value !== 'object' || !['pending', 'rejected'].includes(value.state)) return null;
  const src = value.fields && typeof value.fields === 'object' ? value.fields : {};
  const fields = {};
  if (typeof src.title === 'string' && cleanLine(src.title, LIMITS.title)) fields.title = cleanLine(src.title, LIMITS.title);
  if (Array.isArray(src.tags)) fields.tags = normTags(src.tags);
  if (typeof src.comment === 'string') fields.comment = cleanText(src.comment, LIMITS.comment);
  const images = value.artwork?.images;
  if (!Object.keys(fields).length && !images) return null;
  const out = { id: cleanLine(value.id, 40), fields, at: Number(value.at) || 0, state: value.state };
  if (images) {
    if (!Array.isArray(images) || !images.length) return null;
    const normalized = images.map(normCommunityImage);
    if (normalized.some(image => !image?.rawTag)) return null;
    const first = normalized[0];
    out.artwork = { images: normalized, coverIndex: clampIndex(value.artwork.coverIndex, images.length),
      prompt: first.rawTag, negative: first.negative || '', characterPrompts: first.characterPrompts || [],
      model: first.model || '', perImagePrompts: true };
    out.allReplaced = value.allReplaced === true;
  }
  if (value.state === 'rejected') {
    out.reason = cleanLine(value.reason, 200);
    out.by = value.by === 'ai' ? 'ai' : 'manual';
    out.rejectedAt = Number(value.rejectedAt) || 0;
  }
  if (Number(value.appeal?.at)) out.appeal = { at: Number(value.appeal.at) };
  const m = value.moderation;
  if (m && typeof m === 'object' && AMENDMENT_DECISIONS.includes(m.decision)) {
    out.moderation = {
      decision: m.decision, code: AMENDMENT_REJECT_CODES.includes(m.code) ? m.code : '',
      reasons: (Array.isArray(m.reasons) ? m.reasons : []).map(reason => cleanLine(reason, 80)).filter(Boolean).slice(0, 4),
      model: cleanLine(m.model, 80), policy: cleanLine(m.policy, 40), mode: cleanLine(m.mode, 20),
      ...(m.channel && { channel: cleanLine(m.channel, 40) }),
      ...(Number.isSafeInteger(m.configuration) && m.configuration > 0 && { configuration: m.configuration }),
      ...(m.cached === true && { cached: true }), ...(m.fallback === true && { fallback: true }),
      checkedAt: Number(m.checkedAt) || 0, applied: ['approve', 'reject'].includes(m.applied) ? m.applied : '',
    };
  }
  return out;
}

// 换图、改词或更换来源后，旧的画风比对已不适用。保留原有审核记录和人工决定的展示范围。
export function clearStyleReview(rec, artworkChanged = false) {
  if (artworkChanged) {
    delete rec.styleOriginal;
    delete rec.styleChecked;
    rec.styleRecheck = true;
  }
  if (!rec.moderation?.styleReview) return;
  rec.moderation = { ...rec.moderation };
  delete rec.moderation.styleReview;
}

export function applyCommunityEdits(record, edits = {}, now = Date.now()) {
  const rec = normalizeCommunityRecord(record, record && record.status, now);
  const e = edits && typeof edits === 'object' ? edits : {};
  const has = name => Object.prototype.hasOwnProperty.call(e, name);
  const titleInput = has('title') ? e.title : rec.title;
  // 老审核页会原样回传两个顶层值。新版只提交实际编辑过的首图字段。
  const first = rec.images[0];
  const editFirst = e.editFirstImagePrompts === true;
  if (has('prompt')) {
    const next = cleanText(e.prompt, LIMITS.prompt);
    if (next !== rec.prompt || (editFirst && first?.rawTag != null && first.rawTag !== next)) clearStyleReview(rec, true);
    if (first && (editFirst || next !== rec.prompt) && (rec.perImagePrompts || 'rawTag' in first)) first.rawTag = next;
    rec.prompt = next;
  }
  if (has('negative')) {
    const next = cleanText(e.negative, LIMITS.negative);
    if (first && (editFirst || next !== rec.negative) && (rec.perImagePrompts || 'rawTag' in first || 'negative' in first)) first.negative = next;
    rec.negative = next;
  }
  if (has('comment')) rec.comment = cleanText(e.comment, LIMITS.comment);
  if (rec.styleOriginal) {
    const source = has('refEntry') ? communityRef(e.refEntry) : rec.styleOriginal;
    if (e.returnOnly === false || e.featured === true || source?.codexId !== rec.styleOriginal.codexId
        || source?.entryId !== rec.styleOriginal.entryId) {
      return { error: '这篇仅使用站内原配方，通过后只能作为对应词条的返图。' };
    }
  }
  const lockAuthor = rec.anonymous || rec.accountByline === true || Boolean(rec.anonymizedAt);
  if (!lockAuthor && has('submitter')) rec.submitter = cleanLine(e.submitter, LIMITS.submitter);
  if (!lockAuthor && has('authorUrl')) {
    rec.authorUrl = communityHttpUrl(e.authorUrl);
    if (e.authorUrl && !rec.authorUrl) return { error: '主页链接需要使用 http 或 https' };
  }
  if (has('featured')) {
    if (e.featured === true && !rec.featured) rec.featuredAt = now;
    rec.featured = e.featured === true;
  }
  if (has('nominate')) rec.nominate = e.nominate === true;
  if (has('tags')) rec.tags = normTags(e.tags);
  if (has('category')) rec.category = normCategory(e.category);
  if (has('nsfw')) {
    const nsfw = !!e.nsfw;
    if (!nsfw && rec.styleOriginal?.restricted) return { error: '这篇只用了受限画风词条的原配方，不能把词条返图移到常规区。' };
    // 维护者把常规区的稿改投到 NSFW 区：作者在「我的投稿」里看到「已改投到 NSFW 区」。改回常规就去掉。
    if (nsfw && !rec.nsfw) rec.zoneMovedAt = now;
    if (!nsfw) delete rec.zoneMovedAt;
    if (nsfw !== rec.nsfw) {
      clearStyleReview(rec);
      // 分区影响可选词条。原稿已经核实过的限制仍保留，未命中的稿在新区再核对。
      if (!rec.styleOriginal && rec.styleChecked) {
        delete rec.styleChecked;
        rec.styleRecheck = true;
      }
    }
    rec.nsfw = nsfw;
  }
  if (has('coverIndex')) rec.coverIndex = clampIndex(e.coverIndex, rec.images.length);
  // 逐张的模型家族，没改的那几张原样带回来，空串是清除。
  if (has('models')) {
    if (!Array.isArray(e.models) || e.models.length !== rec.images.length) return { error: '模型和图片数量对不上，重新打开这篇再改' };
    for (const [index, value] of e.models.entries()) {
      const model = cleanLine(value, 80);
      if (model === (rec.images[index].model || '')) continue;
      if (model && !isKnownModel(model)) return { error: '没有这个模型：' + model };
      clearStyleReview(rec);
      setImageModel(rec, index, { model });
    }
  }
  if (has('adminNote')) rec.adminNote = cleanText(e.adminNote, LIMITS.comment);
  // 关联法典词条（社区返图挂在哪个词条下）；null 或空值清除。
  if (has('refEntry')) {
    const ref = e.refEntry == null || e.refEntry === '' ? null : communityRef(e.refEntry);
    if (e.refEntry && !ref) return { error: '法典词条无效' };
    if (ref?.codexId !== rec.refEntry?.codexId || ref?.entryId !== rec.refEntry?.entryId) delete rec.matchedStyle;
    const proposal = rec.moderation?.styleReview;
    const suggested = rec.styleOriginal || (proposal?.matched && proposal.refEntry);
    if (!rec.refEntry && ref && suggested?.codexId === ref.codexId && suggested.entryId === ref.entryId) rec.matchedStyle = true;
    // 已手工解除或更换来源，不能从多画风提醒里重新挂回旧词条。
    if (proposal && (!ref || ref.codexId !== proposal.refEntry?.codexId || ref.entryId !== proposal.refEntry?.entryId)) {
      clearStyleReview(rec);
    }
    rec.refEntry = ref;
  }
  if (has('returnOnly')) {
    if (typeof e.returnOnly !== 'boolean') return { error: '请选择返图的展示范围' };
    if (e.returnOnly) rec.returnOnly = true;
    else delete rec.returnOnly;
  }
  if (rec.returnOnly && !STYLE_RETURN_BOOKS.includes(rec.refEntry?.codexId)) return { error: '仅作返图需要关联画师词典，请先选择词条或改为在绘集展示' };
  if (rec.returnOnly && rec.featured) return { error: '仅作返图和精选不能同时选择，请先调整展示范围' };
  if (!rec.prompt) return { error: 'Prompt 不能为空' };
  rec.title = defaultSubmissionTitle({ title: titleInput, category: rec.category, prompt: rec.prompt });
  rec.updatedAt = now;
  return { record: rec };
}

function clampIndex(value, length) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n < 0 || !length) return 0;
  return Math.min(Math.floor(n), Math.max(0, length - 1));
}

/* ---- R2 辅助 ---- */
export async function readJson(bucket, key) {
  const obj = await bucket.get(key);
  if (!obj) return null;
  try { return await obj.json(); } catch { return null; }
}

export async function listAll(bucket, prefix) {
  const keys = [];
  let cursor;
  do {
    const res = await bucket.list({ prefix, cursor });
    for (const o of res.objects) keys.push(o.key);
    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);
  return keys;
}

export async function readJsonBatch(bucket, keys) {
  const out = [];
  const BATCH = 20;
  for (let i = 0; i < keys.length; i += BATCH) {
    const part = await Promise.all(keys.slice(i, i + BATCH).map(k => readJson(bucket, k)));
    for (const r of part) if (r) out.push(r);
  }
  return out;
}

export async function deleteImages(env, found) {
  const id = found.id;
  const keys = (await Promise.all(['community/img/', PROTECTED_COMMUNITY_MEDIA_PREFIX]
    .map(prefix => listAll(env.STRINGS_BUCKET, `${prefix}${id}/`)))).flat();
  if (keys.length) {
    await requireTombstoneStore(env, found);
    await env.STRINGS_BUCKET.delete(keys);
  }
}

export function communityRecordKey(status, id) {
  return `community/${normCommunityStatus(status)}/${id}.json`;
}

export async function readCommunityRecord(env, status, id) {
  const found = await findCommunityRecord(env, id, [status]);
  if (status === 'approved' && found?.record.withdrawnAt) return null;
  return found?.record ?? null;
}

export async function findCommunityRecord(env, id, statuses = COMMUNITY_STATUSES) {
  if (!validId(id)) return null;
  const search = (Array.isArray(statuses) ? statuses : [statuses]).map(s => normCommunityStatus(s, '')).filter(Boolean);
  const current = await readRecord(env, 'community', id);
  if (current) return !current.deleted && search.includes(current.status)
    ? { ...current, record: normalizeCommunityRecord(current.record, current.status) } : null;
  // 旧目录副本只在 R2 里有；搬进 D1 时已一并导入。
  if (await storeMode(env) === 'd1') return null;
  for (const status of search) {
    const key = communityRecordKey(status, id);
    const object = await env.STRINGS_BUCKET.get(key);
    if (!object) continue;
    const record = await object.json();
    return { status, key, etag: object.etag, record: normalizeCommunityRecord(record, status) };
  }
  return null;
}

export async function listCommunityRecords(env, status) {
  const records = await listRecords(env, 'community', [status]);
  return records.filter(item => item.status === status).map(item => item.record);
}

export async function communityDuplicateHints(env, records, pending = records, includeApproved = false) {
  const hashes = new Set(records.flatMap(record => (record.images || []).map(image => image?.contentHash).filter(Boolean)));
  if (!hashes.size) return records;
  const pendingIds = new Set(pending.map(record => record.id));
  const approved = includeApproved
    ? (await approvedDuplicateCandidates(env, hashes, pendingIds)) ?? (await readReviewHintIndex(env, hashes, pendingIds))
      ?? await listCommunityRecords(env, 'approved')
    : [];
  return duplicateHints(records, [...pending, ...approved]);
}

export async function writeCommunityRecord(env, status, record, found) {
  if (!found) throw new Error('Missing expected community record version');
  const rec = normalizeCommunityRecord(record, status);
  if (!rec.merge && (rec.styleRecheck || (found.status !== 'approved' && !hasPublicHistory(found.record)))
    && (status === 'pending' || status === 'approved')) {
    await checkOriginalStyle(env, rec, { publishing: status === 'approved' });
    if (rec.styleOriginal && rec.featured) throw Object.assign(new Error('原样使用的画风只收作返图，不能设为精选'), { status: 400 });
    enforceOriginalStyle(rec);
    if (status === 'approved' || rec.styleChecked || rec.styleOriginal) delete rec.styleRecheck;
  }
  await writeRecord(env, 'community', rec.id, found, { status: rec.status, record: rec });
  return rec;
}

// 旧稿可凭发布时间识别。无时间戳的旧公开稿在第一次离开公开态时补记。
export function hasPublicHistory(record) {
  return Boolean(record.wasPublished || record.publishedAt || record.firstPublishedAt);
}

// 未修补的作者入口可能将无日期的旧公开稿写成待审。只在迁移这类旧作者稿时查实证。
export async function recoverLegacyPublicHistory(env, found) {
  if (!found?.canonical || found.deleted || ![1, 2].includes(found.version) || found.status === 'approved'
    || !found.record.ownerDigest || hasPublicHistory(found.record)) return found;
  const { id } = found;
  const bucket = env.STRINGS_BUCKET;
  const approvedPrefix = recordIndexPrefix('community', 'approved');
  let wasPublished = found.record.previousStatus === 'approved'
    || found.indexCleanupKeys?.some(key => key.startsWith(approvedPrefix) && key.endsWith(`/${id}.json`))
    || Boolean(await bucket.head(communityRecordKey('approved', id)));
  if (!wasPublished) {
    const snapshot = await bucket.get('community/community.json');
    if (!snapshot) return found;
    const data = await snapshot.json();
    if (!Array.isArray(data?.entries)) throw Object.assign(new Error('无法确认旧稿公开记录，请刷新后重试'), { status: 503 });
    wasPublished = data.entries.some(entry => entry?.id === id);
  }
  if (!wasPublished) return found;
  // 同说明重试或后台旧操作可能只重建快照；先按原版本保存证据，以免重建抹掉唯一线索。
  return writeRecord(env, 'community', id, found, { status: found.status, record: { ...found.record, wasPublished: true } });
}

export async function rebuildCommunityAfterWrite(env) {
  try {
    await rebuildCommunity(env);
  } catch (cause) {
    throw Object.assign(new Error('稿件状态已保存，公开列表同步未确认，请刷新后重试', { cause }), { status: 503, publicSyncFailed: true });
  }
}

export async function moveCommunityRecord(env, found, nextStatus, updates = {}) {
  const now = updates.now || Date.now();
  const status = normCommunityStatus(nextStatus);
  const fromStatus = found.status;
  const merged = { ...found.record, ...(updates.fields || {}) };
  // 改正向词并同时批准、换图后再投稿时，局部字段合并不能把已清除的旧比对结果补回来。
  if (updates.fields?.styleRecheck) {
    if (!updates.fields.styleOriginal) delete merged.styleOriginal;
    delete merged.styleChecked;
  }
  const rec = normalizeCommunityRecord(merged, status, now);
  if (fromStatus === 'approved' && status !== 'approved') rec.wasPublished = true;
  rec.status = status;
  rec.updatedAt = now;
  if (status === 'approved') {
    if (rec.withdrawnAt) throw Object.assign(new Error('作者已经撤回此投稿'), { status: 409 });
    // 旧稿的 publishedAt 可能已被恢复上架重写。只有确知本次为首次批准才记新增。
    const firstApproval = !hasPublicHistory(found.record) && (fromStatus === 'pending' || fromStatus === 'rejected');
    rec.firstPublishedAt = Number(found.record.firstPublishedAt ?? (firstApproval ? now : 0));
    rec.publishedAt = now;
    rec.hiddenAt = 0;
    rec.deletedAt = 0;
  } else if (status === 'hidden') {
    rec.hiddenAt = now;
  } else if (status === 'deleted') {
    rec.deletedAt = now;
    rec.previousStatus = fromStatus;
  } else if (status === 'rejected') {
    rec.rejectedAt = now;
  }
  const saved = await writeCommunityRecord(env, status, rec, found);
  // 旧调用方默认仍立即刷新公开聚合；统一管理 API 的批量操作可显式延迟，
  // 待整批记录写完后只重建一次。
  if ((fromStatus === 'approved' || status === 'approved') && updates.rebuild !== false) {
    await rebuildCommunity(env);
  }
  return saved;
}

/* ---- 投稿记录 -> 前端 entry（图片转绝对 URL，供实时共创法典适配器读取） ---- */
export function toEntry(env, rec) {
  const anonymous = rec.anonymous || Boolean(rec.anonymizedAt);
  const accountByline = rec.accountByline === true && !anonymous;
  const returnSourceIds = returnSources(rec);
  return {
    id: rec.id,
    title: rec.title || '',
    prompt: rec.prompt || '',
    negative: rec.negative || '',
    comment: rec.comment || '',
    tags: Array.isArray(rec.tags) ? rec.tags : [],
    category: normCategory(rec.category),
    nsfw: !!rec.nsfw,
    ...(rec.rating || rec.level ? { rating: String(rec.rating || rec.level).toLowerCase() } : {}),
    submitter: anonymous || accountByline ? '' : rec.submitter || '',
    authorUrl: anonymous || accountByline ? '' : communityHttpUrl(rec.authorUrl), model: cleanLine(rec.model, 80),
    ...(anonymous ? { anonymous: true } : {}),
    ...(accountByline ? { accountByline: true } : {}),
    ...(rec.refEntry ? { refEntry: { codexId: rec.refEntry.codexId, entryId: rec.refEntry.entryId } } : {}),
    ...(rec.refEntry && rec.returnOnly === true && !rec.featured && { returnOnly: true }),
    ...(rec.refEntry && rec.matchedStyle === true && { matchedStyle: true }),
    ...(returnSourceIds.length && { returnSourceIds, returnUpdatedAt: Number(rec.returnUpdatedAt) || 0 }),
    ...(rec.featured === true ? { featured: true, featuredAt: Number(rec.featuredAt || rec.firstPublishedAt || rec.publishedAt || rec.createdAt || 0) } : {}),
    ...(rec.characterPrompts ? { characterPrompts: characterSlots(rec.characterPrompts) } : {}),
    ...(rec.perImagePrompts === true ? { perImagePrompts: true } : {}),
    firstPublishedAt: Number(rec.firstPublishedAt || 0),
    createdAt: rec.createdAt || 0,
    coverIndex: Number(rec.coverIndex || 0),
    images: (rec.images || []).map(im => {
      const key = String(im && im.key || '');
      const image = { file: key ? imageUrl(env, key) : normalizeImageFile(im && im.file) };
      if (im.origKey) image.original = imageUrl(env, im.origKey);
      if (im.origKey && Number(im.origBytes) > 0) image.originalBytes = Number(im.origBytes);
      if (im.width && im.height) { image.width = im.width; image.height = im.height; }
      const params = publicImageParams(im.params);
      if (params) image.params = params;
      Object.assign(image, imagePromptFields(im));
      if (IMAGE_LABELS.includes(im.label)) image.label = im.label;
      return image;
    }),
  };
}

/* ---- 后台合并为套图（_community-merge.js）留在记录上的两个字段 ---- */

// 合并出来的套图带 merge：{ at, opId, sources: [{ id, title, createdAt, copiedKeys }], backup }。
export function mergeInfo(record) {
  const merge = record?.merge;
  return merge && typeof merge === 'object' && Array.isArray(merge.sources) && merge.backup && typeof merge.backup === 'object' ? merge : null;
}

// 公开列表的旧 ID → 套图 ID（只取已公开的套图；别名不盖住仍然存在的条目）。
export function mergeAliases(records) {
  const live = new Set(records.map(record => record.id));
  const aliases = {};
  for (const record of records) {
    for (const source of mergeInfo(record)?.sources || []) {
      const sourceId = String(source?.id || '');
      if (validId(sourceId) && sourceId !== record.id && !live.has(sourceId)) aliases[sourceId] = record.id;
    }
  }
  return aliases;
}

// 后台条目上的合并摘要：不带备份和复制出来的 key，只够界面显示。被并掉的稿带 mergedInto。
export function mergeSummary(record) {
  const merge = mergeInfo(record);
  const into = record?.mergedInto;
  return {
    merge: merge ? { at: Number(merge.at) || 0, sources: merge.sources.map(source => ({ id: String(source?.id || ''), title: cleanLine(source?.title, LIMITS.title) })) } : null,
    mergedInto: into?.id ? { id: String(into.id), title: cleanLine(into.title, LIMITS.title), at: Number(into.at) || 0, count: Number(into.count) || 0 } : null,
  };
}

export function toAdminEntry(env, rec, status = rec && rec.status) {
  const item = normalizeCommunityRecord(rec, status);
  delete item.ownerDigest;
  delete item.wasPublished;
  return {
    ...item,
    ...mergeSummary(item),
    images: (item.images || []).map((im, index) => {
      const key = String(im && im.key || '');
      return {
        key,
        file: key ? imageUrl(env, key) : normalizeImageFile(im && im.file),
        origKey: String(im && im.origKey || ''),
        original: im && im.origKey ? imageUrl(env, im.origKey) : '',
        width: Number(im && im.width || 0),
        height: Number(im && im.height || 0),
        params: im && im.params ? im.params : null,
        hashChecked: Boolean(im?.contentHash),
        ...imagePromptFields(im),
        label: String(im && im.label || ''),
        index,
      };
    }),
  };
}

export function emptyCollection() {
  return { title: '社区绘集', author: '', categories: [], entries: [], imagedCount: 0 };
}

// 重新生成聚合发布文件 community/community.json（每次通过/下架后调用）
export async function rebuildCommunity(env, { pendingOnly = false } = {}) {
  const bucket = env.STRINGS_BUCKET;
  const aggregateKey = COMMUNITY_PUBLIC_KEY;
  // 机审、账号清理和撤回补建也能进入这里。freeze 读的是迁移前的旧记录，绝不能拿它发布。
  const mode = await requireWritable(env);
  for (let attempt = 1; attempt <= 3; attempt++) {
    // 必须先读发布版本，再扫描记录；否则旧记录可能配上刚下架后的新 ETag。
    const [previous, withdrawals] = await Promise.all([
      bucket.head(aggregateKey), withdrawalState(env).catch(() => null),
    ]);
    // 兼容旧审核器遗留的状态冲突：作者已撤回的作品不得进入任何公开列表或返图。
    const publication = await readCommunityPublication(env, previous);
    if (pendingOnly && !publication?.pending) return;
    const records = (publication?.records ?? await listCommunityRecords(env, 'approved')).filter(record => !record.withdrawnAt);
    const log = { event: 'community_rebuild', attempt, approvedCount: records.length, readBatches: Math.ceil(records.length / 20) };
    if (records.length >= 900) console.warn(JSON.stringify({ ...log, risk: 'internal_subrequest_limit' }));
    else console.log(JSON.stringify(log));
    // 同内容、同毫秒的重建也必须改变对象字节，防止 ETag 重复放行旧快照。
    const revision = crypto.randomUUID();
    // D1 下查重直接查 submission_images 表，不再另存加密查重索引。
    const reviewHints = mode === 'd1' ? '' : await writeReviewHintIndex(env, revision, records);
    records.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const entries = records.map(r => toEntry(env, r));
    const categories = communityCategoriesFromEntries(entries);
    // 后台合并成套图的旧 ID：旧收藏、旧链接据此跳到套图。
    const entryAliases = mergeAliases(records);
    const returnForwardThrough = filterReturnSources(entries, entryAliases);
    const data = {
      ...emptyCollection(),
      categories,
      entries,
      imagedCount: entries.filter(e => e.images.length).length,
      ...(Object.keys(entryAliases).length ? { entryAliases } : {}),
      generatedAt: Date.now(),
      revision,
    };
    // 顶栏的近期过审计数和画师返图目录按范围读取，与公开作品共享同一版快照。
    const snapshot = communitySnapshot(data);
    if (await storeMode(env, { fresh: true }) !== mode) throw frozenError();
    const written = await bucket.put(aggregateKey, snapshot.body, {
      customMetadata: { ...snapshot.metadata, ...(reviewHints && { reviewHints }),
        ...(publication && { publicVersion: String(publication.version) }),
        ...(returnForwardThrough && { returnForwardThrough: String(returnForwardThrough) }) },
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      onlyIf: previous ? { etagMatches: previous.etag } : new Headers({ 'if-none-match': '*' }),
    });
    if (written) {
      const [current] = await Promise.all([
        publication ? confirmPublicSync(env, publication.version) : true,
        removeReviewHintIndex(bucket, previous?.customMetadata?.reviewHints),
        finishWithdrawals(env, withdrawals?.settled),
        invalidateCommunityPublicCache(env),
      ]);
      if (current) return data;
      // 条件写期间又有稿件变化。和 ETag 冲突一样，重新取头、重读当前正文，最多三轮。
      continue;
    }
    await removeReviewHintIndex(bucket, reviewHints);
    // 条件写冲突不能复用本轮 records，也不能回退成无条件覆盖。
    console.warn(JSON.stringify({ event: 'community_rebuild_conflict', attempt }));
  }
  const error = new Error('公开列表更新冲突，记录状态可能已改变；刷新页面核对后重试');
  error.status = 503;
  throw error;
}
