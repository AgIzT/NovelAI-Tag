'use strict';

import { accountsReady, readSession } from '../_account.js';
import { submissionOwner } from '../_account-submissions.js';
import { nsfwZoneEnabled, publicCommunityEntry, safeForActivity, zoneNsfwEntry } from '../_community-hub.js';
import {
  COMMUNITY_ASSET_KEY_RE, normalizeCommunityRecord, protectedCommunityContentType, PROTECTED_COMMUNITY_MEDIA_PREFIX,
} from '../_lib.js';
import { readRecord, recordUnchanged } from '../_store.js';
import { communityPreviewJpegKey } from '../_community-preview-media.js';

const protectedHeaders = {
  'cache-control': 'private, no-store',
  'cdn-cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

async function protectedCommunityImage(env, request, key) {
  const unavailable = (message = 'not found', status = 404) => new Response(message, { status, headers: protectedHeaders });
  const id = COMMUNITY_ASSET_KEY_RE.exec(key)?.[1];
  const contentType = protectedCommunityContentType(key);
  if (!id || !contentType) return unavailable();
  const bucket = env.STRINGS_BUCKET;
  let object;
  try {
    const current = await readRecord(env, 'community', id, { publicRead: true });
    // 已并进套图的稿（已删除、带 mergedInto）和待审稿一样，只给作者本人看封面。
    const merged = current?.status === 'deleted' && Boolean(current.record?.mergedInto?.id);
    if (!current || current.deleted || !(merged || ['approved', 'pending'].includes(current.status))) return unavailable();
    const record = normalizeCommunityRecord(current.record, current.status);
    if (record.withdrawnAt) return unavailable();
    const previewSource = communityPreviewJpegKey(key);
    const thumbnail = record.images.some(image => image.key === (previewSource || key));
    // NSFW 区开着时 NSFW 稿的图也能取到；R18G 和认不出的分级始终不给。只在需要时才读开关。
    const viewable = safeForActivity(record) || (zoneNsfwEntry(record) && await nsfwZoneEnabled(env));
    if (current.status === 'approved') {
      if (!publicCommunityEntry(record, viewable) || (!thumbnail && !record.images.some(image => image.origKey === key))) return unavailable();
    } else {
      if (previewSource || !thumbnail || !request || !viewable || !accountsReady(env)) return unavailable();
      const session = await readSession(env, request);
      if (!session || await submissionOwner(env, id) !== session.userId) return unavailable();
    }
    object = await bucket.get(key);
    if (!object) return unavailable();
    // 取图期间发生下架、撤回或替换时，旧版本失去授权。
    if (!await recordUnchanged(env, 'community', current)) return unavailable();
    const response = new Response(object.body, { headers: { ...protectedHeaders, 'content-type': contentType } });
    object = null; // 已移交给响应
    return response;
  } catch {
    return unavailable('temporarily unavailable', 503);
  } finally {
    // 授权复核拒绝或存储故障都不留下敞开的对象流。
    if (object?.body?.cancel) await object.body.cancel().catch(() => {});
  }
}

// 旧图片入口保留；受保护图片只在此路由按权威记录状态提供。
export async function onRequestGet({ env, params, request }) {
  if (!env.STRINGS_BUCKET) return new Response('no bucket', { status: 503, headers: protectedHeaders });
  const parts = Array.isArray(params.key) ? params.key : [params.key || ''];
  let key;
  try {
    key = parts.map(decodeURIComponent).join('/');
  } catch {
    return new Response('bad key', { status: 400 });
  }
  if (key.startsWith(PROTECTED_COMMUNITY_MEDIA_PREFIX)) return protectedCommunityImage(env, request, key);
  if (!key.startsWith('community/img/')) return new Response('forbidden', { status: 403 });
  const obj = await env.STRINGS_BUCKET.get(key);
  if (!obj) return new Response('not found', { status: 404 });
  return new Response(obj.body, {
    headers: {
      'content-type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream',
      'cache-control': 'public, max-age=86400',
    },
  });
}
