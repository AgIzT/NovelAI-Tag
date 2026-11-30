'use strict';

import { json } from './_lib.js';
import {
  ACCOUNT_RATE_RULES, accountsReady, consumeAccountRate, crossOrigin, fail, isSameOriginWrite, rateLimited,
  readJsonBody, readSession, serverError, signedOut, unavailable,
} from './_account.js';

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
    const session = await readSession(env, request, now);
    if (!session) return { response: signedOut(request) };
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
