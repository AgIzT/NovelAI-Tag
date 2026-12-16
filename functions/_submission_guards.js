'use strict';

import { DAILY_SUBMISSIONS } from '../site/assets/community/submission-limits.js';
import { BEIJING_OFFSET_MS } from './_account.js';

// 投稿 / 反馈的防刷限额与待审容量保险丝。
// 原先两道都是「先在 R2 里数一下、再写进去」：同时到达的请求会数到同一个数、一起放行。
// 这里把「判断 + 计数」放进同一个 D1 batch（D1 的 batch 是一个事务），并发也不会多放。
// D1 没绑定或 0004 迁移还没跑时返回 null，调用方退回原来的 R2 做法：
// 先发程序、后跑迁移也不会让投稿和反馈失效，只是暂时回到旧的软限额。

export const PENDING_RESERVATION_TTL_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

function rows(result) {
  return Array.isArray(result && result.results) ? result.results : [];
}

function warnFallback(event, error) {
  console.warn(JSON.stringify({ event, message: String((error && error.message) || error).slice(0, 300) }));
}

// 计数一次并判断是否超限；返回 { allowed, retryAfter }，D1 不可用返回 null。
export async function consumeSubmissionRate(env, { scope, identifierHash, limit, windowMs, now = Date.now() }) {
  const db = env.COMMUNITY_DB;
  if (!db) return null;
  const bucketStart = Math.floor(now / windowMs) * windowMs;
  try {
    const results = await db.batch([
      db.prepare('DELETE FROM submission_rate_buckets WHERE expires_at <= ?').bind(now),
      db.prepare(`
        INSERT INTO submission_rate_buckets (scope, identifier_hash, bucket_start, request_count, expires_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT (scope, identifier_hash, bucket_start) DO UPDATE SET
          request_count = submission_rate_buckets.request_count + 1
      `).bind(scope, identifierHash, bucketStart, bucketStart + windowMs),
      db.prepare(`
        SELECT request_count FROM submission_rate_buckets
        WHERE scope = ? AND identifier_hash = ? AND bucket_start = ?
      `).bind(scope, identifierHash, bucketStart),
    ]);
    const count = Math.floor(Number(rows(results[2])[0] && rows(results[2])[0].request_count) || 0);
    return {
      allowed: count <= limit,
      retryAfter: Math.max(1, Math.ceil((bucketStart + windowMs - now) / 1000)),
    };
  } catch (error) {
    warnFallback('submission_rate_d1_unavailable', error);
    return null;
  }
}

// 反馈和投稿共用的来源摘要。反馈原先就按这个算，输出保持不变，已有的限频桶照样接得上。
export async function hashRateValue(env, value) {
  const salt = String(env.RATE_LIMIT_SALT || 'novelai-tag-feedback').slice(0, 128);
  const bytes = new TextEncoder().encode(`${salt}:${value}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

export function hashIp(request, env) {
  const raw = request.headers.get('cf-connecting-ip')
    || request.headers.get('x-forwarded-for')?.split(',')[0]
    || 'unknown';
  return hashRateValue(env, raw);
}

/* ---- 每天最多投几篇（2026-12-16 维护者定：账号 8、未登录 2，撤回的也算） ----
   每篇投稿都要调看图模型，刷稿就是刷钱。登录按账号算，未登录按 IP 算，按北京时间分天。
   投成才计数；撤回和删除不还。沿用 0008 的两个 day 档，不另建表。 */

// 这个来源的摘要：账号或 IP，不能反推。
export function submissionActor(env, request, userId) {
  return userId ? hashRateValue(env, `user:${userId}`) : hashIp(request, env);
}

async function dailyBucket(env, request, userId, now) {
  // 只有本机联调预览（tools/community_hub_preview.mjs）设 COMMUNITY_SUBMIT_RATE_LIMIT=off，方便反复试投。
  if (!env.COMMUNITY_DB || env.COMMUNITY_SUBMIT_RATE_LIMIT === 'off') return null;
  const start = Math.floor((now + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS - BEIJING_OFFSET_MS;
  return {
    scope: userId ? 'community-user-day' : 'community-ip-day',
    actor: await submissionActor(env, request, userId),
    limit: userId ? DAILY_SUBMISSIONS.account : DAILY_SUBMISSIONS.guest,
    start, end: start + DAY_MS,
  };
}

// 今天投了几篇，只看不计。D1 不可用返回 null，调用方照常放行。
export async function peekDailySubmissions(env, request, userId, now = Date.now()) {
  const bucket = await dailyBucket(env, request, userId, now);
  if (!bucket) return null;
  try {
    const count = Number(await env.COMMUNITY_DB.prepare(`
      SELECT request_count FROM submission_rate_buckets WHERE scope = ? AND identifier_hash = ? AND bucket_start = ?
    `).bind(bucket.scope, bucket.actor, bucket.start).first('request_count')) || 0;
    return { count, limit: bucket.limit, remaining: Math.max(0, bucket.limit - count) };
  } catch (error) {
    warnFallback('submission_daily_d1_unavailable', error);
    return null;
  }
}

// 记一篇。满了不再加，同时到达的也不会多放。返回 { allowed, count, limit, remaining, retryAfter }，D1 不可用返回 null。
export async function takeDailySubmission(env, request, userId, now = Date.now()) {
  const bucket = await dailyBucket(env, request, userId, now);
  if (!bucket) return null;
  const { scope, actor, limit, start, end } = bucket;
  try {
    const results = await env.COMMUNITY_DB.batch([
      env.COMMUNITY_DB.prepare('DELETE FROM submission_rate_buckets WHERE expires_at <= ?').bind(now),
      env.COMMUNITY_DB.prepare(`
        INSERT INTO submission_rate_buckets (scope, identifier_hash, bucket_start, request_count, expires_at)
        VALUES (?, ?, ?, 1, ?)
        ON CONFLICT (scope, identifier_hash, bucket_start) DO UPDATE SET
          request_count = submission_rate_buckets.request_count + 1
          WHERE submission_rate_buckets.request_count < ?
        RETURNING request_count
      `).bind(scope, actor, start, end, limit),
    ]);
    const row = rows(results[1])[0];
    const count = row ? Number(row.request_count) : limit;
    return { allowed: Boolean(row), count, limit, remaining: Math.max(0, limit - count),
      retryAfter: Math.max(1, Math.ceil((end - now) / 1000)) };
  } catch (error) {
    warnFallback('submission_daily_d1_unavailable', error);
    return null;
  }
}

// 记了数却确定没写进去：还回去。还不掉只是当天少投一篇。
export async function returnDailySubmission(env, request, userId, now = Date.now()) {
  const bucket = await dailyBucket(env, request, userId, now);
  if (!bucket) return;
  try {
    await env.COMMUNITY_DB.prepare(`
      UPDATE submission_rate_buckets SET request_count = request_count - 1
      WHERE scope = ? AND identifier_hash = ? AND bucket_start = ? AND request_count > 0
    `).bind(bucket.scope, bucket.actor, bucket.start).run();
  } catch (error) { warnFallback('submission_daily_return_failed', error); }
}

export function dailyLimitMessage(userId, limit) {
  return userId ? `今天的 ${limit} 篇已经投满，明天 0 点后可以继续投`
    : `未登录每天最多投 ${limit} 篇，登录后每天可以投 ${DAILY_SUBMISSIONS.account} 篇`;
}

// 写入 R2 待审区之前占一个名额：R2 里已有的条数 + 未过期名额 < max 才占得到。
// 返回 { reserved, id }；D1 不可用返回 null。
export async function reservePendingSlot(env, { queue, pendingCount, max, now = Date.now() }) {
  const db = env.COMMUNITY_DB;
  if (!db) return null;
  const id = crypto.randomUUID();
  try {
    const results = await db.batch([
      db.prepare('DELETE FROM pending_reservations WHERE expires_at <= ?').bind(now),
      db.prepare(`
        INSERT INTO pending_reservations (queue, reservation_id, expires_at)
        SELECT ?, ?, ?
        WHERE (SELECT COUNT(*) FROM pending_reservations WHERE queue = ?) + ? < ?
        RETURNING reservation_id
      `).bind(queue, id, now + PENDING_RESERVATION_TTL_MS, queue, pendingCount, max),
    ]);
    return { reserved: rows(results[1]).length > 0, id };
  } catch (error) {
    warnFallback('pending_reservation_d1_unavailable', error);
    return null;
  }
}

// 写入失败时把名额还回去；还不掉也只是多占几分钟，不影响上限本身。
export async function releasePendingSlot(env, { queue, id }) {
  if (!env.COMMUNITY_DB || !id) return;
  try {
    await env.COMMUNITY_DB
      .prepare('DELETE FROM pending_reservations WHERE queue = ? AND reservation_id = ?')
      .bind(queue, id)
      .run();
  } catch (error) {
    warnFallback('pending_reservation_release_failed', error);
  }
}
