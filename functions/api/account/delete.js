'use strict';

import { json } from '../../_lib.js';
import {
  ACCOUNT_RATE_RULES, accountsReady, badCode, clearSessionCookie, consumeAccountRate, consumeCode, crossOrigin,
  deleteUserRows, deleteUserSnapshots, emailHash, fail, isSameOriginWrite, normalizeCode, normalizeEmail,
  rateLimited, readJsonBody, readSession, requestIp, serverError, sessionHeaders, signedOut, unavailable,
  userEmailHash,
} from '../../_account.js';

// 注销：填这个账号的邮箱和发到该邮箱的验证码。删除账号、全部会话、云端收藏和云端历史。
// 投稿撤回（withdrawSubmissions）等共创三期合进 main 后接上，现在不处理。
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
    if (!session) return signedOut(request);
    const headers = sessionHeaders(session);
    const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.verifyIp, identifier: requestIp(request) }], now);
    if (!rate.allowed) return rateLimited(rate.retryAfter);
    const hash = await emailHash(env, email);
    if (hash !== await userEmailHash(env, session.userId)) {
      return fail(400, 'WRONG_EMAIL', '填写这个账号登录用的邮箱', headers);
    }
    const checked = await consumeCode(env, { hash, purpose: 'delete', code, userId: session.userId, now });
    if (!checked.ok) return badCode(checked, headers);
    // 先删库里的账号：即使 R2 历史没删完，账号也已不可登录，历史 8 天后由生命周期规则清掉。
    await deleteUserRows(env, session.userId, hash);
    let snapshotsRemoved = 0;
    try { snapshotsRemoved = await deleteUserSnapshots(env, session.userId); }
    catch (error) { console.error(JSON.stringify({ message: 'account snapshot delete failed', error: String(error && error.message) })); }
    return json({ ok: true, snapshotsRemoved }, 200, { 'set-cookie': clearSessionCookie() });
  } catch (error) {
    return serverError('account delete failed', error);
  }
}
