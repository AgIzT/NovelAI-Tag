'use strict';

import { json } from '../../_lib.js';
import {
  ACCOUNT_RATE_RULES, CODE_PURPOSES, accountDeleting, accountDeletionMode, consumeAccountRate, consumeMailQuota, crossOrigin,
  deleteAccountUrl, deleteOnMain, discardCode, emailHash, emailRegistered, humanCheck,
  fail, isSameOriginWrite, mailAllowlist, mailReady, normalizeEmail, rateLimited, readJsonBody, readSession,
  requestIp, sendCodeMail, serverError, verifyHuman, sessionHeaders, signedOut, SIGNUP_CLOSED_MESSAGE, signupOpen, storeCode,
  unavailable, userEmailHash,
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
  const deleteUrl = purpose === 'delete' && deleteAccountUrl(env);
  if (deleteUrl) return deleteOnMain(deleteUrl);
  const email = normalizeEmail(body.data.email);
  if (!email) return fail(400, 'BAD_EMAIL', '邮箱格式不对');
  // 人机验证排在最前：没过的请求不碰数据库、不占限流和发信额度。
  const check = purpose === 'login' ? humanCheck(env) : null;
  if (check) {
    if (!check.ready) return fail(503, 'HUMAN_CHECK_UNAVAILABLE', '人机验证没配好，暂时发不了验证码');
    const token = typeof body.data.turnstileToken === 'string' ? body.data.turnstileToken.trim() : '';
    if (!token || token.length > 2048) {
      return json({ ok: false, code: 'HUMAN_CHECK_REQUIRED', error: '先完成人机验证', siteKey: check.siteKey }, 400);
    }
    let passed;
    try { passed = await verifyHuman(check, token, requestIp(request)); }
    catch (error) {
      console.error(JSON.stringify({ message: 'human check unreachable', error: String(error && error.message).slice(0, 200) }));
      return fail(503, 'HUMAN_CHECK_UNAVAILABLE', '人机验证暂时连不上，过一会儿重试');
    }
    if (!passed) return json({ ok: false, code: 'HUMAN_CHECK_FAILED', error: '人机验证没通过，换个网络或节点后重试', siteKey: check.siteKey }, 400);
  }

  // 预览环境的测试邮箱名单放在人机验证之后：名单外的邮箱也要先过验证。
  const allowlist = mailAllowlist(env);
  if (allowlist && !allowlist.includes(email)) return fail(403, 'NOT_ALLOWED', '预览环境只给测试邮箱发验证码');

  try {
    const now = Date.now();
    let session = null;
    if (purpose !== 'login') {
      session = await readSession(env, request, now);
      if (!session) return signedOut();
      if (purpose === 'change-email' && await accountDeletionMode(env, session.userId)) return accountDeleting();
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

    // 换邮箱、注销都要已登录，只有登录码可能是新注册。
    // 号段发完后，新邮箱在这里就被告知名额已满（不发信、不占额度）；这等于透露了这个邮箱没注册过，
    // 但走到这一步已过人机验证和限流，内测站可以接受。
    const signup = purpose === 'login' && !await emailRegistered(env, hash);
    if (signup && !await signupOpen(env)) return fail(403, 'SIGNUP_CLOSED', SIGNUP_CLOSED_MESSAGE);

    const stored = await storeCode(env, { hash, purpose, userId: session ? session.userId : null, now });
    if (stored.unavailable) return signedOut();
    if (stored.wait) {
      return fail(429, 'RESEND_WAIT', `${stored.wait} 秒后才能重新发送`, { 'retry-after': String(stored.wait), ...sessionHeaders(session) });
    }
    // 新注册额度用完时和全站用完说同一句，不透露邮箱有没有注册过。
    const quota = await consumeMailQuota(env, now, { signup });
    if (!quota.allowed) {
      await discardCode(env, hash, purpose, stored.issueId);
      return fail(503, 'MAIL_QUOTA', '今天的验证码已经发完，明天再试', { 'retry-after': String(quota.retryAfter) });
    }

    const sent = await sendCodeMail(env, email, purpose, stored.code);
    if (!sent.ok) {
      await discardCode(env, hash, purpose, stored.issueId);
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
