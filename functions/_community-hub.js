import { cleanLine, communityHttpUrl, normalizeImageFile, PROTECTED_COMMUNITY_MEDIA_URL_PREFIX, COMMUNITY_ASSET_KEY_RE } from './_lib.js';

const topicKey = 'community/settings/topic.json';
const blankTopic = Object.freeze({ title: '', tag: '' });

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
  if (body.revision != null && body.revision !== current.revision) throw Object.assign(new Error('主题刚刚变化，请刷新'), { status: 409 });
  const result = await bucket.put(topicKey, JSON.stringify({ title, tag }), {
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

export function safeForActivity(entry) {
  const rating = String(entry.rating || entry.level || '').trim().toLowerCase();
  return !entry.nsfw && (!rating || ['safe', 'general', 'sfw'].includes(rating))
    && !(entry.images || []).some(im => im?.label === 'nsfw');
}

// 广场与受保护媒体共用当前的公开分级判定。
const HIDE_NSFW = true;
export function publicCommunityEntry(entry) {
  return Boolean(entry) && typeof entry === 'object' && (!HIDE_NSFW || safeForActivity(entry));
}

export function compactActivity(entries, now = Date.now()) {
  return entries.filter(entry => entry && (!entry.status || entry.status === 'approved') && safeForActivity(entry)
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
