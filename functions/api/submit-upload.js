'use strict';

import { json, err, requireStorage, LIMITS } from '../_lib.js';
import { DAILY_SUBMISSIONS } from '../../site/assets/community/submission-limits.js';
import { ACCOUNT_COOKIE, accountDeleting, accountDeletionMode, cookieValue, crossOrigin, fail, isSameOriginWrite,
  readJsonBody, serverError } from '../_account.js';
import { submissionSession } from '../_account-submissions.js';
import { digestHex, priorSubmission, submissionIdentity, validRequestKey } from '../_community-owner.js';
import { sniffImageKind } from '../_params_core.js';
import { ImageStreamError, ParamsScanner, scanThrough } from '../_params_stream.js';
import { countPending, requireWritable } from '../_store.js';
import { dailyLimitMessage, peekDailySubmissions, submissionActor } from '../_submission_guards.js';
import { UPLOAD_TYPES, manifestParts, openManifests, paramsKey, parseUploadList, partKey, readManifest, sweepManifests,
  uploadedParts, writeManifest } from '../_submission_uploads.js';

// 投稿的图逐张上传：POST 登记这篇有哪些图，PUT 一次传一个文件（请求体原样流进 R2，不进内存），
// 全部传完再由 /api/submit 提交文字。投稿标识（Idempotency-Key）是作者密钥的来源，只放请求头。

const MANIFEST_BODY_BYTES = 64 * 1024;
const FULL_MESSAGE = '抱歉，待审投稿已满，请等待一段时间后再看';

async function uploadIdentity(request) {
  const key = request.headers.get('Idempotency-Key') || '';
  return validRequestKey(key) ? submissionIdentity(key, request.headers.get('X-Upload-Mode') === 'edit') : null;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const noStorage = requireStorage(env);
  if (noStorage) return noStorage;
  const identity = await uploadIdentity(request);
  if (!identity) return err('投稿请求标识无效');
  if (cookieValue(request, ACCOUNT_COOKIE) && !isSameOriginWrite(request)) return crossOrigin();
  let session;
  try {
    session = await submissionSession(env, request);
    if (session && await accountDeletionMode(env, session.userId)) return accountDeleting();
  } catch (error) { return serverError('submission upload session check failed', error); }
  const { data: body, response } = await readJsonBody(request, MANIFEST_BODY_BYTES);
  if (response) return response;
  if (typeof body.expectedUserId === 'string' && body.expectedUserId !== (session?.userId || '')) {
    return fail(409, 'ACCOUNT_CHANGED', '登录账号已变更，确认投稿账号后重试');
  }
  // 上次其实已经投成了（响应丢了）：不用再传，直接去取结果。
  let mode;
  try {
    mode = await requireWritable(env);
    if (await priorSubmission(env, identity)) return json({ ok: true, submitted: true, missing: [] });
  } catch (error) { return err(error.message || '投稿服务暂时不可用，稍后重试', error.status || 503); }
  const { images, error, status } = parseUploadList(body.images);
  if (error) return err(error, status);

  const userId = session?.userId || '';
  const today = await peekDailySubmissions(env, request, userId);
  if (today && today.remaining < 1) return err(dailyLimitMessage(userId, today.limit), 429);
  try {
    if (await countPending(env, 'community', LIMITS.pendingMax) >= LIMITS.pendingMax) return err(FULL_MESSAGE, 429);
  } catch (problem) { return err(problem.message || '投稿服务暂时不可用，稍后重试', problem.status || 503); }

  const actor = await submissionActor(env, request, userId);
  const [previous, { open, expired }] = await Promise.all([readManifest(env, identity.id), openManifests(env, actor)]);
  // 没投成的图也占存储：同一来源最多留着一天的篇数再加两篇。
  if (!previous && open >= (userId ? DAILY_SUBMISSIONS.account : DAILY_SUBMISSIONS.guest) + 2) {
    return err('有太多投稿还没传完，先完成之前的投稿，或 24 小时后再投', 429);
  }
  try { await requireWritable(env, mode); }
  catch (error) { return err(error.message, error.status || 503); }
  if (!await writeManifest(env, { id: identity.id, actor, images, previous })) return err('这篇投稿换图次数太多，重新打开投稿表单后再投', 429);
  const stale = expired.filter(id => id !== identity.id);
  if (stale.length) {
    const sweep = sweepManifests(env, stale);
    if (typeof context.waitUntil === 'function') context.waitUntil(sweep); else await sweep;
  }
  const done = previous ? await uploadedParts(env, identity.id, images) : new Set();
  const missing = images.flatMap((image, index) => manifestParts([image])
    .filter(part => !done.has(partKey(identity.id, part))).map(part => `${index}.${part.kind}`));
  return json({ ok: true, missing, ...(today && { today }) });
}

export async function onRequestPut({ request, env }) {
  const noStorage = requireStorage(env);
  if (noStorage) return noStorage;
  if (cookieValue(request, ACCOUNT_COOKIE) && !isSameOriginWrite(request)) return crossOrigin();
  const identity = await uploadIdentity(request);
  const match = /^(\d{1,2})\.(preview|original)$/.exec(request.headers.get('X-Upload-Part') || '');
  if (!identity || !match) return err('投稿请求标识无效');
  const manifest = await readManifest(env, identity.id);
  const part = manifest?.images[Number(match[1])]?.[match[2]];
  if (!part) return fail(409, 'UPLOAD_EXPIRED', '这次上传已失效，请重新上传');
  if (Number(request.headers.get('content-length')) !== part.size || !request.body) return err('图片没传完整，重试一次');

  const bucket = env.STRINGS_BUCKET;
  const options = {
    sha256: part.sha256,
    httpMetadata: { contentType: UPLOAD_TYPES[part.ext], cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { bytes: String(part.size) },
  };
  const name = `第 ${Number(match[1]) + 1} 张图`;
  let scanner;
  try {
    if (part.kind === 'preview') {
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength !== part.size || await digestHex(bytes) !== part.sha256) return err(`${name}没传完整，重试一次`);
      if (sniffImageKind(bytes) !== part.ext) return err(`${name}不是有效的 JPEG/PNG/WebP 图片，重新选择这张图`);
      await requireWritable(env);
      await bucket.put(partKey(identity.id, part), bytes, options);
      return json({ ok: true });
    }
    await requireWritable(env);
    scanner = new ParamsScanner();
    await bucket.put(partKey(identity.id, part), scanThrough(request.body, part.size, scanner), options);
    const found = await scanner.result();
    if (found.kind !== part.ext) throw new ImageStreamError('type mismatch');
    await requireWritable(env);
    await bucket.put(paramsKey(identity.id, part), JSON.stringify(found), { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
    return json({ ok: true });
  } catch (error) {
    if (error.canonicalNotAttempted) return err(error.message, error.status || 503);
    if (/not an image|type mismatch/.test((scanner?.error || error).message)) {
      return err(`${name}不是有效的 JPEG/PNG/WebP 图片，重新选择这张图`);
    }
    console.warn(JSON.stringify({ event: 'community_upload_part_failed', id: identity.id, part: match[0], message: String(error?.message || error).slice(0, 200) }));
    return err(`${name}没传成功，重试一次`, 503);
  }
}
