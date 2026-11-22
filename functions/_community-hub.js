import { cleanLine, communityHttpUrl } from './_lib.js';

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
  return communityHttpUrl(path);
}

function safeSample(entry) {
  const images = entry.images || [];
  const image = images[Number(entry.coverIndex) || 0] || images[0];
  const path = typeof image === 'string' ? image : image?.file;
  const url = mediaUrl(path);
  return url ? { id: entry.id, title: entry.title, image: url } : null;
}

function safeForActivity(entry) {
  const rating = String(entry.rating || entry.level || '').trim().toLowerCase();
  return !entry.nsfw && (!rating || ['safe', 'general', 'sfw'].includes(rating))
    && !(entry.images || []).some(im => im?.label === 'nsfw');
}

export function compactActivity(entries, now = Date.now()) {
  const recent = entries.filter(entry => entry && (!entry.status || entry.status === 'approved') && safeForActivity(entry)
      && entry.firstPublishedAt > now - 7 * 86400000 && entry.firstPublishedAt <= now)
    .sort((a, b) => b.firstPublishedAt - a.firstPublishedAt);
  let imageCount = 0;
  return recent.map(entry => {
    const sample = imageCount < 3 && safeSample(entry);
    if (sample) { imageCount++; return [entry.firstPublishedAt, sample]; }
    return [entry.firstPublishedAt];
  });
}

export function activitySummary(compact, now = Date.now()) {
  const day = 86400000;
  const recent = compact.filter(([time]) => time > now - 7 * day && time <= now);
  const today = recent.filter(([time]) => time > now - day);
  return { dayCount: today.length,
    weekCount: recent.length, latestAt: recent[0]?.[0] || 0,
    samples: (today.length ? today : recent).map(([, sample]) => sample).filter(Boolean).slice(0, 3) };
}

function returnCard(entry) {
  return {
    id: entry.id, title: entry.title, firstPublishedAt: entry.firstPublishedAt || 0,
    characterPrompts: entry.characterPrompts || [], nsfw: Boolean(entry.nsfw), rating: entry.rating || entry.level || '',
    coverIndex: entry.coverIndex || 0, submitter: entry.submitter || '', tags: entry.tags || [], prompt: entry.prompt || '',
    category: entry.category || [], images: (entry.images || []).map(image =>
      typeof image === 'string' ? { file: mediaUrl(image) } : { file: mediaUrl(image?.file), label: image?.label,
        width: image?.width, height: image?.height, rawTag: image?.rawTag, characterPrompts: image?.characterPrompts }),
  };
}

function matchesReturn(entry, codexId, entryId) {
  return entry && (!entry.status || entry.status === 'approved')
    && entry.refEntry?.codexId === codexId && entry.refEntry?.entryId === entryId;
}

export function returnEntries(entries, codexId, entryId) {
  if (!codexId || !entryId) return [];
  return entries.filter(entry => matchesReturn(entry, codexId, entryId)).map(returnCard);
}

// 返图目录只存偏移和长度。铃铛和词条灯箱按相同 ETag 读取各自的 JSON 字节范围。
export const ACTIVITY_PREFIX = '{"activity":';
export const INDEX_PREFIX = ',"returnIndex":';
export const ROWS_PREFIX = ',"returnGroups":[';

export function communitySnapshot(data) {
  const groups = new Map();
  for (const entry of data.entries) {
    const ref = entry.refEntry;
    if (!ref?.codexId || !ref.entryId) continue;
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
    metadata: { activityBytes: String(encoder.encode(activity).byteLength), returnIndexBytes: String(encoder.encode(index).byteLength) },
  };
}

// 仅后台队列使用服务器从原件（无原件时从缩图）计算的字节摘要。
// 历史稿件无摘要时跳过，旁证不参与自动驳回。
export function duplicateHints(records, candidates) {
  const byHash = new Map();
  for (const record of candidates) {
    for (const [index, im] of (record.images || []).entries()) {
      if (!im.contentHash) continue;
      const matches = byHash.get(im.contentHash) || [];
      matches.push({ id: record.id, index });
      byHash.set(im.contentHash, matches);
    }
  }
  return records.map(record => ({
    ...record,
    duplicateImages: (record.images || []).flatMap((image, index) => {
      const others = (byHash.get(image.contentHash) || []).filter(hit => hit.id !== record.id || hit.index !== index);
      return others.length ? [{ index, ids: [...new Set(others.map(hit => hit.id))].slice(0, 6) }] : [];
    }),
  }));
}
