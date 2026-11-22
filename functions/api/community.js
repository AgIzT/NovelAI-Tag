'use strict';

import {
  json, emptyCollection, normalizeImageFile,
  normCategory, communityCategoriesFromEntries,
} from '../_lib.js';
import { ACTIVITY_PREFIX, INDEX_PREFIX, ROWS_PREFIX, activitySummary, compactActivity, readTopic, returnEntries } from '../_community-hub.js';
import { readCommunityLikeSnapshot } from '../_engagements.js';

function normalizeCommunityData(data) {
  const empty = emptyCollection();
  const { activity, returnIndex, returnGroups, ...base } = data && typeof data === 'object' ? data : empty;
  const entries = Array.isArray(base.entries) ? base.entries.map(entry => {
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

// GET /api/community — 主站共创法典的实时来源；不进入不可变法典 release。
export async function onRequestGet(context = {}) {
  const env = context.env || {};
  const request = context.request;
  const query = request && new URL(request.url).searchParams;
  const view = query?.get('view');
  const bucket = env.STRINGS_BUCKET;
  const key = 'community/community.json';
  if (view === 'activity') {
    if (!bucket) return json({ available: false, ...activitySummary([]), topic: null }, 503);
    try {
      return await readActivity(bucket, key);
    } catch {
      return json({ available: false, ...activitySummary([]), topic: null }, 503);
    }
  }
  if (view === 'returns') {
    if (!bucket) return json({ available: false, entries: [] }, 503);
    try {
      return await readReturns(bucket, key, query.get('codexId'), query.get('entryId'));
    } catch {
      return json({ available: false, entries: [] }, 503);
    }
  }
  const obj = bucket && await bucket.get(key);
  const data = obj && await obj.json().catch(() => null);
  return json({
    ...await withLikes(env, request, data),
    topic: await readTopic(bucket),
    revision: String(obj?.etag || data?.generatedAt || ''),
  });
}

async function readActivity(bucket, key) {
  const topic = await readTopic(bucket);
  const head = bucket && await bucket.head(key);
  const length = Number(head?.customMetadata?.activityBytes || 0);
  if (length && head.etag) {
    const compact = await readPart(bucket, key, head.etag, ACTIVITY_PREFIX.length, length);
    if (Array.isArray(compact)) return json({ available: true, ...activitySummary(compact), topic });
  }
  const snapshot = head && await (await bucket.get(key))?.json();
  if (head && !Array.isArray(snapshot?.entries)) throw new Error('invalid collection');
  return json({ available: true, ...activitySummary(compactActivity(snapshot?.entries || [])), topic });
}

async function readPart(bucket, key, etag, offset, length) {
  const part = await bucket.get(key, { range: { offset, length }, onlyIf: { etagMatches: etag } });
  return part?.body ? part.json() : null;
}

async function readReturns(bucket, key, codexId, entryId) {
  if (!codexId || !entryId) return json({ available: true, entries: [] });
  const head = await bucket.head(key);
  if (!head) return json({ available: true, entries: [] });
  const activityBytes = Number(head.customMetadata?.activityBytes);
  const indexBytes = Number(head.customMetadata?.returnIndexBytes);
  if (activityBytes > 0 && indexBytes > 0) {
    const indexStart = ACTIVITY_PREFIX.length + activityBytes + INDEX_PREFIX.length;
    const index = await readPart(bucket, key, head.etag, indexStart, indexBytes);
    if (index) {
      const position = index[JSON.stringify([codexId, entryId])];
      if (!position) return json({ available: true, entries: [] });
      const rowStart = indexStart + indexBytes + ROWS_PREFIX.length + position[0];
      const entries = await readPart(bucket, key, head.etag, rowStart, position[1]);
      if (Array.isArray(entries)) return json({ available: true, entries });
    }
  }
  const snapshot = await (await bucket.get(key))?.json();
  if (!Array.isArray(snapshot?.entries)) throw new Error('invalid collection');
  return json({ available: true, entries: returnEntries(snapshot.entries, codexId, entryId) });
}
