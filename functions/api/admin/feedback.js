'use strict';

import { json, err, requireAdmin, cleanLine, validId } from '../../_lib.js';
import {
  normalizeFeedbackStatus, findFeedback, sanitizeAdminFeedbackRecord, readLegacyFeedbackProjection,
} from '../../_feedback.js';
import { storeMode } from '../../_store.js';
import { adminFeedbackList } from '../../_feedback-list.js';

export async function onRequestGet(context) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const { request, env } = context;
  if (!env.STRINGS_BUCKET) return err('服务端未绑定存储桶 STRINGS_BUCKET', 503);

  const url = new URL(request.url);
  // 回执中断时按 ID 核对，进度可能已经跨组。D1 公开页直接查权威记录，R2 另有公开快照。
  if (url.searchParams.has('id')) {
    const id = url.searchParams.get('id');
    if (!validId(id)) return err('无效的反馈 id');
    try {
      const found = await findFeedback(env, id);
      if (!found) return err('这条反馈不存在或已删除', 404);
      const item = sanitizeAdminFeedbackRecord(found.record, found.status);
      let publicSynced = await storeMode(env) === 'd1';
      if (!publicSynced) {
        const entry = (await readLegacyFeedbackProjection(env)).items.find(one => one.id === id);
        publicSynced = item.publicVisible
          ? entry?.progressStatus === item.progressStatus && entry.adminReply === item.adminReply
          : !entry;
      }
      return json({ ok: true, item, publicSynced });
    } catch { return err('暂时无法核对这条反馈，请稍后刷新重试', 503); }
  }
  const status = cleanLine(url.searchParams.get('status'), 20) || 'pending';
  if (!normalizeFeedbackStatus(status)) return err('反馈状态无效');

  try {
    const result = await adminFeedbackList(env, status, { cursor: url.searchParams.get('cursor') || '' });
    return json({ ok: true, status, ...result }, result.indexing ? 202 : 200);
  } catch (error) {
    if (error?.indexing) return json({ ok: true, status, items: [], indexing: true, remaining: 1 }, 202);
    if (error?.resetPagination) return json({ ok: false, error: error.message, resetPagination: true }, 409);
    if (error?.status === 400) return err(error.message, 400);
    return err('反馈列表暂时无法完整加载，请稍后刷新重试', 503);
  }
}
