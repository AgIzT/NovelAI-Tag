'use strict';

import { json } from './_lib.js';
import {
  ACCOUNT_RATE_RULES, accountsReady, consumeAccountRate, crossOrigin, fail, isSameOriginWrite, rateLimited,
  readJsonBody, readSession, serverError, unavailable,
} from './_account.js';

export const SYNC_ACCOUNT_HEADER = 'x-expected-user-id';
export const syncSignedOut = () => fail(401, 'SIGNED_OUT', '登录已失效，重新登录后继续同步');

// 同步接口共用的前置检查：开关、同源（带请求体的接口）、登录；limit 为 true 时再加每用户每分钟 60 次。
// 只有上传限流：限流本身每次要写一行 D1，拉取、看历史这些只读请求被刷也只花读取，不值得为它们写。
// 成功返回 { session, data }；失败返回 { response }。
export async function syncRequest(context, { write = true, maxBytes, limit = false } = {}) {
  const { env, request } = context;
  if (!accountsReady(env)) return { response: unavailable() };
  if (write && !isSameOriginWrite(request)) return { response: crossOrigin() };
  let data = {};
  if (write) {
    const body = await readJsonBody(request, maxBytes);
    if (body.response) return { response: body.response };
    data = body.data;
  }
  try {
    const now = Date.now();
    // 后台同步的旧请求可以晚于另一个标签页登录，不能续期或清除浏览器里的会话 Cookie。
    const session = await readSession(env, request, now, { renew: false });
    if (!session) return { response: syncSignedOut() };
    const expectedUserId = request.headers.get(SYNC_ACCOUNT_HEADER);
    if (!expectedUserId) return { response: fail(409, 'CLIENT_OUTDATED', '刷新页面后继续同步收藏') };
    if (expectedUserId !== session.userId) return { response: fail(409, 'ACCOUNT_CHANGED', '登录账号已切换，请重新打开账号面板') };
    const deleting = await env.USER_DB.prepare('SELECT 1 FROM account_deletions WHERE user_id = ?').bind(session.userId).first();
    if (deleting) return { response: fail(409, 'ACCOUNT_DELETING', '账号正在注销，云端收藏已暂停同步') };
    if (limit) {
      const rate = await consumeAccountRate(env, [{ rule: ACCOUNT_RATE_RULES.syncUser, identifier: session.userId }], now);
      if (!rate.allowed) return { response: rateLimited(rate.retryAfter) };
    }
    return { session, data, now };
  } catch (error) {
    return { response: serverError('favorites sync auth failed', error) };
  }
}

export function resyncResponse(generation, headers = {}) {
  return json({ ok: false, code: 'RESYNC', error: '云端收藏需要整份重新同步', generation }, 409, headers);
}

export { fail, serverError };
