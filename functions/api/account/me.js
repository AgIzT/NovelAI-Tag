'use strict';

import { json } from '../../_lib.js';
import { accountsReady, readSession, serverError, sessionHeaders, signedOut, unavailable } from '../../_account.js';

// 当前登录的账号。503 表示账号功能没开，前端应隐藏入口；401 表示没登录或登录已失效。
export async function onRequestGet(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  try {
    const session = await readSession(env, request);
    if (!session) return signedOut(request);
    return json({ ok: true, user: session.user }, 200, sessionHeaders(session));
  } catch (error) {
    return serverError('account me failed', error);
  }
}
