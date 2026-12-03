'use strict';

import { json } from '../../_lib.js';
import {
  ACCOUNT_RATE_RULES, accountDeleting, accountDeletionMode, accountsReady, badCode, consumeAccountRate, consumeCode, crossOrigin, emailHash, fail,
  isSameOriginWrite, maskEmail, normalizeCode, normalizeEmail, rateLimited, readJsonBody, readSession, requestIp,
  serverError, sessionHeaders, signedOut, unavailable,
} from '../../_account.js';
import { readUserProfile } from '../../_account-profile.js';

// 更换邮箱：验证码发到新邮箱，填对后换绑。会话保留。
export async function onRequestPost(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request);
  if (body.response) return body.response;

  const email = normalizeEmail(body.data.email);
  if (!email) return fail(400, 'BAD_EMAIL', '邮箱格式不对');
  const code = normalizeCode(body.data.code);
  if (!code) return fail(400, 'BAD_CODE', '验证码是 6 位数字');

  try {
    const now = Date.now();
    const session = await readSession(env, request, now);
    if (!session) return signedOut();
    if (await accountDeletionMode(env, session.userId)) return accountDeleting();
    const headers = sessionHeaders(session);
    const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.verifyIp, identifier: requestIp(request) }], now);
    if (!rate.allowed) return rateLimited(rate.retryAfter);
    const hash = await emailHash(env, email);
    const checked = await consumeCode(env, { hash, purpose: 'change-email', code, userId: session.userId, now });
    if (!checked.ok) return badCode(checked, headers);
    const masked = maskEmail(email);
    let changed;
    try {
      changed = await env.USER_DB.prepare(`
        UPDATE users SET email_hash = ?, email_masked = ?, email_changed_at = ?
        WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE email_hash = ? AND id <> ?)
          AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
        RETURNING id
      `).bind(hash, masked, now, session.userId, hash, session.userId).all();
    } catch (error) {
      // 并发换到同一个邮箱时由唯一约束兜底。
      if (/unique/i.test(String(error && error.message))) changed = { results: [] };
      else throw error;
    }
    if (!changed.results || !changed.results.length) {
      if (await accountDeletionMode(env, session.userId)) return accountDeleting();
      return fail(409, 'EMAIL_TAKEN', '这个邮箱已在另一个账号使用', headers);
    }
    return json({ ok: true, user: await readUserProfile(env, { ...session.user, emailMasked: masked }) }, 200, headers);
  } catch (error) {
    return serverError('account email change failed', error);
  }
}
