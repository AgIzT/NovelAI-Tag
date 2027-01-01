import { cleanLine, communityHttpUrl, normalizeImageFile, PROTECTED_COMMUNITY_MEDIA_URL_PREFIX, COMMUNITY_ASSET_KEY_RE } from './_community-fields.js';

export const COMMUNITY_TOPIC_KEY = 'community/settings/topic.json';
const topicKey = COMMUNITY_TOPIC_KEY;
const blankTopic = Object.freeze({ title: '', tag: '' });

export const COMMUNITY_PUBLIC_CACHE_TTL_S = 300;
export const COMMUNITY_META_CACHE_TTL_S = 20;

export function defaultWorkerCache() {
  const cache = typeof globalThis.caches === 'object' ? globalThis.caches?.default : null;
  return cache && typeof cache.match === 'function' && typeof cache.put === 'function' ? cache : null;
}

export function communityPublicCacheKey(env, nsfwZone = false) {
  const scope = encodeURIComponent(`${String(env?.STRINGS_PUBLIC_BASE || '')}|${String(env?.ACCOUNT_SUBMISSION_CATALOG || '')}`);
  return `https://community-public-cache.internal/v1/feed?scope=${scope}&nsfw=${nsfwZone ? '1' : '0'}`;
}

export function communityMetaCacheKey(env) {
  const scope = encodeURIComponent(`${String(env?.STRINGS_PUBLIC_BASE || '')}|${String(env?.ACCOUNT_SUBMISSION_CATALOG || '')}`);
  return `https://community-public-cache.internal/v1/meta?scope=${scope}`;
}

export async function invalidateCommunityPublicCache(env) {
  const cache = defaultWorkerCache();
  if (!cache || typeof cache.delete !== 'function') return;
  try {
    await Promise.allSettled([
      cache.delete(communityPublicCacheKey(env, false)),
      cache.delete(communityPublicCacheKey(env, true)),
      cache.delete(communityMetaCacheKey(env)),
    ]);
  } catch { /* 单机房缓存清理失败不阻断写入，最多等待短 TTL 过期。 */ }
}

export async function readTopic(bucket) {
  const stored = bucket && await bucket.get(topicKey);
  if (!stored) return { ...blankTopic, revision: '' };
  const value = await stored.json();
  return { title: cleanLine(value.title, 80), tag: cleanLine(value.tag, 30), revision: stored.etag };
}

export async function updateTopic(bucket, body) {
  const title = cleanLine(body.title, 80);
  const tag = cleanLine(body.tag, 30).replace(/^#+/, '');
  if (Boolean(title) !== Boolean(tag)) throw Object.assign(new Error('请同时填写主题与标签，或同时清空'), { status: 400 });
  const current = await readTopic(bucket);
  if ((body.revision ?? '') !== current.revision) throw Object.assign(new Error('主题刚刚变化，请刷新'), { status: 409 });
  // 同名同标签的下一期也要换 ETag，旧窗口不能拿上一期的版本关闭它。
  const result = await bucket.put(topicKey, JSON.stringify({ title, tag, change: crypto.randomUUID() }), {
    onlyIf: current.revision ? { etagMatches: current.revision } : new Headers({ 'if-none-match': '*' }),
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  if (!result) throw Object.assign(new Error('主题刚刚变化，请刷新'), { status: 409 });
  return { title, tag, revision: result.etag };
}

function mediaUrl(path) {
  if (typeof path !== 'string' || !path || path.length > 2048) return '';
  if (/^\/r2\/community\/img\/[\w./-]+$/.test(path) && !path.includes('..')) return path;
  if (path.startsWith(PROTECTED_COMMUNITY_MEDIA_URL_PREFIX) && COMMUNITY_ASSET_KEY_RE.test(path.slice('/r2/'.length))) return path;
  return communityHttpUrl(path);
}

const entryRating = entry => String(entry?.rating || entry?.level || '').trim().toLowerCase();

// 常规作品：动态、分享卡、精选外链只出这一类。
export function safeForActivity(entry) {
  const rating = entryRating(entry);
  return !entry.nsfw && (!rating || ['safe', 'general', 'sfw'].includes(rating))
    && !(entry.images || []).some(im => im?.label === 'nsfw');
}

// 属于 NSFW 区的作品。R18G 和认不出的分级都不算，开了 NSFW 区也不公开。
export function zoneNsfwEntry(entry) {
  if (!entry || typeof entry !== 'object' || safeForActivity(entry)) return false;
  const rating = entryRating(entry);
  if (rating && !['safe', 'general', 'sfw', 'nsfw', 'r18', 'restricted'].includes(rating)) return false;
  return Boolean(entry.nsfw) || ['nsfw', 'r18', 'restricted'].includes(rating)
    || (entry.images || []).some(im => im?.label === 'nsfw');
}

// 广场、返图与受保护媒体共用的公开分级判定：NSFW 区关着时只公开常规作品。
export function publicCommunityEntry(entry, nsfwZone = false) {
  return Boolean(entry) && typeof entry === 'object' && (safeForActivity(entry) || (nsfwZone === true && zoneNsfwEntry(entry)));
}

/* ---- NSFW 区总开关（2026-12-06 维护者定：常规 / NSFW 两区，不混排）。关着时和 11-30 起的做法一样：不收、不公开 ---- */

export const NSFW_ZONE_SETTINGS_KEY = 'community/settings/nsfw-zone.json';
const ZONE_CACHE_MS = 15000;
const zoneCache = new WeakMap();

export async function readNsfwZoneSettings(bucket) {
  try {
    const object = bucket && await bucket.get(NSFW_ZONE_SETTINGS_KEY);
    if (!object) return { enabled: false, updatedAt: 0, by: '' };
    const value = await object.json();
    return { enabled: value?.enabled === true, updatedAt: Number(value?.updatedAt) || 0, by: cleanLine(value?.by, 20), etag: object.etag };
  } catch {
    return { enabled: false, updatedAt: 0, by: '' };
  }
}

export async function writeNsfwZoneSettings(bucket, enabled, { now = Date.now(), by = 'admin' } = {}) {
  if (typeof enabled !== 'boolean') throw Object.assign(new Error('NSFW 区开关只能是开或关'), { status: 400 });
  const value = { enabled, updatedAt: now, by: cleanLine(by, 20) };
  await bucket.put(NSFW_ZONE_SETTINGS_KEY, JSON.stringify(value), { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
  zoneCache.set(bucket, { at: now, enabled });
  return value;
}

// 媒体路由每张图都会问一次，同一实例内缓存 15 秒；读失败按关处理。
export async function nsfwZoneEnabled(env, now = Date.now()) {
  const bucket = env?.STRINGS_BUCKET;
  if (!bucket) return false;
  const cached = zoneCache.get(bucket);
  if (cached && now - cached.at < ZONE_CACHE_MS) return cached.enabled;
  const { enabled } = await readNsfwZoneSettings(bucket);
  zoneCache.set(bucket, { at: now, enabled });
  return enabled;
}

export function compactActivity(entries, now = Date.now()) {
  return entries.filter(entry => entry && !entry.returnOnly && (!entry.status || entry.status === 'approved') && safeForActivity(entry)
      && entry.firstPublishedAt > now - 7 * 86400000 && entry.firstPublishedAt <= now)
    .map(entry => [entry.firstPublishedAt]);
}

export function activitySummary(compact, now = Date.now()) {
  const day = 86400000;
  let dayCount = 0, weekCount = 0;
  // 旧快照可能在时间戳后存了样图；顶栏只读取首项。
  for (const [time] of compact) {
    if (time > now - 7 * day && time <= now) {
      weekCount++;
      if (time > now - day) dayCount++;
    }
  }
  return { dayCount, weekCount };
}

function returnImageFile(file) {
  const value = normalizeImageFile(file);
  if (value.startsWith('//')) return communityHttpUrl('https:' + value);
  // 旧稿的相对文件名仍由主站按 images/strings 解析。
  if (value && value.length <= 2048 && !/^[a-z][a-z\d+.-]*:|^[/\\]/i.test(value)
      && !value.includes('\\') && !value.split('/').includes('..')) return value;
  return mediaUrl(value);
}

function returnCard(entry) {
  return {
    id: entry.id, title: entry.title, firstPublishedAt: entry.firstPublishedAt || 0, createdAt: entry.createdAt || 0,
    characterPrompts: entry.characterPrompts || [], nsfw: Boolean(entry.nsfw), rating: entry.rating || entry.level || '',
    coverIndex: entry.coverIndex || 0, submitter: entry.anonymous ? '' : entry.submitter || '',
    ...(entry.anonymous ? { anonymous: true } : {}),
    ...(entry.accountByline === true ? { accountByline: true } : {}),
    ...(entry.authorUid ? { authorUid: entry.authorUid } : {}),
    ...(entry.authorAvatar ? { authorAvatar: entry.authorAvatar } : {}),
    ...(entry.authorUrl ? { authorUrl: entry.authorUrl } : {}),
    ...(entry.catalogSource ? { catalogSource: entry.catalogSource } : {}),
    tags: entry.tags || [], prompt: entry.prompt || '',
    category: entry.category || [], images: (entry.images || []).map(image =>
      typeof image === 'string' ? { file: returnImageFile(image) } : { file: returnImageFile(image?.file), label: image?.label,
        width: image?.width, height: image?.height, rawTag: image?.rawTag, characterPrompts: image?.characterPrompts }),
  };
}

export function returnEntries(entries, codexId, entryIds) {
  const sources = new Set((Array.isArray(entryIds) ? entryIds : [entryIds]).filter(Boolean));
  if (!codexId || !sources.size) return [];
  return entries.filter(entry => entry?.refEntry && (!entry.status || entry.status === 'approved')
    && entry.refEntry.codexId === codexId && sources.has(entry.refEntry.entryId)).map(returnCard);
}

// 返图目录只存偏移和长度。一次查询涉及的例图均从同一版快照读取。
export const ACTIVITY_PREFIX = '{"activity":';
export const INDEX_PREFIX = ',"returnIndex":';
export const ROWS_PREFIX = ',"returnGroups":[';
export const RETURN_INDEX_VERSION = '2';

export function communitySnapshot(data) {
  const groups = new Map();
  for (const entry of data.entries) {
    const ref = entry?.refEntry;
    if (!ref?.codexId || !ref.entryId || (entry.status && entry.status !== 'approved')) continue;
    const key = JSON.stringify([ref.codexId, ref.entryId]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(returnCard(entry));
  }
  const offsetIndex = Object.create(null);
  const encoder = new TextEncoder();
  const rows = [];
  let offset = 0;
  for (const [key, group] of groups) {
    const row = JSON.stringify(group);
    const size = encoder.encode(row).byteLength;
    offsetIndex[key] = [offset, size];
    rows.push(row);
    offset += size + 1;
  }
  const activity = JSON.stringify(compactActivity(data.entries));
  const index = JSON.stringify(offsetIndex);
  return {
    body: ACTIVITY_PREFIX + activity + INDEX_PREFIX + index + ROWS_PREFIX + rows.join(',') + '],' + JSON.stringify(data).slice(1),
    metadata: { activityBytes: String(encoder.encode(activity).byteLength), returnIndexBytes: String(encoder.encode(index).byteLength),
      returnIndexVersion: RETURN_INDEX_VERSION },
  };
}

// 仅后台队列使用服务器从原件（无原件时从缩图）计算的字节摘要。
// 历史稿件无摘要时跳过，旁证不参与自动驳回。
export function duplicateHints(records, candidates) {
  const byHash = new Map();
  for (const record of candidates) {
    for (const [index, im] of (record.images || []).entries()) {
      if (!im?.contentHash) continue;
      const matches = byHash.get(im.contentHash) || new Map();
      const match = matches.get(record.id);
      if (match) {
        if (match.index !== index) match.multiple = true;
      } else if (matches.size < 7) {
        // 最多排除本图所在的一条记录，预留第七个 ID 就能保留原先的六条提示。
        matches.set(record.id, { index, multiple: false });
      }
      byHash.set(im.contentHash, matches);
    }
  }
  return records.map(record => ({
    ...record,
    duplicateImages: (record.images || []).flatMap((image, index) => {
      const ids = [];
      for (const [id, match] of byHash.get(image?.contentHash) || []) {
        if (id === record.id && match.index === index && !match.multiple) continue;
        ids.push(id);
        if (ids.length === 6) break;
      }
      return ids.length ? [{ index, ids }] : [];
    }),
  }));
}
