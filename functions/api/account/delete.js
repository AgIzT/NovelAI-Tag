'use strict';

import { json } from '../../_lib.js';
import { withdrawAccountBatch } from '../../_account-submissions.js';
import { rateIdentifier, verifyIdentifier } from '../../_engagements.js';
import {
  ACCOUNT_RATE_RULES, CODE_TTL_MS, accountsReady, badCode, clearSessionCookie, consumeAccountRate, consumeCode, crossOrigin,
  deleteUserRows, deleteUserSnapshots, emailHash, fail, isSameOriginWrite, normalizeCode, normalizeEmail,
  rateLimited, readJsonBody, readSession, requestIp, serverError, sessionHeaders, signedOut, unavailable,
  userEmailHash,
} from '../../_account.js';

// 注销：填这个账号的邮箱和发到该邮箱的验证码。删除账号、全部会话、云端收藏和云端历史。
// 撤回跨多次请求时，续办凭据锁定这次验证过的邮箱、会话和操作，自首批起十分钟内有效。
const CONTINUE_WITHDRAWAL = 'delete-with-submissions-v1';
export async function onRequestPost(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request);
  if (body.response) return body.response;

  const email = normalizeEmail(body.data.email);
  if (!email) return fail(400, 'BAD_EMAIL', '邮箱格式不对');
  const code = normalizeCode(body.data.code);
  const withdrawSubmissions = body.data.withdrawSubmissions === true;
  if (body.data.withdrawSubmissions !== undefined && typeof body.data.withdrawSubmissions !== 'boolean') {
    return fail(400, 'BAD_REQUEST', '重新选择是否撤回投稿');
  }
  const continuation = body.data.continuation;
  if (continuation !== undefined && (!withdrawSubmissions || typeof continuation !== 'string')) {
    return fail(400, 'BAD_REQUEST', '注销请求无效，重新获取验证码');
  }
  if (!continuation && !code) return fail(400, 'BAD_CODE', '验证码是 6 位数字');

  try {
    const now = Date.now();
    const session = await readSession(env, request, now);
    if (!session) return signedOut(request);
    const headers = sessionHeaders(session);
    if (!continuation) {
      const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.verifyIp, identifier: requestIp(request) }], now);
      if (!rate.allowed) return rateLimited(rate.retryAfter);
    }
    const hash = await emailHash(env, email);
    if (hash !== await userEmailHash(env, session.userId)) {
      return fail(400, 'WRONG_EMAIL', '填写这个账号登录用的邮箱', headers);
    }
    const payload = data => `${session.tokenHash}:${hash}:${data}`;
    let expires = now + CODE_TTL_MS, cursor = '', checkedCount = 0;
    if (continuation) {
      const match = /^(\d{13})\.([a-f0-9-]{0,40})\.(\d{1,12})\.([a-zA-Z0-9_-]{43})$/i.exec(continuation);
      expires = Number(match?.[1]);
      const data = continuation.slice(0, continuation.lastIndexOf('.'));
      if (!match || expires <= now || !await verifyIdentifier(env.ACCOUNT_SECRET, CONTINUE_WITHDRAWAL, payload(data), match[4])) {
        return fail(400, 'BAD_CODE', '注销验证已失效，重新获取验证码', headers);
      }
      cursor = match[2]; checkedCount = Number(match[3]);
    } else {
      const checked = await consumeCode(env, { hash, purpose: 'delete', code, userId: session.userId, now });
      if (!checked.ok) return badCode(checked, headers);
    }
    async function resume(next, count) {
      const data = `${expires}.${next}.${count}`;
      const signature = await rateIdentifier(env.ACCOUNT_SECRET, CONTINUE_WITHDRAWAL, payload(data));
      return json({ ok: true, continuation: data + '.' + signature }, 202, headers);
    }
    if (withdrawSubmissions) {
      const batch = await withdrawAccountBatch(env, session.userId, cursor);
      checkedCount += batch.count;
      if (batch.next) return resume(batch.next, checkedCount);
    }
    const deleted = await deleteUserRows(env, session.userId, hash, withdrawSubmissions ? checkedCount : null);
    if (!deleted) {
      const currentHash = await userEmailHash(env, session.userId);
      if (!currentHash) return signedOut(request);
      if (!withdrawSubmissions || hash !== currentHash) return fail(409, 'WRONG_EMAIL', '账号邮箱已变更，重新获取注销验证码', headers);
      return resume('', 0);
    }
    let snapshotsRemoved = 0;
    try { snapshotsRemoved = await deleteUserSnapshots(env, session.userId); }
    catch (error) { console.error(JSON.stringify({ message: 'account snapshot delete failed', error: String(error && error.message) })); }
    return json({ ok: true, snapshotsRemoved, withdrawSubmissions }, 200, { 'set-cookie': clearSessionCookie() });
  } catch (error) {
    const response = serverError('account delete failed', error);
    return withdrawSubmissions ? fail(503, 'WITHDRAW_INCOMPLETE', '撤回结果尚未确认，重新获取注销验证码后重试') : response;
  }
}
