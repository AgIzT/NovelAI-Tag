'use strict';

import { json } from '../../../_lib.js';
import { sessionHeaders } from '../../../_account.js';
import { listSnapshots } from '../../../_sync.js';
import { serverError, syncRequest } from '../../../_sync_http.js';

// 云端历史：最近 7 天里每天第一次同步前留下的那一份，新的在前。
export async function onRequestGet(context) {
  const checked = await syncRequest(context, { write: false });
  if (checked.response) return checked.response;
  try {
    const snapshots = await listSnapshots(context.env, checked.session.userId, checked.now);
    return json({ ok: true, snapshots }, 200, sessionHeaders(checked.session));
  } catch (error) {
    return serverError('favorites snapshot list failed', error);
  }
}
