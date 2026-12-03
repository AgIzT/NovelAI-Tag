'use strict';

import { json } from '../../_lib.js';
import {
  accountsReady, crossOrigin, fail, isSameOriginWrite, readJsonBody, readSession, revokeSessions,
  serverError, unavailable,
} from '../../_account.js';

// 撤销请求认领的会话。其他标签页可能正在登录，回复不改写浏览器里的 Cookie。
export async function onRequestPost(context) {
  const { env, request } = context;
  if (!accountsReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request);
  if (body.response) return body.response;
  try {
    const session = await readSession(env, request, Date.now(), { renew: false });
    if (session) {
      if (!body.data.expectedUserId) return fail(409, 'CLIENT_OUTDATED', '刷新页面后继续退出');
      if (body.data.expectedUserId !== session.userId) return fail(409, 'ACCOUNT_CHANGED', '登录账号已更换，重新打开账号面板');
      await revokeSessions(env, body.data.all === true ? { userId: session.userId } : { tokenHash: session.tokenHash });
    }
    return json({ ok: true });
  } catch (error) {
    return serverError('account logout failed', error);
  }
}
