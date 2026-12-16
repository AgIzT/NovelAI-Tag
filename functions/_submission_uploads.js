'use strict';

import { SUBMISSION_LIMITS } from '../site/assets/community/submission-limits.js';
import { readRecord } from './_store.js';

// 逐张上传的清单：一篇稿每张图的预览图和原图各多大、摘要是什么。
// 开始投稿时写下，传图时照着核对，稿件入库后删掉。稿件没投成时，图留到清单过期再清，期间可以接着传。
const PREFIX = 'community/submission-uploads/';
const PARAMS_PREFIX = 'community/submission-upload-params/';
const TTL_MS = 24 * 60 * 60 * 1000;
// 同一篇反复换图时累计最多登记这么多个文件（每张图两个）。
const MAX_PARTS = SUBMISSION_LIMITS.imageCount * 8;
const SWEEP_LIMIT = 5;

export const UPLOAD_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export const manifestKey = id => `${PREFIX}${id}.json`;
export const paramsKey = (id, part) => `${PARAMS_PREFIX}${id}/${part.sha256}.json`;

// 文件名取自内容摘要：换封面、调顺序后重投，已经传好的图不用再传。
export function partKey(id, part) {
  return `community/img/${id}/${part.sha256.slice(0, 32)}${part.kind === 'original' ? '.orig' : ''}.${part.ext}`;
}

function parsePart(value, kind, maxBytes) {
  const size = Number(value?.size);
  const sha256 = String(value?.sha256 || '');
  const ext = String(value?.ext || '');
  if (!Number.isSafeInteger(size) || size < 1 || !/^[a-f0-9]{64}$/.test(sha256) || !Object.hasOwn(UPLOAD_TYPES, ext)) return null;
  return { part: { kind, size, sha256, ext }, tooLarge: size > maxBytes };
}

// 返回 { images } 或 { error, status }。
export function parseUploadList(value) {
  if (!Array.isArray(value) || !value.length) return { error: '至少需要 1 张例图', status: 400 };
  if (value.length > SUBMISSION_LIMITS.imageCount) return { error: `例图最多 ${SUBMISSION_LIMITS.imageCount} 张`, status: 400 };
  const images = [];
  for (const [index, item] of value.entries()) {
    const preview = parsePart(item?.preview, 'preview', SUBMISSION_LIMITS.previewBytes);
    const original = parsePart(item?.original, 'original', SUBMISSION_LIMITS.origBytes);
    if (!preview || !original) return { error: `第 ${index + 1} 张图信息无效，重新选择这张图`, status: 400 };
    if (preview.tooLarge || original.tooLarge) {
      const limit = original.tooLarge ? SUBMISSION_LIMITS.origBytes : SUBMISSION_LIMITS.previewBytes;
      return { error: `第 ${index + 1} 张图超过 ${limit / 1024 / 1024} MB，换一张或压缩后再选`, status: 413 };
    }
    images.push({ preview: preview.part, original: original.part });
  }
  return { images };
}

export const manifestParts = images => images.flatMap(image => [image.preview, image.original]);

export async function readManifest(env, id) {
  const object = await env.STRINGS_BUCKET.get(manifestKey(id));
  if (!object) return null;
  const manifest = await object.json();
  return manifest?.version === 1 && manifest.id === id && Array.isArray(manifest.images) ? manifest : null;
}

// 列出还没投成的清单：一次列举同时用来数这个来源开了几份、找出过期的。
export async function openManifests(env, actor, now = Date.now()) {
  const listed = await env.STRINGS_BUCKET.list({ prefix: PREFIX, limit: 1000, include: ['customMetadata'] });
  let open = 0;
  const expired = [];
  for (const object of listed.objects) {
    const id = object.key.slice(PREFIX.length, -5);
    const createdAt = Number(object.customMetadata?.createdAt) || 0;
    if (now - createdAt > TTL_MS) expired.push(id);
    else if (object.customMetadata?.actor === actor) open += 1;
  }
  return { open, expired };
}

export async function writeManifest(env, { id, actor, images, previous, now = Date.now() }) {
  // 换过图的稿：以前登记的文件名也留着，清理时一起处理。
  const parts = new Map([...(previous?.parts || []), ...manifestParts(images)].map(part => [partKey(id, part), part]));
  if (parts.size > MAX_PARTS) return false;
  // 隔天又接着传的，从现在起重新算 24 小时。
  const createdAt = previous && now - previous.createdAt <= TTL_MS ? previous.createdAt : now;
  await env.STRINGS_BUCKET.put(manifestKey(id), JSON.stringify({ version: 1, id, createdAt, images, parts: [...parts.values()] }), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
    customMetadata: { actor, createdAt: String(createdAt) },
  });
  return true;
}

// 已经传好的文件：存储里有、大小对得上；原图还要有参数识别结果。
export async function uploadedParts(env, id, images) {
  const bucket = env.STRINGS_BUCKET;
  const parts = [...new Map(manifestParts(images).map(part => [partKey(id, part), part])).values()];
  const done = new Set();
  for (let i = 0; i < parts.length; i += 10) {
    await Promise.all(parts.slice(i, i + 10).map(async part => {
      const key = partKey(id, part);
      const [head, params] = await Promise.all([bucket.head(key), part.kind === 'original' ? bucket.head(paramsKey(id, part)) : true]);
      if (head && params && Number(head.customMetadata?.bytes) === part.size) done.add(key);
    }));
  }
  return done;
}

async function removeKeys(bucket, keys) {
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}

// 提交时按清单取回每张图：{ ext, key, origKey, origExt, origBytes, width, height, parsed, contentHash }。
// 有没传好的返回 null。
export async function collectUploads(env, manifest) {
  const { id, images } = manifest;
  const done = await uploadedParts(env, id, images);
  const out = [];
  for (let i = 0; i < images.length; i += 10) {
    out.push(...await Promise.all(images.slice(i, i + 10).map(async ({ preview, original }) => {
      const key = partKey(id, preview), origKey = partKey(id, original);
      if (!done.has(key) || !done.has(origKey)) return null;
      const found = await (await env.STRINGS_BUCKET.get(paramsKey(id, original)))?.json();
      return found && { ext: preview.ext, key, origKey, origExt: original.ext, origBytes: original.size,
        width: found.width, height: found.height, parsed: found.params, contentHash: original.sha256 };
    })));
  }
  return out.every(Boolean) ? out : null;
}

// 稿件入库后：删清单和识别结果，连同登记过但这篇没用上的图。
export async function finishManifest(env, manifest, record) {
  const used = new Set(record.images.flatMap(image => [image.key, image.origKey]));
  await dropManifest(env, manifest, key => !used.has(key));
}

async function dropManifest(env, manifest, unused) {
  const bucket = env.STRINGS_BUCKET;
  const { id, parts = [] } = manifest;
  await removeKeys(bucket, [
    ...parts.map(part => partKey(id, part)).filter(unused),
    ...parts.filter(part => part.kind === 'original').map(part => paramsKey(id, part)),
  ]);
  await bucket.delete(manifestKey(id)); // 最后删：前面没删完时下次还找得到
}

// 清掉过期清单和没投成的图。稿件已经入库（含已撤回、已永久删除的记录）时只删清单，图归稿件管。
export async function sweepManifests(env, ids) {
  for (const id of ids.slice(0, SWEEP_LIMIT)) {
    try {
      const manifest = await readManifest(env, id);
      if (!manifest) { await env.STRINGS_BUCKET.delete(manifestKey(id)); continue; }
      const found = await readRecord(env, 'community', id);
      await dropManifest(env, manifest, () => !found);
    } catch (error) {
      console.warn(JSON.stringify({ event: 'community_upload_sweep_failed', id, message: String(error?.message || error).slice(0, 200) }));
    }
  }
}
