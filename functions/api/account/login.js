'use strict';

import { json } from '../../_lib.js';
import {
  ACCOUNT_RATE_RULES, accountsReady, badCode, consumeAccountRate, consumeCode, createSession, crossOrigin, emailHash,
  ensureUser, fail, isSameOriginWrite, normalizeCode, normalizeEmail, rateLimited, readJsonBody, requestIp,
  serverError, sessionCookie, unavailable,
} from '../../_account.js';

// 填验证码登录；这个邮箱第一次登录时顺带建账号。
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
    const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.verifyIp, identifier: requestIp(request) }], now);
    if (!rate.allowed) return rateLimited(rate.retryAfter);
    const hash = await emailHash(env, email);
    const checked = await consumeCode(env, { hash, purpose: 'login', code, now });
    if (!checked.ok) return badCode(checked);
    const account = await ensureUser(env, hash, email, now);
    const token = await createSession(env, account.id, now);
    return json({ ok: true, created: account.created, user: account.user }, 200, { 'set-cookie': sessionCookie(token) });
  } catch (error) {
    return serverError('account login failed', error);
  }
}
