'use strict';

import { json } from '../../_lib.js';
import { accountsReady, readSession, serverError, sessionHeaders, signedOut, unavailable } from '../../_account.js';
import { readUserProfile } from '../../_account-profile.js';

// 当前登录的账号。503 表示账号功能没开，前端应隐藏入口；401 表示没登录或登录已失效。
export async function onRequestGet(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  try {
    // 新页面在和登录共用的浏览器锁内请求续期。普通探测不写 Cookie。
    const renew = request.headers.get('x-account-renew') === '1';
    const session = await readSession(env, request, Date.now(), { renew });
    if (!session) return signedOut();
    return json({ ok: true, user: await readUserProfile(env, session.user) }, 200, sessionHeaders(session));
  } catch (error) {
    return serverError('account me failed', error);
  }
}
