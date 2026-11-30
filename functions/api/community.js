'use strict';

import {
  json, emptyCollection, normalizeImageFile,
  normCategory, communityCategoriesFromEntries,
} from '../_lib.js';
import { readCommunityLikeSnapshot } from '../_engagements.js';

// 2026-11-30 起 NSFW 作品临时下架（维护者要求）：广场列表不出，作品记录原样留在后台，审核后台照常能看、能改。
// 恢复展示时把这里改回 false。判定与主站分级同义：nsfw 标记、受限分级、任一张图标为 nsfw。
const HIDE_NSFW = true;
function isNsfwEntry(entry) {
  const rating = String(entry.rating || entry.level || '').trim().toLowerCase();
  return Boolean(entry.nsfw) || ['restricted', 'r18', 'nsfw', 'r18g'].includes(rating)
    || (Array.isArray(entry.images) && entry.images.some(image => image && image.label === 'nsfw'));
}
const publicEntry = entry => Boolean(entry) && typeof entry === 'object' && !(HIDE_NSFW && isNsfwEntry(entry));

function normalizeCommunityData(data) {
  const empty = emptyCollection();
  const base = data && typeof data === 'object' ? data : empty;
  const entries = Array.isArray(base.entries) ? base.entries.filter(publicEntry).map(entry => {
    if (!entry || typeof entry !== 'object') return entry;
    const images = Array.isArray(entry.images) ? entry.images.map(image => {
      if (typeof image === 'string') return normalizeImageFile(image);
      if (!image || typeof image !== 'object') return image;
      const out = { ...image, file: normalizeImageFile(image.file) };
      if (out.original) out.original = normalizeImageFile(out.original);
      return out;
    }) : [];
    return { ...entry, category: normCategory(entry.category), images };
  }) : [];
  return {
    ...empty,
    ...base,
    title: empty.title,
    entries,
    categories: communityCategoriesFromEntries(entries),
    imagedCount: entries.filter(e => e && Array.isArray(e.images) && e.images.length).length,
  };
}

async function withLikes(env, request, data) {
  const normalized = normalizeCommunityData(data);
  const snapshot = await readCommunityLikeSnapshot(env, normalized.entries, request);
  return {
    ...normalized,
    features: { ...(normalized.features || {}), likes: snapshot.available },
    entries: normalized.entries.map(entry => ({
      ...entry,
      likeCount: snapshot.counts.get(String(entry && entry.id || '')) || 0,
      liked: snapshot.liked.has(String(entry && entry.id || '')),
    })),
  };
}

// GET /api/community — 已发布的社区投稿列表（strings.js 的 dataUrl 指向这里）
export async function onRequestGet(context = {}) {
  const env = context.env || {};
  const request = context.request;
  if (!env.STRINGS_BUCKET) return json(await withLikes(env, request, emptyCollection()));
  const obj = await env.STRINGS_BUCKET.get('community/community.json');
  if (!obj) return json(await withLikes(env, request, emptyCollection()));
  const data = await obj.json().catch(() => null);
  return json(await withLikes(env, request, data));
}
