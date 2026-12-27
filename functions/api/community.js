'use strict';

import {
  json, emptyCollection, normalizeImageFile,
  normCategory, communityCategoriesFromEntries, listCommunityRecords, rebuildCommunity, rebuildCommunityAfterWrite,
} from '../_lib.js';
import { readPublicSync, schedulePublicRepair } from '../_community-public-sync.js';
import { scheduleWithdrawalRepair, withdrawalState } from '../_community-withdrawal.js';
import {
  ACTIVITY_PREFIX, INDEX_PREFIX, ROWS_PREFIX, RETURN_INDEX_VERSION, activitySummary, compactActivity, readTopic, returnEntries,
  publicCommunityEntry, nsfwZoneEnabled, COMMUNITY_TOPIC_KEY, COMMUNITY_PUBLIC_CACHE_TTL_S, COMMUNITY_META_CACHE_TTL_S,
  defaultWorkerCache, communityPublicCacheKey, communityMetaCacheKey,
} from '../_community-hub.js';
import {
  communityLikesAvailable, readActorLikedIds, readCommunityLikeCounts, readCommunityLikeSnapshot,
} from '../_engagements.js';
import { attachPublicAuthors, attachPublicAuthorsWithStatus } from '../_account-submissions.js';
import { readWorkStats } from '../_work-stats.js';
import { filterReturnSources } from '../_community-return-sources.js';
import { communityEntryId } from '../../site/assets/community/constants.js';
import { mergePreviewEntries, readFeaturedProductionCatalog, readProductionCatalog, usesProductionCatalog } from '../_community-preview.js';
import {
  COMMUNITY_PREVIEW_MANIFEST, communityPreviewManifest, communityPreviewUrls, preferCommunityPreviews,
} from '../_community-preview-media.js';

function normalizeCommunityData(data, nsfwZone = false) {
  const empty = emptyCollection();
  const { activity, returnIndex, returnGroups, entryAliases: rawAliases, ...base } = data && typeof data === 'object' ? data : empty;
  const entries = Array.isArray(base.entries) ? base.entries.filter(entry => publicCommunityEntry(entry, nsfwZone)
    && !entry.withdrawnAt && (!entry.status || entry.status === 'approved')).map(entry => {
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
  const entryAliases = visibleAliases(rawAliases, entries);
  return {
    ...empty,
    ...base,
    title: empty.title,
    entries,
    categories: communityCategoriesFromEntries(entries),
    imagedCount: entries.filter(e => e && Array.isArray(e.images) && e.images.length).length,
    ...(entryAliases && { entryAliases }),
  };
}

// 后台合并成套图的旧 ID → 套图 ID：只给这次看得到的套图（NSFW 区关着时 NSFW 套图的别名不出）。
function visibleAliases(value, entries) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const visible = new Set(entries.map(entry => communityEntryId(entry?.id)).filter(Boolean));
  const out = {};
  for (const [from, to] of Object.entries(value)) {
    if (typeof to === 'string' && visible.has(to) && !visible.has(from) && from !== to) out[from] = to;
  }
  return Object.keys(out).length ? out : null;
}

async function withLikes(env, request, data, nsfwZone = false) {
  const normalized = normalizeCommunityData(data, nsfwZone);
  const [snapshot, authored, previewUrls] = await Promise.all([
    readCommunityLikeSnapshot(env, normalized.entries, request),
    attachPublicAuthors(env, normalized.entries),
    normalized.entries.length ? communityPreviewUrls(env) : new Map(),
  ]);
  filterReturnSources(authored, normalized.entryAliases);
  return {
    ...normalized,
    // nsfwZone：前端据此显示「常规 / NSFW」分区切换和投稿选区。
    features: { ...(normalized.features || {}), likes: snapshot.available, nsfwZone },
    entries: preferCommunityPreviews(authored, previewUrls).map(entry => {
      const id = communityEntryId(entry?.id);
      return { ...entry, likeCount: snapshot.counts.get(id) || 0, liked: snapshot.liked.has(id) };
    }),
  };
}

function metaStampFor(revision, nsfwZone, topicRevision, previewEtag) {
  const rev = String(revision || '');
  return rev ? JSON.stringify([rev, Boolean(nsfwZone), String(topicRevision || ''), String(previewEtag || '')]) : '';
}

function publicCacheEtag(metaStamp, builtAt) {
  const input = `${metaStamp || 'empty'}|${builtAt}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  return `W/"cp-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}-${Number(builtAt).toString(36)}"`;
}

function normalizeEtagToken(value) {
  return String(value || '').trim().replace(/^W\//i, '');
}

function ifNoneMatchMatches(request, etag) {
  if (!request || !etag) return false;
  const header = request.headers?.get?.('if-none-match');
  if (!header) return false;
  const target = normalizeEtagToken(etag);
  return header.split(',').some(part => {
    const token = part.trim();
    return token === '*' || (token && normalizeEtagToken(token) === target);
  });
}

function rawJsonResponse(body, status = 200, etag = '') {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (etag) headers.etag = etag;
  return new Response(body, { status, headers });
}

function notModifiedResponse(etag) {
  return new Response(null, { status: 304, headers: { 'cache-control': 'no-store', etag } });
}

function applyActorLikes(payload, actor) {
  if (!actor || !Array.isArray(payload?.entries)) return payload;
  if (!actor.available) {
    return {
      ...payload,
      features: { ...(payload.features || {}), likes: false },
      entries: payload.entries.map(entry => ({ ...entry, likeCount: 0, liked: false })),
    };
  }
  if (!actor.liked.size || payload.features?.likes !== true) return payload;
  return {
    ...payload,
    entries: payload.entries.map(entry => {
      const id = communityEntryId(entry?.id);
      return actor.liked.has(id) ? { ...entry, liked: true } : entry;
    }),
  };
}

// 进度库不可读时仍提供 R2 快照。作者撤回登记独立生效，不能因进度查询失败而跳过。
async function publicationForRead(context) {
  let state;
  try { state = await readPublicSync(context.env, { cacheMissing: true }); }
  catch {
    // 故障时不复用、也不写入跨请求缓存。只提供 R2 最后一次明确写成的版本。
    return { unavailable: true, hidden: new Set() };
  }
  schedulePublicRepair(context, state, rebuildCommunity);
  return state;
}

// 即使其它机房仍有旧列表缓存，撤回登记或已发布版本变化后也不能继续返回它或答 304。
// 标记暂不可读时，按权威记录筛掉已不公开的 ID；该降级结果不进公共缓存。
async function publicVisibility(context) {
  const { env } = context;
  if (!env?.STRINGS_BUCKET) return { etag: '', published: '', pending: false, keep: () => true };
  const [sync, state] = await Promise.all([publicationForRead(context), withdrawalState(env).catch(() => null)]);
  const safe = entry => !sync?.hidden.has(entry?.id);
  if (state) {
    if (!sync?.pending) scheduleWithdrawalRepair(context, state, rebuildCommunityAfterWrite);
    return { etag: state.etag, published: sync ? String(sync.publishedVersion) : '',
      pending: state.pending || Boolean(sync?.pending || sync?.unavailable), keep: entry => safe(entry) && !state.hidden.has(entry?.id) };
  }
  const records = await listCommunityRecords(env, 'approved');
  const visible = new Set(records.filter(record => !record.withdrawnAt).map(record => record.id));
  return { pending: true, keep: entry => safe(entry) && visible.has(entry?.id) };
}

// GET /api/community — 主站共创法典的实时来源；不进入不可变法典 release。
export async function onRequestGet(context = {}) {
  const env = context.env || {};
  const request = context.request;
  const query = request && new URL(request.url).searchParams;
  const view = query?.get('view');
  const bucket = env.STRINGS_BUCKET;
  const key = 'community/community.json';
  // 从法典返图时还没打开绘集，只取投稿表单用的两个设置。常规轮询仍只查版本。
  if (bucket && view === 'meta' && query.get('topic') === '1') {
    const [nsfwZone, topic] = await Promise.all([nsfwZoneEnabled(env), readTopic(bucket).catch(() => null)]);
    return json({ available: true, nsfwZone, topic });
  }
  if (usesProductionCatalog(env)) {
    if (view === 'meta') {
      return json({ available: true, metaStamp: '', revision: '', nsfwZone: await nsfwZoneEnabled(env) });
    }
    if (view === 'my-likes') {
      const actor = await readActorLikedIds(env, request);
      return json({ available: actor.available, hasActor: actor.hasActor, ids: [...actor.liked], serverNow: Date.now() });
    }
    return readPreview(env, request, query, bucket, key, context);
  }
  if (view === 'my-likes') {
    const actor = await readActorLikedIds(env, request);
    return json({ available: actor.available, hasActor: actor.hasActor, ids: [...actor.liked], serverNow: Date.now() });
  }
  if (view === 'meta') {
    if (!bucket) return json({ available: false, metaStamp: '', revision: '', nsfwZone: false }, 503);
    const cache = defaultWorkerCache();
    const metaKey = cache ? communityMetaCacheKey(env) : '';
    const cachedMeta = cache ? await cache.match(metaKey).catch(() => null) : null;
    if (cachedMeta) return rawJsonResponse(cachedMeta.body);
    try {
      const [head, nsfwZone, topicHead, previewHead] = await Promise.all([
        bucket.head(key),
        nsfwZoneEnabled(env),
        bucket.head(COMMUNITY_TOPIC_KEY).catch(() => null),
        bucket.head(COMMUNITY_PREVIEW_MANIFEST).catch(() => null),
      ]);
      const revision = String(head?.etag || '');
      const metaStamp = metaStampFor(revision, nsfwZone, topicHead?.etag || '', previewHead?.etag || '');
      const metaBody = JSON.stringify({ available: true, metaStamp, revision, nsfwZone });
      if (cache) {
        const metaPut = cache.put(metaKey, new Response(metaBody, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `public, max-age=${COMMUNITY_META_CACHE_TTL_S}`,
          },
        })).catch(() => {});
        if (typeof context.waitUntil === 'function') context.waitUntil(metaPut);
        else await metaPut;
      }
      return rawJsonResponse(metaBody);
    } catch {
      return json({ available: false, metaStamp: '', revision: '', nsfwZone: false }, 503);
    }
  }
  if (view === 'activity') {
    if (!bucket) return json({ available: false, ...activitySummary([]) }, 503);
    try {
      const [head, sync] = await Promise.all([bucket.head(key), publicationForRead(context)]);
      return await readActivity(bucket, key, head, sync?.hidden);
    } catch {
      return json({ available: false, ...activitySummary([]) }, 503);
    }
  }
  if (view === 'returns') {
    if (!bucket) return json({ available: false, entries: [] }, 503);
    try {
      const [zone, visibility] = await Promise.all([nsfwZoneEnabled(env), publicVisibility(context)]);
      return await readReturns(env, bucket, key, query.get('codexId'), [...new Set(query.getAll('entryId').filter(Boolean))],
        zone, visibility.keep);
    } catch {
      return json({ available: false, entries: [] }, 503);
    }
  }
  const publicOnly = view === 'public';
  const nsfwZone = await nsfwZoneEnabled(env);
  const cache = bucket ? defaultWorkerCache() : null;
  const cacheKey = cache ? communityPublicCacheKey(env, nsfwZone) : '';
  const [cachedRes, actor, visibility] = await Promise.all([
    cache ? cache.match(cacheKey).catch(() => null) : null,
    publicOnly ? null : readActorLikedIds(env, request),
    publicVisibility(context).catch(() => null),
  ]);
  const cacheCurrent = cachedRes && visibility && !visibility.pending &&
    (cachedRes.headers.get('x-community-withdrawals') || '') === visibility.etag &&
    (cachedRes.headers.get('x-community-published') || '') === visibility.published;
  if (cachedRes && !cacheCurrent) void cachedRes.body?.cancel?.().catch?.(() => {});
  if (!visibility) return json({ error: '社区绘集暂时无法加载' }, 503);
  if (cacheCurrent) {
    const cachedEtag = cachedRes.headers?.get?.('etag') || '';
    if (publicOnly) {
      if (cachedEtag && ifNoneMatchMatches(request, cachedEtag)) {
        const cancel = cachedRes.body?.cancel?.().catch?.(() => {});
        if (cancel && typeof context.waitUntil === 'function') context.waitUntil(cancel);
        return notModifiedResponse(cachedEtag);
      }
      return rawJsonResponse(cachedRes.body, 200, cachedEtag);
    }
    if (!actor.hasActor || (actor.available && actor.liked.size === 0)) {
      return rawJsonResponse(cachedRes.body);
    }
    const cachedPayload = await cachedRes.json().catch(() => null);
    if (cachedPayload && Array.isArray(cachedPayload.entries)) {
      return json(applyActorLikes(cachedPayload, actor));
    }
  }
  const [obj, topic, preview] = await Promise.all([
    bucket && bucket.get(key),
    readTopic(bucket),
    communityPreviewManifest(env),
  ]);
  const data = obj && await obj.json().catch(() => null);
  if (visibility.pending && Array.isArray(data?.entries)) data.entries = data.entries.filter(visibility.keep);
  const normalized = normalizeCommunityData(data, nsfwZone);
  const [counts, authored, stats] = await Promise.all([
    readCommunityLikeCounts(env, normalized.entries),
    attachPublicAuthorsWithStatus(env, normalized.entries),
    readWorkStats(env, normalized.entries),
  ]);
  // 再按当前分区、可见作者过滤，覆盖认领、资料变更和旧聚合。
  filterReturnSources(authored.entries, normalized.entryAliases);
  const builtAt = Date.now();
  const metaStamp = visibility.pending ? '' : metaStampFor(obj?.etag || '', nsfwZone, topic?.revision || '', preview.etag);
  const publicPayload = {
    ...normalized,
    // nsfwZone：前端据此显示「常规 / NSFW」分区切换和投稿选区。
    features: { ...(normalized.features || {}), likes: counts.available, nsfwZone },
    entries: preferCommunityPreviews(authored.entries, preview.urls).map(entry => {
      const id = communityEntryId(entry?.id);
      return { ...entry, likeCount: counts.counts.get(id) || 0, liked: false, workStats: stats?.get(id) };
    }),
    topic,
    revision: String(obj?.etag || data?.generatedAt || ''),
    metaStamp,
    cachedAt: builtAt,
  };
  const publicBody = JSON.stringify(publicPayload);
  const cacheable = Boolean(cache && obj && !visibility.pending && authored.complete && stats && (!communityLikesAvailable(env) || counts.available));
  const etag = cacheable ? publicCacheEtag(metaStamp, builtAt) : '';
  // 只缓存完整公共体，作者、点赞或作品统计查询失败时不缓存降级结果。
  if (cacheable) {
    const cachePut = cache.put(cacheKey, new Response(publicBody, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': `public, max-age=${COMMUNITY_PUBLIC_CACHE_TTL_S}`,
        ...(visibility.etag && { 'x-community-withdrawals': visibility.etag }),
        ...(visibility.published && { 'x-community-published': visibility.published }),
        etag,
      },
    })).catch(() => {});
    if (typeof context.waitUntil === 'function') context.waitUntil(cachePut);
    else await cachePut;
  }
  if (publicOnly) {
    return rawJsonResponse(publicBody, 200, etag);
  }
  if (!actor.hasActor || (actor.available && actor.liked.size === 0)) {
    return rawJsonResponse(publicBody);
  }
  return json(applyActorLikes(publicPayload, actor));
}

// 预览合并只发生在响应中。正式站每次下架、预览审核后重建的变化都从各自最新快照读取。
async function readPreview(env, request, query, bucket, key, context) {
  const view = query?.get('view');
  const localSnapshot = async () => {
    if (!bucket) throw new Error('missing preview bucket');
    const obj = await bucket.get(key);
    if (!obj) return { entries: [], revision: '' };
    const data = await obj.json();
    if (!Array.isArray(data?.entries)) throw new Error('invalid preview collection');
    data.entries = data.entries.filter((await publicVisibility(context)).keep);
    return { entries: data.entries, entryAliases: data.entryAliases, revision: obj.etag || data.revision || data.generatedAt || '' };
  };
  const catalog = view === 'activity' || view === 'returns' ? readProductionCatalog() : readFeaturedProductionCatalog(env);
  const [test, production, zone] = await Promise.allSettled([localSnapshot(), catalog, nsfwZoneEnabled(env)]);
  const nsfwZone = zone.value === true;
  const entries = mergePreviewEntries(test.value?.entries || [], production.value?.entries || []);
  const bothFailed = test.status === 'rejected' && production.status === 'rejected';
  const available = !bothFailed;
  if (view === 'activity') return json({ available, ...activitySummary(compactActivity(entries)) }, bothFailed ? 503 : 200);
  if (view === 'returns') {
    const returned = await attachPublicAuthors(
      test.status === 'fulfilled' ? env : {},
      returnEntries(entries, query.get('codexId'), query.getAll('entryId')).filter(entry => publicCommunityEntry(entry, nsfwZone)),
    );
    return json({ available, entries: returned }, bothFailed ? 503 : 200);
  }
  if (bothFailed) return json({ error: '社区绘集暂时无法加载' }, 503);
  // 同号时预览稿优先。各自只沿用指向本目录套图的别名，分区隐藏和重号再由 withLikes 统一过滤。
  const entryAliases = {
    ...visibleAliases(production.value?.entryAliases, entries.filter(entry => entry.catalogSource === 'production-public')),
    ...visibleAliases(test.value?.entryAliases, entries.filter(entry => !entry.catalogSource)),
  };
  const dataNotice = (production.status === 'rejected' ? '正式站公开作品暂时无法加载，当前仅显示预览作品。'
    : bucket && test.status === 'rejected' ? '预览作品暂时无法加载，当前仅显示正式站公开作品。' : '') + (production.value?.dataNotice || '');
  return json({
    ...await withLikes(test.status === 'fulfilled' ? env : {}, request, { entries, entryAliases }, nsfwZone),
    topic: await readTopic(bucket).catch(() => null),
    revision: JSON.stringify([test.value?.revision ?? null, production.value?.revision ?? null]),
    ...(dataNotice && { dataNotice }),
  });
}

async function readActivity(bucket, key, head, hidden) {
  const length = Number(head?.customMetadata?.activityBytes || 0);
  if (length && head.etag && !hidden?.size) {
    const compact = await readPart(bucket, key, head.etag, ACTIVITY_PREFIX.length, length);
    if (Array.isArray(compact)) return json({ available: true, ...activitySummary(compact) });
  }
  const snapshot = head && await (await bucket.get(key))?.json();
  if (head && !Array.isArray(snapshot?.entries)) throw new Error('invalid collection');
  const entries = snapshot?.entries || [];
  return json({ available: true, ...activitySummary(compactActivity(hidden?.size ? entries.filter(item => !hidden.has(item.id)) : entries)) });
}

async function readPart(bucket, key, etag, offset, length) {
  const part = await bucket.get(key, { range: { offset, length }, onlyIf: { etagMatches: etag } });
  return part?.body ? part.json() : null;
}

async function publicReturnEntries(env, entries, nsfwZone = false) {
  const visible = entries.filter(entry => publicCommunityEntry(entry, nsfwZone));
  if (!visible.length) return visible;
  const [authored, previewUrls] = await Promise.all([attachPublicAuthors(env, visible), communityPreviewUrls(env)]);
  return preferCommunityPreviews(authored, previewUrls);
}

async function readReturns(env, bucket, key, codexId, entryIds, nsfwZone, keep) {
  if (!codexId || !entryIds.length) return json({ available: true, entries: [] });
  const head = await bucket.head(key);
  if (!head) return json({ available: true, entries: [] });
  const activityBytes = Number(head.customMetadata?.activityBytes);
  const indexBytes = Number(head.customMetadata?.returnIndexBytes);
  if (activityBytes > 0 && indexBytes > 0) {
    const indexStart = ACTIVITY_PREFIX.length + activityBytes + INDEX_PREFIX.length;
    const index = await readPart(bucket, key, head.etag, indexStart, indexBytes);
    if (index) {
      const positions = entryIds.map(id => index[JSON.stringify([codexId, id])]).filter(Boolean);
      // 仅对有返图的来源读取内容。命中很多组或读取途中快照换版时，统一从完整快照筛一次。
      if (!positions.length) return json({ available: true, entries: [] });
      // 第一版行内没有保留历史文件名或创建时间；用同一对象内的完整 entries 恢复。
      if (positions.length <= 8 && head.customMetadata?.returnIndexVersion === RETURN_INDEX_VERSION) {
        const rowsStart = indexStart + indexBytes + ROWS_PREFIX.length;
        const groups = await Promise.all(positions.map(([offset, length]) =>
          readPart(bucket, key, head.etag, rowsStart + offset, length)));
        if (groups.every(Array.isArray)) {
          return json({ available: true, entries: await publicReturnEntries(env, groups.flat().filter(keep), nsfwZone) });
        }
      }
    }
  }
  const snapshot = await (await bucket.get(key))?.json();
  if (!Array.isArray(snapshot?.entries)) throw new Error('invalid collection');
  return json({ available: true, entries: await publicReturnEntries(env, returnEntries(snapshot.entries, codexId, entryIds).filter(keep), nsfwZone) });
}
