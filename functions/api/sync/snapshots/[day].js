'use strict';

import { json } from '../../../_lib.js';
import { readSnapshot } from '../../../_sync.js';
import { fail, serverError, syncRequest } from '../../../_sync_http.js';

// 取某一天的云端历史，返回收藏库形状的 JSON，交给现有的恢复预览（合并 / 覆盖）。
export async function onRequestGet(context) {
  const checked = await syncRequest(context, { write: false });
  if (checked.response) return checked.response;
  try {
    const day = String(context.params && context.params.day || '');
    const library = await readSnapshot(context.env, checked.session.userId, day, checked.now);
    if (!library) return fail(404, 'NOT_FOUND', '这一天没有云端历史');
    return json({ ok: true, userId: checked.session.userId, day, library });
  } catch (error) {
    return serverError('favorites snapshot read failed', error);
  }
}
