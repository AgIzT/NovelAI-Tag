'use strict';

import {
  json, err, LIMITS, MAX_RECORD_BYTES, requireStorage,
  cleanLine, cleanText, normTags, normCategory, defaultSubmissionTitle,
  normImageParams, COMMUNITY_STATUSES, imagePromptFields, communityHttpUrl, communityRef, characterSlots,
} from '../_lib.js';
import { NSFW_SUBMISSIONS_CLOSED, NSFW_ZONE_LOGIN_REQUIRED } from '../../site/assets/community/constants.js';
import { nsfwZoneEnabled } from '../_community-hub.js';
import { parseReturnSources, setReturnSources, validateReturnSources } from '../_community-return-sources.js';
import { digestHex, priorSubmission, submissionIdentity, validRequestKey } from '../_community-owner.js';
import { linkSubmissions, submissionOwner, submissionSession } from '../_account-submissions.js';
import { ACCOUNT_COOKIE, accountDeleting, accountDeletionMode, accountsReady, cookieValue, crossOrigin, fail, isSameOriginWrite,
  serverError, sessionHeaders } from '../_account.js';
import { notifyCommunitySubmission } from '../_community-notify.js';
import { canonicalKey } from '../_record-store.js';
import { countPending, readRecord, requireWritable, writeRecord } from '../_store.js';
import { sniffImageKind, readPngSize, extractTextParams } from '../_params_core.js';
import { isKnownModel } from '../../site/assets/community/constants.js';
import { dailyLimitMessage, releasePendingSlot, reservePendingSlot, returnDailySubmission, takeDailySubmission } from '../_submission_guards.js';
import { collectUploads, finishManifest, manifestParts, partKey, readManifest } from '../_submission_uploads.js';

// POST /api/submit — 游客或已登录用户投稿（multipart 表单）
// 图片先由 /api/submit-upload 逐张传好，这里带 uploaded=1，只收文字和 imagesMeta，按上传清单取图入库。
// 旧页面（浏览器缓存里还没换新的）仍把图放在同一个请求里，按 LIMITS 的旧上限收：
//   images=压缩图(瀑布流用) / originals=原图(放大与参数保全用,文件名=对应序号)
// imagesMeta=JSON [{width,height,params}]（客户端读出的尺寸与隐写参数声明）
// 参数标注可信度：text/exif 由本函数服务端亲自解析原图=verified:true；
// stealth 需全图像素解码(CPU 配额跑不动)，记录客户端声明=verified:false，审核后台复检。

const TOO_LONG = '这组图的提示词加起来太长，存不进一篇，删短几张的提示词或分成两篇';
const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function parseImagesMeta(raw, count) {
  let meta;
  try { meta = JSON.parse(String(raw || '[]')); } catch { meta = []; }
  if (!Array.isArray(meta)) meta = [];
  return Array.from({ length: count }, (_, i) => (meta[i] && typeof meta[i] === 'object' ? meta[i] : {}));
}

function clampDim(v) {
  const n = Math.floor(Number(v || 0));
  return Number.isFinite(n) && n > 0 && n <= 20000 ? n : 0;
}

// 只补偿本请求已确认首建的媒体，不扫描 ID 前缀，也不把读空当作写入失败证明。
async function compensateMedia(bucket, keys) {
  if (!keys.length) return [];
  try { await bucket.delete(keys); return []; } catch { /* 批量删除可能部分完成，逐 key 重试一次 */ }
  const failed = [];
  for (let i = 0; i < keys.length; i += 4) {
    const results = await Promise.all(keys.slice(i, i + 4).map(async key => {
      try { await bucket.delete(key); return null; } catch { return key; }
    }));
    failed.push(...results.filter(Boolean));
  }
  return failed;
}

// mediaKeys：已经传好的图，投不成也不收回，作者重试还要用，没人用时由上传清单到期清掉。
async function storeSubmission(env, { id, record, uploads, slot, mediaKeys = uploads.map(upload => upload.key) }) {
  const bucket = env.STRINGS_BUCKET;
  const pendingKey = canonicalKey('community', id);
  const recoveryKey = `community/submission-recovery/${id}.json`;
  const confirmedMediaKeys = [];
  let intent, intentObject, attemptId;
  let phase = 'identity';
  let uncertainKey = null;
  let pendingUnknown = false;

  async function create(key, value, httpMetadata) {
    uncertainKey = key;
    const result = await bucket.put(key, value, {
      httpMetadata, customMetadata: { submissionAttempt: attemptId },
      onlyIf: new Headers({ 'if-none-match': '*' }),
    });
    uncertainKey = null; // null 返回也是确定的首建冲突，不能据此认领已有对象。
    return result;
  }
  async function removeIntent() {
    try { await bucket.delete(recoveryKey); }
    catch {
      console.warn(JSON.stringify({ event: 'community_submission_recovery_cleanup_failed', id, recoveryKey, phase }));
    }
  }

  try {
    // 只读五个旧目录 key 和权威记录；损坏 JSON 也算已占用，不能复用其 ID。
    const existing = await Promise.all([
      ...COMMUNITY_STATUSES.map(status => bucket.head(`community/${status}/${id}.json`)), readRecord(env, 'community', id)]);
    if (existing.some(Boolean)) throw new Error('Submission ID already exists');
    attemptId = crypto.randomUUID();
    intent = { version: 1, id, attemptId, pendingKey, mediaKeys, createdAt: record.createdAt };
    phase = 'intent';
    intentObject = await create(recoveryKey, JSON.stringify(intent), { contentType: 'application/json; charset=utf-8' });
    if (!intentObject) throw new Error('Submission recovery key already exists');
    phase = 'media';
    for (const upload of uploads) {
      const saved = await create(upload.key, upload.body, upload.httpMetadata);
      if (!saved) throw new Error('Submission media key already exists');
      confirmedMediaKeys.push(upload.key);
    }
    phase = 'pending';
    pendingUnknown = true;
    try {
      await writeRecord(env, 'community', id, null, { status: 'pending', record });
    } catch (error) {
      if (error.status === 409 || error.canonicalNotAttempted) pendingUnknown = false;
      throw error;
    }
  } catch (error) {
    // pending 写入一旦结果不明，可能已经提交或稍后提交；保留媒体及占位，避免生成缺图记录。
    const cleanupFailedKeys = pendingUnknown ? [] : await compensateMedia(bucket, confirmedMediaKeys);
    const needsRecovery = pendingUnknown || uncertainKey || cleanupFailedKeys.length;
    if (intentObject && needsRecovery) {
      try {
        const saved = await bucket.put(recoveryKey, JSON.stringify({
          ...intent, phase, confirmedMediaKeys, uncertainKey, cleanupFailedKeys,
          pendingOutcome: pendingUnknown ? 'unknown' : 'not_committed', failedAt: Date.now(),
        }), {
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
          onlyIf: { etagMatches: intentObject.etag },
        });
        if (!saved) throw new Error('Recovery snapshot conflict');
      } catch {
        // 初始清单已在媒体之前持久化；更新失败也不能抹掉原始错误或声称补偿完成。
        console.warn(JSON.stringify({ event: 'community_submission_recovery_update_failed', id, recoveryKey }));
      }
    } else if (intentObject) {
      await removeIntent();
    }
    if (needsRecovery) {
      console.error(JSON.stringify({
        event: 'community_submission_recovery_needed', id, recoveryKey, phase,
        uncertainKey, cleanupFailedKeys, pendingOutcome: pendingUnknown ? 'unknown' : 'not_committed',
      }));
    }
    if (!pendingUnknown) await releasePendingSlot(env, { queue: 'community', id: slot?.id });
    error.notStored = !pendingUnknown;
    throw error;
  }
  // pending 已确认提交。清单删除失败仅留待核对，不能触发媒体回滚或返回投稿失败。
  phase = 'committed';
  await removeIntent();
}

function parseValue(raw) {
  try { return JSON.parse(String(raw || 'null')); } catch { return null; }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const noStorage = requireStorage(env);
  if (noStorage) return noStorage;
  const headerKey = request.headers.get('Idempotency-Key') || '';
  if (headerKey && !validRequestKey(headerKey)) return err('投稿请求标识无效');
  let identity = headerKey ? await submissionIdentity(headerKey) : null;
  if (cookieValue(request, ACCOUNT_COOKIE) && !isSameOriginWrite(request)) return crossOrigin();
  let session;
  try {
    session = await submissionSession(env, request);
    if (session && await accountDeletionMode(env, session.userId)) return accountDeleting();
  } catch (error) { return serverError('submission session check failed', error); }
  // today：今天投到第几篇，只在这次真的新投成时带上。
  async function success(newSubmission = false, today = null) {
    let accountLinked = false;
    if (session) {
      try {
        // 重放只确认既有归属。访客提交后切换账号，需要用户明确点「加入账号」。
        const owner = newSubmission
          ? (await linkSubmissions(env, [identity.id], session.userId, 'submit')).get(identity.id)
          : await submissionOwner(env, identity.id);
        accountLinked = owner === session.userId;
      } catch {
        // 权威稿件已写成功。始终交回管理凭据，允许稍后手动认领。
        console.warn('account submission link unavailable');
      }
    }
    return json({ ok: true, id: identity.id, ownerToken: identity.token, accountLinked,
      ...(today && { today: { count: today.count, limit: today.limit, remaining: today.remaining } }) }, 201, sessionHeaders(session));
  }
  if (identity && await priorSubmission(env, identity)) return success();
  const contentLength = Number(request.headers.get('content-length') || 0);
  const multipartAllowance = 8 * 1024 * 1024;
  if (contentLength > LIMITS.totalBytes + multipartAllowance) {
    return err(`图片总体积超过 ${Math.round(LIMITS.totalBytes / 1024 / 1024)} MB，减少图片后重新提交`, 413);
  }
  // 待审区容量保险丝，防恶意灌水撑爆存储。放在读表单、解析原图之前：队列已满时不再花力气处理上传内容
  let pendCount;
  try {
    await requireWritable(env);
    pendCount = await countPending(env, 'community', LIMITS.pendingMax);
  }
  catch (error) { return err(error.message || '投稿服务暂时不可用，稍后重试', error.status || 503); }
  if (pendCount >= LIMITS.pendingMax) return err('抱歉，待审投稿已满，请等待一段时间后再看', 429);

  let form;
  try { form = await request.formData(); } catch { return err('投稿请求格式无效，重新打开投稿表单后提交'); }
  if (form.has('expectedUserId') && form.get('expectedUserId') !== (session?.userId || '')) {
    return fail(409, 'ACCOUNT_CHANGED', '登录账号已变更，确认投稿账号后重试');
  }

  if (form.get('consent') !== '1') return err('请确认作品为本人生成或已获授权同意公开展示');
  const requestKey = String(form.get('requestKey') || headerKey);
  if ((requestKey && !validRequestKey(requestKey)) || (headerKey && headerKey !== requestKey)) return err('投稿请求标识无效');
  if (!identity) {
    identity = await submissionIdentity(requestKey);
    if (requestKey && await priorSubmission(env, identity)) return success();
  }
  // 启用账号系统后采用方案 A：登录投稿实时绑定账号资料（可显式勾选匿名），游客仅允许匿名投稿。
  const accountsActive = accountsReady(env);
  const anonymous = ['1', 'true', 'on'].includes(String(form.get('anonymous') || '').toLowerCase());
  const recordAnonymous = anonymous || (accountsActive && !session);
  const accountByline = Boolean(session && !recordAnonymous);
  const rawAuthorUrl = accountsActive || recordAnonymous ? '' : form.get('authorUrl');
  const authorUrl = communityHttpUrl(rawAuthorUrl);
  if (rawAuthorUrl && !authorUrl) return err('主页链接需要使用 http 或 https');
  const refEntry = communityRef(parseValue(form.get('refEntry')));
  if (form.get('refEntry') && !refEntry) return err('关联词条格式无效');
  const returnSourceIds = form.has('returnSourceIds') ? parseReturnSources(parseValue(form.get('returnSourceIds'))) : [];
  if (!returnSourceIds) return err('返图来源格式无效或数量过多');

  // 文本字段
  if (String(form.get('prompt') || '').trim().length > LIMITS.prompt || String(form.get('negative') || '').trim().length > LIMITS.negative)
    return err('正向和负面各最多 ' + LIMITS.prompt + ' 字，请缩短后重试');
  const topCharacters = parseValue(form.get('characterPrompts'));
  const invalidRoles = roles => roles != null && (!Array.isArray(roles) || roles.length > 12 || roles.some(item =>
    !item || typeof item !== 'object' || String(item.prompt || '').length > LIMITS.prompt || String(item.negative || '').length > LIMITS.negative));
  if (invalidRoles(topCharacters)) return err('角色词过长或格式无效（最多 12 组，每项 ' + LIMITS.prompt + ' 字）');
  const prompt = cleanText(form.get('prompt'), LIMITS.prompt);
  const category = normCategory(form.get('category'));
  const title = defaultSubmissionTitle({ title: form.get('title'), category, prompt });
  const negative = cleanText(form.get('negative'), LIMITS.negative);
  const comment = cleanText(form.get('comment'), LIMITS.comment);
  const submitter = accountsActive || recordAnonymous ? '' : cleanLine(form.get('submitter'), LIMITS.submitter);
  const tags = normTags(form.get('tags'));
  const nsfw = ['1', 'true', 'on'].includes(String(form.get('nsfw') || '').toLowerCase());
  // NSFW 区开着时才收 NSFW 投稿，而且只收登录账号的（2026-12-06 维护者定）。
  if (nsfw && !await nsfwZoneEnabled(env)) return err(NSFW_SUBMISSIONS_CLOSED);
  if (nsfw && !session) return fail(403, 'NSFW_LOGIN_REQUIRED', NSFW_ZONE_LOGIN_REQUIRED);

  if (!prompt) return err('正向提示词不能为空');

  const uploaded = form.get('uploaded') === '1';
  const manifest = uploaded ? await readManifest(env, identity.id) : null;
  const ready = manifest && await collectUploads(env, manifest);
  if (uploaded && !ready) return fail(409, 'UPLOAD_INCOMPLETE', '图片还没传完，点「提交投稿」继续上传');

  // 压缩图（必需，瀑布流展示）
  const files = uploaded ? [] : form.getAll('images').filter(f => f && typeof f.arrayBuffer === 'function');
  if (!uploaded && files.length < 1) return err('至少需要 1 张例图');
  if (files.length > LIMITS.imageCount) return err(`例图最多 ${LIMITS.imageCount} 张`);

  // 原图（可选，按文件名序号与压缩图配对；单张超限/损坏时静默降级为只有压缩图）
  const origByIndex = new Map();
  for (const f of form.getAll('originals')) {
    if (!f || typeof f.arrayBuffer !== 'function') continue;
    const m = /^(\d+)\./.exec(String(f.name || ''));
    if (!m) continue;
    const index = Number(m[1]) - 1;
    if (index >= 0 && index < files.length && !origByIndex.has(index)) origByIndex.set(index, f);
  }
  // 一条记录本来就存不下更多（见 MAX_RECORD_BYTES），先挡掉明显超长的。
  if (String(form.get('imagesMeta') || '').length > MAX_RECORD_BYTES) return err(TOO_LONG, 413);
  const metas = parseImagesMeta(form.get('imagesMeta'), ready ? ready.length : files.length);

  // 服务端亲自解析文本块/EXIF（image.parsed），命中即为已验证参数；逐图提示词以作者填的为准，没填用读到的。
  // 模型相反：图里读到了就以图为准，读不到才用作者选的。
  function applyParams(image, own, i) {
    const parsed = image.parsed;
    if (parsed) {
      image.params = {
        source: cleanLine(parsed.source, 20) || 'PNG',
        via: parsed.via,
        verified: true,
        ...(parsed.derived && { derived: parsed.derived }),
      };
    } else if (image.origExt) {
      // 服务端没读到 → 只接受客户端的隐写声明（text/exif 声明服务端读不到即视为无效）
      const claim = normImageParams(own.params);
      if (claim && claim.via === 'stealth') {
        image.params = { source: claim.source, via: claim.via, verified: false, ...(claim.derived && { derived: claim.derived }) };
      }
    }
    if (String(own.rawTag ?? parsed?.prompt ?? '').length > LIMITS.prompt
        || String(own.negative ?? parsed?.negative ?? '').length > LIMITS.negative
        || invalidRoles(own.characterPrompts ?? parsed?.characterPrompts)) {
      return err('第 ' + (i + 1) + ' 张逐图提示词超出长度或角色数上限，请调整后重试');
    }
    const { model, checkpoint, modelBy, ...declared } = imagePromptFields(own);
    Object.assign(image, declared);
    if (parsed) {
      Object.assign(image, imagePromptFields({
        rawTag: declared.rawTag ?? parsed.prompt, negative: declared.negative ?? parsed.negative,
        characterPrompts: declared.characterPrompts ?? parsed.characterPrompts ?? [],
      }));
    }
    if (parsed?.model) Object.assign(image, { model: parsed.model, checkpoint: parsed.checkpoint });
    else if (isKnownModel(model)) {
      // 隐写参数只有浏览器读得到，模型也跟着它走；其余都算作者自己选的。
      const read = image.params?.via === 'stealth' && !modelBy;
      Object.assign(image, read ? { model, checkpoint } : { model, modelBy: 'author' });
    }
    return null;
  }

  let total = 0;
  const images = [];
  for (const [i, image] of (ready || []).entries()) {
    // PNG 的尺寸以原图文件头为准，其它格式用客户端上报的。
    if (!image.width || !image.height) Object.assign(image, { width: clampDim(metas[i].width), height: clampDim(metas[i].height) });
    const problem = applyParams(image, metas[i], i);
    if (problem) return problem;
    images.push(image);
  }
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f.size > LIMITS.imageBytes) return err(`第 ${i + 1} 张图超过 ${Math.round(LIMITS.imageBytes / 1024 / 1024)} MB，移除这张图或换用较小的图片`, 413);
    total += f.size;
    if (total > LIMITS.totalBytes) return err(`图片总体积超过 ${Math.round(LIMITS.totalBytes / 1024 / 1024)} MB，减少图片后重新提交`, 413);
    const buf = new Uint8Array(await f.arrayBuffer());
    const ext = sniffImageKind(buf);
    if (!ext) return err(`第 ${i + 1} 张图不是有效的 JPEG/PNG/WebP 图片，重新选择这张图`);

    const image = { buf, ext, width: clampDim(metas[i].width), height: clampDim(metas[i].height) };

    const orig = origByIndex.get(i);
    if (orig && orig.size <= LIMITS.origBytes && total + orig.size <= LIMITS.totalBytes) {
      const origBuf = new Uint8Array(await orig.arrayBuffer());
      const origExt = sniffImageKind(origBuf);
      if (origExt) {
        total += orig.size;
        image.origBuf = origBuf;
        image.origExt = origExt;
        // 尺寸以原图为准；PNG 直接读 IHDR，比客户端上报更可信
        if (origExt === 'png') {
          const size = readPngSize(origBuf.buffer);
          if (size) { image.width = size.width; image.height = size.height; }
        }
        image.parsed = await extractTextParams(origBuf.buffer).catch(() => null);
      }
    }
    const problem = applyParams(image, metas[i], i);
    if (problem) return problem;
    image.contentHash = await digestHex(image.origBuf || image.buf);
    images.push(image);
  }

  const id = identity.id;
  const stored = [];
  const uploads = [];
  for (let i = 0; i < images.length; i++) {
    const im = images[i];
    const key = im.key || `community/img/${id}/${i + 1}.${im.ext}`;
    const record = { key, ...imagePromptFields(im), contentHash: im.contentHash };
    if (im.buf) uploads.push({ key, body: im.buf, httpMetadata: {
      contentType: CONTENT_TYPES[im.ext], cacheControl: 'public, max-age=31536000, immutable',
    } });
    if (im.origExt) {
      record.origKey = im.origKey || `community/img/${id}/${i + 1}.orig.${im.origExt}`;
      record.origBytes = im.origBytes || im.origBuf.byteLength;
      if (im.origBuf) uploads.push({ key: record.origKey, body: im.origBuf, httpMetadata: {
        contentType: CONTENT_TYPES[im.origExt], cacheControl: 'public, max-age=31536000, immutable',
      } });
    }
    if (im.width && im.height) { record.width = im.width; record.height = im.height; }
    if (im.params) record.params = im.params;
    stored.push(record);
  }

  const record = {
    id, title, prompt, negative, comment, tags, category, nsfw, submitter,
    authorUrl, ...(recordAnonymous ? { anonymous: true } : {}),
    ...(accountByline ? { accountByline: true } : {}),
    refEntry, ownerDigest: identity.digest, consentVersion: 1, consentAt: Date.now(),
    characterPrompts: characterSlots(topCharacters ?? stored[0]?.characterPrompts),
    model: stored[0]?.model || '',
    perImagePrompts: images.every(im => im.params && typeof im.rawTag === 'string' && typeof im.negative === 'string' && Array.isArray(im.characterPrompts)),
    images: stored, createdAt: Date.now(),
  };
  if (returnSourceIds.length) {
    try {
      const error = await validateReturnSources(env, record, returnSourceIds, { userId: session?.userId });
      if (error) return err(error);
    } catch { return err('暂时无法确认参考作品，请稍后重试', 503); }
    setReturnSources(record, returnSourceIds, record.createdAt);
  }
  if (new TextEncoder().encode(JSON.stringify(record)).length > MAX_RECORD_BYTES) return err(TOO_LONG, 413);

  // 每日篇数放在所有校验之后：填错被退回的那次不算数，只有真要落库的投稿才计次。
  const userId = session?.userId || '';
  const today = await takeDailySubmission(env, request, userId);
  if (today && !today.allowed) return json({ ok: false, error: dailyLimitMessage(userId, today.limit) }, 429, { 'retry-after': String(today.retryAfter) });

  // 并发保险：前面的 R2 计数只负责尽早拒绝；真正的上限在写入前用 D1 原子占位守住。
  // 放在所有校验和解析之后，无效上传不会白占名额；D1 不可用时 slot 为 null，退回只看 R2 计数。
  const slot = await reservePendingSlot(env, { queue: 'community', pendingCount: pendCount, max: LIMITS.pendingMax });
  if (slot && !slot.reserved) {
    await returnDailySubmission(env, request, userId);
    return err('抱歉，待审投稿已满，请等待一段时间后再看', 429);
  }

  try {
    await storeSubmission(env, { id, record, uploads, slot,
      ...(manifest && { mediaKeys: manifestParts(manifest.images).map(part => partKey(id, part)) }) });
  } catch (error) {
    // 确定没写进去的不算一篇：包括同一篇同时到了两次、另一次已经写成的。
    if (error.notStored) await returnDailySubmission(env, request, userId);
    if (requestKey && await priorSubmission(env, identity)) return success();
    if (requestKey && /already exists/.test(error.message)) return err('相同投稿正在处理，请稍后重试', 409);
    // 存储正在维护：确定没写进去、图已收回，直接告诉投稿人。
    if (error.frozen) return err(error.message, error.status);
    throw error;
  }
  if (manifest) {
    // 清理没做完不影响这篇稿：清单到期后还会再清一次。
    const cleanup = finishManifest(env, manifest, record).catch(error =>
      console.warn(JSON.stringify({ event: 'community_upload_cleanup_failed', id, message: String(error?.message || error).slice(0, 200) })));
    if (typeof context.waitUntil === 'function') context.waitUntil(cleanup); else await cleanup;
  }
  if (typeof context.waitUntil === 'function') context.waitUntil(notifyCommunitySubmission(env, record));
  return success(true, today);
}
