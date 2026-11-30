'use strict';

import { json } from '../../_lib.js';
import {
  ACCOUNT_RATE_RULES, CODE_PURPOSES, consumeAccountRate, consumeMailQuota, crossOrigin, discardCode, emailHash, emailRegistered,
  fail, isSameOriginWrite, mailAllowlist, mailReady, normalizeEmail, rateLimited, readJsonBody, readSession,
  requestIp, sendCodeMail, serverError, sessionHeaders, signedOut, storeCode, unavailable, userEmailHash,
} from '../../_account.js';

// 发验证码。login 不需要登录；change-email 发给新邮箱、delete 发给本账号邮箱，都要求已登录。
// 新邮箱是否已被别的账号使用，等填对验证码（证明是邮箱主人）后才告诉对方。
export async function onRequestPost(context) {
  const { env, request } = context;
  if (!mailReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request);
  if (body.response) return body.response;

  const purpose = String(body.data.purpose || 'login');
  if (!CODE_PURPOSES.includes(purpose)) return fail(400, 'BAD_PURPOSE', '请求内容格式无效');
  const email = normalizeEmail(body.data.email);
  if (!email) return fail(400, 'BAD_EMAIL', '邮箱格式不对');
  const allowlist = mailAllowlist(env);
  if (allowlist && !allowlist.includes(email)) return fail(403, 'NOT_ALLOWED', '预览环境只给测试邮箱发验证码');

  try {
    const now = Date.now();
    let session = null;
    if (purpose !== 'login') {
      session = await readSession(env, request, now);
      if (!session) return signedOut(request);
    }
    const hash = await emailHash(env, email);
    if (purpose === 'delete' && hash !== await userEmailHash(env, session.userId)) {
      return fail(400, 'WRONG_EMAIL', '填写登录邮箱', sessionHeaders(session));
    }
    if (purpose === 'change-email' && hash === await userEmailHash(env, session.userId)) {
      return fail(400, 'SAME_EMAIL', '新邮箱和现在的邮箱相同', sessionHeaders(session));
    }

    const ip = requestIp(request);
    const rate = await consumeAccountRate(env, [
      { rule: ACCOUNT_RATE_RULES.codeEmail, identifier: hash },
      { rule: ACCOUNT_RATE_RULES.codeEmailDay, identifier: hash },
      { rule: ACCOUNT_RATE_RULES.codeIp, identifier: ip },
      { rule: ACCOUNT_RATE_RULES.codeIpDay, identifier: ip },
    ], now);
    if (!rate.allowed) return rateLimited(rate.retryAfter);

    const stored = await storeCode(env, { hash, purpose, userId: session ? session.userId : null, now });
    if (stored.wait) {
      return fail(429, 'RESEND_WAIT', `${stored.wait} 秒后才能重新发送`, { 'retry-after': String(stored.wait), ...sessionHeaders(session) });
    }
    // 换邮箱、注销都要已登录，只有登录码可能是新注册。新注册额度用完时和全站用完说同一句，不透露邮箱有没有注册过。
    const signup = purpose === 'login' && !await emailRegistered(env, hash);
    const quota = await consumeMailQuota(env, now, { signup });
    if (!quota.allowed) {
      await discardCode(env, hash, purpose);
      return fail(503, 'MAIL_QUOTA', '今天的验证码已经发完，明天再试', { 'retry-after': String(quota.retryAfter) });
    }

    const sent = await sendCodeMail(env, email, purpose, stored.code);
    if (!sent.ok) {
      await discardCode(env, hash, purpose);
      console.error(JSON.stringify({ message: 'account code mail failed', status: sent.status, code: sent.code }));
      if (sent.status === 429) return fail(503, 'MAIL_QUOTA', '今天的验证码已经发完，明天再试');
      if (sent.status === 400) return fail(400, 'MAIL_REJECTED', '这个邮箱收不到邮件，换一个邮箱');
      return fail(502, 'MAIL_FAILED', '验证码没发出去，过一会儿重试');
    }
    return json({ ok: true, expiresAt: stored.expiresAt, resendAfter: 60 }, 200, sessionHeaders(session));
  } catch (error) {
    return serverError('account code failed', error);
  }
}
