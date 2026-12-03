'use strict';

import { json } from '../../_lib.js';
import { readChanges } from '../../_sync.js';
import { fail, resyncResponse, serverError, syncRequest, syncSignedOut } from '../../_sync_http.js';

// 拉取 since 之后的云端变化：{ since, generation }。since 为 0 表示整份拉取。
// 返回的三组行各自按 seq 排序，设备要合在一起按 seq 依次应用；more 为 true 时用 cursor 接着拉。
export async function onRequestPost(context) {
  const checked = await syncRequest(context);
  if (checked.response) return checked.response;
  const { session, data, now } = checked;
  const since = data.since;
  const generation = data.generation == null ? 0 : data.generation;
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(generation) || generation < 0) {
    return fail(400, 'BAD_REQUEST', '请求内容格式无效');
  }
  try {
    const changes = await readChanges(context.env, session.userId, { since, generation }, now);
    if (changes.inactive) return syncSignedOut();
    if (changes.resync) return resyncResponse(changes.generation);
    return json({ ok: true, userId: session.userId, ...changes });
  } catch (error) {
    return serverError('favorites sync pull failed', error);
  }
}
