'use strict';

import { json } from '../../_lib.js';
import { SYNC_LIMITS, applyPush, validateOp } from '../../_sync.js';
import { fail, resyncResponse, serverError, syncRequest, syncSignedOut } from '../../_sync_http.js';

// 上传本机改动：{ generation, ops: [...] }，一次最多 200 条，按顺序执行。
// 409 RESYNC：先整份拉取再重算改动；409 RETRY：另一台设备同时在上传，先拉取再重试。
export async function onRequestPost(context) {
  const checked = await syncRequest(context, { maxBytes: SYNC_LIMITS.maxBodyBytes, limit: true });
  if (checked.response) return checked.response;
  const { session, data, now } = checked;
  const generation = data.generation;
  if (!Number.isSafeInteger(generation) || generation < 1) return fail(400, 'BAD_REQUEST', '请求内容格式无效');
  if (!Array.isArray(data.ops) || !data.ops.length || data.ops.length > SYNC_LIMITS.maxOps) {
    return fail(400, 'BAD_REQUEST', `一次最多上传 ${SYNC_LIMITS.maxOps} 条改动`);
  }
  const ops = [];
  for (let index = 0; index < data.ops.length; index += 1) {
    const op = validateOp(data.ops[index]);
    if (!op) return json({ ok: false, code: 'BAD_OP', error: '改动格式无效', index }, 400);
    ops.push(op);
  }
  try {
    const result = await applyPush(context.env, session.userId, { generation, ops }, now);
    if (result.inactive) return syncSignedOut();
    if (result.resync) return resyncResponse();
    if (result.retry) return fail(409, 'RETRY', '另一台设备正在同步，稍后重试');
    return json({ ok: true, userId: session.userId, generation: result.generation, seq: result.seq, results: result.results });
  } catch (error) {
    return serverError('favorites sync push failed', error);
  }
}
