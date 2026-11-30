'use strict';

import { json } from '../../_lib.js';
import {
  accountsReady, clearSessionCookie, crossOrigin, isSameOriginWrite, readJsonBody, readSession, revokeSessions,
  serverError, unavailable,
} from '../../_account.js';

// 退出登录；{ all: true } 退出这个账号的所有设备。没登录时同样返回成功，并清掉 Cookie。
export async function onRequestPost(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request);
  if (body.response) return body.response;
  try {
    const session = await readSession(env, request);
    if (session) {
      await revokeSessions(env, body.data.all === true ? { userId: session.userId } : { tokenHash: session.tokenHash });
    }
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  } catch (error) {
    return serverError('account logout failed', error);
  }
}
