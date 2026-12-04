'use strict';

import { json } from './_lib.js';
import { clientIp, enabledFlag, isSameOriginWrite, rateIdentifier } from './_engagements.js';

/* 账号底座：邮箱 6 位验证码登录，第一次登录即注册。
   库里不存明文邮箱：只存 ACCOUNT_SECRET 派生的摘要和打码显示。验证码、会话同样只存摘要。
   ⚠ ACCOUNT_SECRET 一旦启用就不能更换，否则所有邮箱都对不上原来的账号。 */

export const ACCOUNT_COOKIE = '__Host-nat_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_RENEW_MS = 24 * 60 * 60 * 1000;
export const SESSIONS_PER_USER = 20;
export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_RESEND_MS = 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODE_PURPOSES = Object.freeze(['login', 'change-email', 'delete']);
export const MAX_EMAIL_LENGTH = 254;
export const MAX_ACCOUNT_BODY_BYTES = 4096;
export const DEFAULT_MAIL_DAILY_CAP = 300;
export const MAILER_URL = 'https://account-mailer/send';

const TEN_MINUTES = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
export const ACCOUNT_RATE_RULES = Object.freeze({
  codeEmail: { action: 'code-email', windowMs: TEN_MINUTES, limit: 3 },
  codeEmailDay: { action: 'code-email-day', windowMs: DAY_MS, limit: 10, offsetMs: BEIJING_OFFSET_MS },
  codeIp: { action: 'code-ip', windowMs: TEN_MINUTES, limit: 10 },
  // 只靠 10 分钟一档，一个 IP 一天能要 1440 封，几小时就能把全站每日额度用光。
  codeIpDay: { action: 'code-ip-day', windowMs: DAY_MS, limit: 20, offsetMs: BEIJING_OFFSET_MS },
  verifyIp: { action: 'verify-ip', windowMs: TEN_MINUTES, limit: 30 },
  syncUser: { action: 'sync-user', windowMs: 60 * 1000, limit: 60 },
  profileUser: { action: 'profile-user', windowMs: TEN_MINUTES, limit: 20 },
});

const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const CODE_RE = /^\d{6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

function rows(result) {
  return Array.isArray(result && result.results) ? result.results : [];
}

function secretBytes(value) {
  return encoder.encode(String(value == null ? '' : value)).byteLength;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/* ---- 可用性 ---- */

// 会话与同步只需要库和密钥；发验证码另外要求发信绑定、发件地址和预览名单。
export function accountsReady(env) {
  return !!(
    env &&
    enabledFlag(env.ACCOUNTS_ENABLED) &&
    env.USER_DB &&
    typeof env.USER_DB.prepare === 'function' &&
    typeof env.USER_DB.batch === 'function' &&
    secretBytes(env.ACCOUNT_SECRET) >= 32
  );
}

export function mailFrom(env) {
  const from = normalizeEmail(env && env.ACCOUNT_EMAIL_FROM);
  return from || '';
}

export function mailAllowlist(env) {
  if (String(env && env.ACCOUNT_EMAIL_MODE || '').trim() !== 'allowlist') return null;
  return String(env.ACCOUNT_EMAIL_ALLOWLIST || '').split(/[\s,;]+/).map(normalizeEmail).filter(Boolean);
}

export function mailReady(env) {
  if (!accountsReady(env)) return false;
  if (!env.ACCOUNT_MAILER || typeof env.ACCOUNT_MAILER.fetch !== 'function' || !mailFrom(env)) return false;
  const allowlist = mailAllowlist(env);
  // 预览环境声明了名单模式却没有名单时一律不发，不退回成「谁都能收」。
  return allowlist === null || allowlist.length > 0;
}

export function mailDailyCap(env) {
  const value = Number(env && env.ACCOUNT_MAIL_DAILY_CAP);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAIL_DAILY_CAP;
}

export function deleteAccountUrl(env) {
  return enabledFlag(env.ACCOUNT_DELETE_ON_MAIN) ? 'https://novelai.quicktagcloud.com/' : '';
}

export function deleteOnMain(url) {
  return json({ ok: false, code: 'DELETE_ON_MAIN', error: '请到正式站登录后注销账号', deleteAccountUrl: url }, 409);
}

/* ---- 响应 ---- */

export function fail(status, code, error, headers = {}) {
  return json({ ok: false, code, error }, status, headers);
}

export function unavailable() {
  return fail(503, 'UNAVAILABLE', '账号功能暂不可用');
}

export function crossOrigin() {
  return fail(403, 'CROSS_ORIGIN', '仅接受同源请求');
}

export function rateLimited(retryAfter) {
  return fail(429, 'RATE_LIMITED', '操作太频繁，几分钟后再试', { 'retry-after': String(retryAfter) });
}

export function signedOut() {
  return fail(401, 'SIGNED_OUT', '登录已失效，重新登录');
}

export function serverError(label, error) {
  console.error(JSON.stringify({ message: label, error: String(error && error.message || error).slice(0, 300) }));
  return fail(503, 'SERVER_ERROR', '账号服务暂时出错，过一会儿重试');
}

/* ---- 请求体 ---- */

// 成功返回 { data }；失败返回现成的错误响应 { response }。
export async function readJsonBody(request, maxBytes = MAX_ACCOUNT_BODY_BYTES) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { response: fail(413, 'PAYLOAD_TOO_LARGE', '请求内容太大') };
  }
  let text;
  try { text = await request.text(); } catch { return { response: fail(400, 'BAD_REQUEST', '请求内容无法读取，重试一次') }; }
  if (encoder.encode(text).byteLength > maxBytes) return { response: fail(413, 'PAYLOAD_TOO_LARGE', '请求内容太大') };
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return { data };
  } catch {}
  return { response: fail(400, 'BAD_REQUEST', '请求内容格式无效') };
}

/* ---- 邮箱 ---- */

export function normalizeEmail(value) {
  const email = String(value == null ? '' : value).trim().toLowerCase();
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_RE.test(email) ? email : '';
}

export function maskEmail(email) {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = [...local].slice(0, local.length <= 2 ? 1 : 2).join('');
  return `${visible}***@${domain}`;
}

export function emailHash(env, email) {
  return rateIdentifier(env.ACCOUNT_SECRET, 'email-v1', email);
}

/* ---- 验证码 ---- */

export function generateCode() {
  // 拒绝采样，让 000000–999999 等概率。
  const limit = 4_294_000_000;
  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1));
    if (value < limit) return String(value % 1_000_000).padStart(6, '0');
  }
}

export function normalizeCode(value) {
  const code = String(value == null ? '' : value).replace(/[\s-]+/g, '');
  return CODE_RE.test(code) ? code : '';
}

function codeHash(env, hash, purpose, code) {
  return rateIdentifier(env.ACCOUNT_SECRET, 'code-v1', `${hash}:${purpose}:${code}`);
}

// 写入新码，覆盖同一邮箱同一用途的旧码。距上次发码不到 60 秒返回 { wait }。
export async function storeCode(env, { hash, purpose, userId = null, now = Date.now() }) {
  const db = env.USER_DB;
  const code = generateCode();
  const expiresAt = now + CODE_TTL_MS;
  const issueId = crypto.randomUUID();
  const digest = await codeHash(env, hash, purpose, code);
  const [stored, previous] = await db.batch([
    db.prepare(`
      INSERT INTO login_codes (email_hash, purpose, code_hash, user_id, attempts, created_at, expires_at, issue_id)
      SELECT ?, ?, ?, ?, 0, ?, ?, ?
      WHERE ? IS NULL OR EXISTS (SELECT 1 FROM users WHERE id = ?)
      ON CONFLICT (email_hash, purpose) DO UPDATE SET
        code_hash = excluded.code_hash, user_id = excluded.user_id, attempts = 0,
        created_at = excluded.created_at, expires_at = excluded.expires_at, issue_id = excluded.issue_id
      WHERE login_codes.created_at <= ? OR login_codes.expires_at <= ?
      RETURNING issue_id
    `).bind(hash, purpose, digest, userId, now, expiresAt, issueId, userId, userId, now - CODE_RESEND_MS, now),
    db.prepare('SELECT created_at FROM login_codes WHERE email_hash = ? AND purpose = ?').bind(hash, purpose),
  ]);
  if (rows(stored).length) return { code, expiresAt, issueId };
  const prior = rows(previous)[0];
  return prior ? { wait: Math.max(1, Math.ceil((prior.created_at + CODE_RESEND_MS - now) / 1000)) } : { unavailable: true };
}

export async function discardCode(env, hash, purpose, issueId) {
  await env.USER_DB.prepare('DELETE FROM login_codes WHERE email_hash = ? AND purpose = ? AND issue_id = ?')
    .bind(hash, purpose, issueId).run();
}

// 用一次即删：一条 DELETE … RETURNING 同时完成校验和作废。输错计数，错满 5 次作废。
// 已登录操作（更换邮箱、注销）的码只认发起它的账号。返回 { ok }，输错时带 attemptsLeft（0 表示已作废或没有码）。
export async function consumeCode(env, { hash, purpose, code, userId = null, now = Date.now() }) {
  const db = env.USER_DB;
  const digest = await codeHash(env, hash, purpose, code);
  const owner = userId == null ? 'user_id IS NULL' : 'user_id = ?';
  const ownerValues = userId == null ? [] : [userId];
  const scope = `email_hash = ? AND purpose = ? AND ${owner}`;
  const scopeValues = [hash, purpose, ...ownerValues];
  const results = await db.batch([
    db.prepare(`DELETE FROM login_codes WHERE ${scope} AND code_hash = ? AND expires_at > ? AND attempts < ? RETURNING email_hash`)
      .bind(...scopeValues, digest, now, CODE_MAX_ATTEMPTS),
    db.prepare(`UPDATE login_codes SET attempts = attempts + 1 WHERE ${scope} AND expires_at > ?`)
      .bind(...scopeValues, now),
    db.prepare(`DELETE FROM login_codes WHERE ${scope} AND (attempts >= ? OR expires_at <= ?)`)
      .bind(...scopeValues, CODE_MAX_ATTEMPTS, now),
    db.prepare(`SELECT attempts FROM login_codes WHERE ${scope}`).bind(...scopeValues),
  ]);
  if (rows(results[0]).length) return { ok: true };
  const left = rows(results[3])[0];
  return { ok: false, attemptsLeft: left ? Math.max(0, CODE_MAX_ATTEMPTS - Number(left.attempts)) : 0 };
}

// 输错验证码的统一回复：还能试几次，或已作废要重新获取。
export function badCode(result, headers = {}) {
  const left = Number(result && result.attemptsLeft) || 0;
  const error = left > 0 ? `验证码不对，还可以试 ${left} 次` : '验证码已失效，重新获取验证码';
  return json({ ok: false, code: 'BAD_CODE', error, attemptsLeft: left }, 400, { 'cache-control': 'no-store', ...headers });
}

/* ---- 限流 ---- */

// 同一批里顺带清掉过期的限流桶和验证码。任一规则超限即拒绝，返回最长的等待秒数。
export async function consumeAccountRate(env, entries, now = Date.now()) {
  const db = env.USER_DB;
  const statements = [
    db.prepare('DELETE FROM account_rate_buckets WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM login_codes WHERE expires_at <= ?').bind(now),
  ];
  const keys = [];
  for (const { rule, identifier, limit = rule.limit } of entries) {
    // offsetMs 让按天的桶对齐北京时间零点；清理与等待时间仍按真实时间算。
    const offset = rule.offsetMs || 0;
    const bucketStart = Math.floor((now + offset) / rule.windowMs) * rule.windowMs - offset;
    const hash = await rateIdentifier(env.ACCOUNT_SECRET, `rate-${rule.action}`, identifier);
    keys.push({ rule, limit, bucketStart });
    statements.push(db.prepare(`
      INSERT INTO account_rate_buckets (action, identifier_hash, bucket_start, request_count, expires_at)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT (action, identifier_hash, bucket_start) DO UPDATE SET
        request_count = account_rate_buckets.request_count + 1
      RETURNING request_count
    `).bind(rule.action, hash, bucketStart, bucketStart + rule.windowMs));
  }
  const results = await db.batch(statements);
  let retryAfter = 0;
  keys.forEach(({ rule, limit, bucketStart }, index) => {
    const count = Math.floor(Number(rows(results[index + 2])[0] && rows(results[index + 2])[0].request_count) || 0);
    if (count > limit) retryAfter = Math.max(retryAfter, Math.ceil((bucketStart + rule.windowMs - now) / 1000));
  });
  return { allowed: retryAfter === 0, retryAfter: Math.max(1, retryAfter) };
}

// 全站每天的发信上限，按北京时间的日期分桶。
// 新注册（这个邮箱还没有账号）另有每日上限，默认占全站额度的三分之二，超了不再占全站额度。
// 这样就算有人用大量新邮箱刷注册，已注册用户的登录、换邮箱、注销每天至少还有三分之一的额度。
export function signupDailyCap(env) {
  const total = mailDailyCap(env);
  const value = Number(env && env.ACCOUNT_MAIL_SIGNUP_DAILY_CAP);
  return Number.isInteger(value) && value > 0 ? Math.min(value, total) : Math.floor(total * 2 / 3);
}

export async function consumeMailQuota(env, now = Date.now(), { signup = false } = {}) {
  if (signup) {
    const rule = { action: 'mail-signup-day', windowMs: DAY_MS, limit: signupDailyCap(env), offsetMs: BEIJING_OFFSET_MS };
    const gate = await consumeAccountRate(env, [{ rule, identifier: 'site' }], now);
    if (!gate.allowed) return gate;
  }
  const day = { action: 'mail-site-day', windowMs: DAY_MS, limit: mailDailyCap(env), offsetMs: BEIJING_OFFSET_MS };
  return consumeAccountRate(env, [{ rule: day, identifier: 'site' }], now);
}

// 后台总览用：今天（北京时间）全站已用的发信额度，只读，不占额度。超限后被拒的尝试也计在桶里，所以封顶到上限。
export async function readMailUsage(env, now = Date.now()) {
  const cap = mailDailyCap(env);
  const bucketStart = Math.floor((now + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS - BEIJING_OFFSET_MS;
  const hash = await rateIdentifier(env.ACCOUNT_SECRET, 'rate-mail-site-day', 'site');
  const count = await env.USER_DB.prepare(`
    SELECT request_count FROM account_rate_buckets WHERE action = 'mail-site-day' AND identifier_hash = ? AND bucket_start = ?
  `).bind(hash, bucketStart).first('request_count');
  return { used: Math.min(cap, Math.max(0, Math.floor(Number(count) || 0))), cap };
}

/* ---- 人机验证（Cloudflare Turnstile） ----
   只在发登录码前要（登录码也是注册入口；换邮箱、注销本来就要先登录）。
   ACCOUNT_HUMAN_CHECK=true 打开，需要 TURNSTILE_SITE_KEY（公开）和 TURNSTILE_SECRET（密钥）。
   2026-06 曾因真人过不了而全站关停；这次只放在这一处，真人又过不了时把开关改回 false 即可。 */
export const HUMAN_CHECK_ACTION = 'account-code';
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function humanCheck(env) {
  if (!enabledFlag(env && env.ACCOUNT_HUMAN_CHECK)) return null;
  const siteKey = String(env.TURNSTILE_SITE_KEY || '').trim();
  const secret = String(env.TURNSTILE_SECRET || '').trim();
  return { siteKey, secret, ready: Boolean(siteKey && secret) };
}

// 返回 true / false；连不上 Cloudflare 时抛错，由调用方回「暂时连不上」。
export async function verifyHuman(check, token, ip) {
  const form = new FormData();
  form.append('secret', check.secret);
  form.append('response', token);
  if (ip && ip !== 'unknown') form.append('remoteip', ip);
  const response = await fetch(SITEVERIFY_URL, { method: 'POST', body: form });
  if (!response.ok) throw new Error('siteverify HTTP ' + response.status);
  const data = await response.json();
  return Boolean(data && data.success === true && (!data.action || data.action === HUMAN_CHECK_ACTION));
}

export async function emailRegistered(env, hash) {
  return rows(await env.USER_DB.prepare('SELECT 1 AS hit FROM users WHERE email_hash = ? LIMIT 1').bind(hash).all()).length > 0;
}

export function requestIp(request) {
  return clientIp(request);
}

/* ---- 邮件 ---- */

const MAIL_SUBJECTS = Object.freeze({
  login: '法典图鉴登录验证码',
  'change-email': '法典图鉴更换邮箱验证码',
  delete: '法典图鉴注销账号验证码',
});

export function codeMail(purpose, code) {
  const subject = `${MAIL_SUBJECTS[purpose]} ${code}`;
  const lines = [`验证码：${code}`, '', '10 分钟内有效，只能用一次。'];
  if (purpose === 'delete') lines.push('填写后，账号和云端收藏会被删除，不能恢复。');
  lines.push('不是你本人操作的话，忽略这封邮件。');
  const html = '<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.7;color:#222">'
    + `<p style="margin:0 0 12px">验证码：</p><p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px">${code}</p>`
    + lines.slice(2).map(line => `<p style="margin:0">${line}</p>`).join('')
    + '</div>';
  return { subject, text: lines.join('\n'), html };
}

// 返回 { ok } 或 { status, code }，由接口翻译成用户能看懂的提示。
export async function sendCodeMail(env, to, purpose, code) {
  const body = JSON.stringify({
    to, from: mailFrom(env), fromName: String(env.ACCOUNT_EMAIL_FROM_NAME || '法典图鉴').slice(0, 60),
    ...codeMail(purpose, code),
  });
  let response;
  try {
    response = await env.ACCOUNT_MAILER.fetch(MAILER_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    });
  } catch (error) {
    return { status: 502, code: 'E_MAILER_UNREACHABLE' };
  }
  let result = {};
  try { result = await response.json(); } catch {}
  if (response.ok && result.ok) return { ok: true };
  return { status: response.status, code: String(result.code || '') };
}

/* ---- 会话 ---- */

export function cookieValue(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

export function sessionCookie(token) {
  return `${ACCOUNT_COOKIE}=${token}; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; HttpOnly; Secure; SameSite=Lax`;
}

function sessionHash(env, token) {
  return rateIdentifier(env.ACCOUNT_SECRET, 'session-v1', token);
}

// 新建会话，并清掉这个账号过期的、以及超出 20 个的最旧会话。
export async function createSession(env, userId, now = Date.now()) {
  const db = env.USER_DB;
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const [, inserted] = await db.batch([
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').bind(userId, now),
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, created_at, renewed_at, expires_at)
      SELECT ?, id, ?, ?, ? FROM users WHERE id = ? RETURNING token_hash
    `).bind(await sessionHash(env, token), now, now, now + SESSION_TTL_MS, userId),
    db.prepare(`
      DELETE FROM sessions WHERE user_id = ? AND token_hash NOT IN (
        SELECT token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC, token_hash LIMIT ?
      )
    `).bind(userId, userId, SESSIONS_PER_USER),
  ]);
  return rows(inserted).length ? token : null;
}

// 有效会话返回 { userId, tokenHash, user, cookie }；cookie 非空表示本次顺带续期。
export async function readSession(env, request, now = Date.now(), { renew = false } = {}) {
  const token = cookieValue(request, ACCOUNT_COOKIE);
  if (!TOKEN_RE.test(token)) return null;
  const tokenHash = await sessionHash(env, token);
  const db = env.USER_DB;
  const row = rows(await db.prepare(`
    SELECT s.user_id, s.renewed_at, u.email_masked, u.created_at, n.uid
    FROM sessions s JOIN users u ON u.id = s.user_id
    LEFT JOIN account_numbers n ON n.user_id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(tokenHash, now).all())[0];
  if (!row) return null;
  let cookie = '';
  if (renew && now - Number(row.renewed_at) >= SESSION_RENEW_MS) {
    const renewed = await db.prepare('UPDATE sessions SET renewed_at = ?, expires_at = ? WHERE token_hash = ? RETURNING token_hash')
      .bind(now, now + SESSION_TTL_MS, tokenHash).first();
    if (!renewed) return null;
    cookie = sessionCookie(token);
  }
  const deleteUrl = deleteAccountUrl(env);
  return {
    userId: String(row.user_id), tokenHash, cookie,
    user: { id: String(row.user_id), uid: row.uid == null ? null : Number(row.uid), emailMasked: String(row.email_masked),
      createdAt: Number(row.created_at), ...(deleteUrl && { deleteAccountUrl: deleteUrl }) },
  };
}

export async function revokeSessions(env, { tokenHash, userId }) {
  const db = env.USER_DB;
  if (userId) await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
  else if (tokenHash) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export function sessionHeaders(session) {
  return session && session.cookie ? { 'set-cookie': session.cookie } : {};
}

/* ---- 账号 ---- */

// 开放注册的 UID 号段，写成「起-止」，如内测站的 1000-1999（ACCOUNT_UID_RANGE）。
// 设了号段：新账号的号取「号段起点」和「上一个发出的号 + 1」里大的那个，号段发完就不再建新账号，已有账号照常登录。
// 不设：接着上一个号往后发，不封顶。写错了按号段已满处理，宁可停注册也不放开。
export function uidRange(env) {
  const raw = String((env && env.ACCOUNT_UID_RANGE) || '').trim();
  if (!raw) return null;
  const match = /^(\d{1,12})\s*-\s*(\d{1,12})$/.exec(raw);
  const first = match ? Number(match[1]) : 0;
  const last = match ? Number(match[2]) : 0;
  return first >= 1 && last >= first ? { first, last } : { first: 1, last: 0 };
}

// 下一个号。sqlite_sequence 记着 AUTOINCREMENT 发过的最大号（注销删行后也不回退），所以号不会重发。
const NEXT_UID_SQL = "MAX(?, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers'), 0) + 1)";
export const SIGNUP_CLOSED_MESSAGE = '注册名额已满，只能用已注册的邮箱登录';

export async function signupOpen(env) {
  const range = uidRange(env);
  if (!range) return true;
  const row = rows(await env.USER_DB.prepare(`SELECT ${NEXT_UID_SQL} AS next`).bind(range.first).all())[0];
  return Number(row && row.next) <= range.last;
}

// 找到或新建账号。并发登录同一邮箱时靠 email_hash 唯一约束只建一个；新账号顺带领一个 UID。
// 号段已满、这个邮箱又没有账号时返回 { closed: true }。建号和取号在同一个 batch（事务）里，两人抢最后一个号只有一人建成。
export async function ensureUser(env, hash, email, now = Date.now()) {
  const db = env.USER_DB;
  const id = crypto.randomUUID();
  const range = uidRange(env);
  const results = await db.batch([
    db.prepare(`
      INSERT INTO users (id, email_hash, email_masked, created_at) SELECT ?, ?, ?, ?
      WHERE ${range ? `${NEXT_UID_SQL} <= ?` : 'true'}
      ON CONFLICT (email_hash) DO NOTHING
    `).bind(id, hash, maskEmail(email), now, ...(range ? [range.first, range.last] : [])),
    // 每个账号恰好一个号；迁移前建的账号在这里补号。
    // 不用 INSERT OR IGNORE：撞上唯一约束时自增序列照样前进，每次登录都会烧掉一个号。
    range ? db.prepare(`
      INSERT INTO account_numbers (uid, user_id, created_at)
      SELECT ${NEXT_UID_SQL}, u.id, u.created_at FROM users u
      WHERE u.email_hash = ? AND NOT EXISTS (SELECT 1 FROM account_numbers n WHERE n.user_id = u.id)
    `).bind(range.first, hash) : db.prepare(`
      INSERT INTO account_numbers (user_id, created_at)
      SELECT u.id, u.created_at FROM users u
      WHERE u.email_hash = ? AND NOT EXISTS (SELECT 1 FROM account_numbers n WHERE n.user_id = u.id)
    `).bind(hash),
    db.prepare(`
      SELECT u.id, u.email_masked, u.created_at, n.uid FROM users u
      LEFT JOIN account_numbers n ON n.user_id = u.id WHERE u.email_hash = ?
    `).bind(hash),
  ]);
  const row = rows(results[2])[0];
  if (!row) return { closed: true };
  return {
    id: String(row.id), created: String(row.id) === id,
    user: { id: String(row.id), uid: row.uid == null ? null : Number(row.uid), emailMasked: String(row.email_masked), createdAt: Number(row.created_at) },
  };
}

export async function userEmailHash(env, userId) {
  const row = rows(await env.USER_DB.prepare('SELECT email_hash FROM users WHERE id = ?').bind(userId).all())[0];
  return row ? String(row.email_hash) : '';
}

export function accountDeletionMode(env, userId) {
  return env.USER_DB.prepare('SELECT mode FROM account_deletions WHERE user_id = ?').bind(userId).first('mode');
}

export function accountDeleting() {
  return fail(409, 'ACCOUNT_DELETING', '账号正在注销，请先完成注销操作');
}

export async function beginAccountDeletion(env, userId, hash, mode) {
  const db = env.USER_DB;
  const [, job] = await db.batch([
    db.prepare(`
      INSERT INTO account_deletions (user_id, mode)
      SELECT id, ? FROM users WHERE id = ? AND email_hash = ?
      ON CONFLICT (user_id) DO NOTHING
    `).bind(mode, userId, hash),
    db.prepare(`SELECT d.mode FROM account_deletions d JOIN users u ON u.id = d.user_id WHERE u.id = ? AND u.email_hash = ?`)
      .bind(userId, hash),
  ]);
  return rows(job)[0]?.mode || '';
}

// 注销：一个 batch 删掉账号、会话、云端收藏和投稿关联。云端历史在 R2，由调用方另删。
export async function deleteUserRows(env, userId, hash, mode, checkedSubmissions) {
  const db = env.USER_DB;
  const tables = ['fav_memberships', 'fav_folders', 'fav_items', 'sync_receipts', 'sync_state', 'submission_owners',
    'sessions', 'account_numbers', 'account_snapshot_writes', 'account_deletions'];
  if (env.USER_AVATARS) tables.push('account_profiles');
  const results = await db.batch([
    db.prepare(`
      DELETE FROM users WHERE id = ? AND email_hash = ?
        AND EXISTS (SELECT 1 FROM account_deletions WHERE user_id = ? AND mode = ?)
        AND (SELECT COUNT(*) FROM submission_owners WHERE user_id = ?) = ?
      RETURNING id
    `).bind(userId, hash, userId, mode, userId, checkedSubmissions),
    ...tables.map(table => db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE id = ?)`)
      .bind(userId, userId)),
    db.prepare(`DELETE FROM login_codes WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = ?)
      AND (user_id = ? OR (email_hash = ? AND NOT EXISTS (SELECT 1 FROM users WHERE email_hash = ?)))`)
      .bind(userId, userId, hash, hash),
  ]);
  return rows(results[0]).length > 0;
}

export async function deleteUserSnapshots(env, userId, now = Date.now()) {
  const writes = rows(await env.USER_DB.prepare('SELECT DISTINCT day, expires_at FROM account_snapshot_writes WHERE user_id = ?')
    .bind(userId).all());
  if (writes.some(write => write.expires_at > now)) return null;
  const bucket = env.USER_SNAPSHOTS;
  if (!bucket || typeof bucket.list !== 'function') throw new Error('snapshot bucket unavailable');
  const prefix = `users/${userId}/`;
  const fenced = new Set(writes.map(write => prefix + write.day + '.json.gz'));
  for (const key of fenced) {
    const fencedObject = await bucket.put(key, '', { customMetadata: { accountDeletionFence: '1' } });
    if (!fencedObject) throw new Error('snapshot deletion fence not confirmed');
  }
  let removed = 0;
  let cursor;
  const deletable = [];
  do {
    const page = await bucket.list({ prefix, cursor, include: ['customMetadata'] });
    for (const object of page.objects) {
      if (!fenced.has(object.key) && object.customMetadata?.accountDeletionFence !== '1') deletable.push(object.key);
    }
    if (page.truncated && (!page.cursor || page.cursor === cursor)) throw new Error('snapshot deletion cursor did not advance');
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (let start = 0; start < deletable.length; start += 1000) {
    const keys = deletable.slice(start, start + 1000);
    await bucket.delete(keys);
    removed += keys.length;
  }
  return removed;
}

export { isSameOriginWrite };
