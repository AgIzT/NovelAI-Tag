'use strict';

import { json, err, requireAdmin, validId, cleanLine } from '../../_lib.js';
import { readRecord, writeRecord, cleanupTombstone, deleteLegacyCopies, requireWritable } from '../../_store.js';
import { syncPublicFeedback, findFeedback, FEEDBACK_STATUSES } from '../../_feedback.js';
import { logOp } from '../../_admin-ops.js';

const STATUSES = new Set(['pending', 'resolved', 'ignored']);

export async function onRequestPost(context) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const { request, env } = context;
  if (!env.STRINGS_BUCKET) return err('服务端未绑定存储桶 STRINGS_BUCKET', 503);

  let body;
  try { body = await request.json(); } catch { return err('请求格式错误'); }
  const id = String(body?.id || '');
  const status = cleanLine(body?.status, 20);
  if (!validId(id)) return err('无效的反馈 id');
  if (!STATUSES.has(status)) return err('反馈状态无效');

  let excerpt = '';
  try {
    // 墓碑重试无需再写正文，清理旧副本前单独挡住维护状态。
    await requireWritable(env);
    let found = await readRecord(env, 'feedback', id);
    if (found?.deleted) await cleanupTombstone(env, 'feedback', found);
    if (!found?.deleted) {
      found = await findFeedback(env, id, status);
      if (!found) return err('这条反馈不存在或状态已变化，点「刷新反馈」重新加载', 404);
      excerpt = cleanLine(found.record?.description, 20);
      found = await writeRecord(env, 'feedback', id, found, { status: found.status, deleted: true });
    }
    await syncPublicFeedback(env, { removeIds: [id] });
    await deleteLegacyCopies(env, 'feedback', found, FEEDBACK_STATUSES);
  } catch (error) { return err(error.message || '反馈清理失败，请重试删除', error.status || 503); }
  console.log(JSON.stringify({
    event: 'feedback_deleted',
    feedbackId: id,
    status,
  }));
  await logOp(env, { action: 'feedback-delete', target: id, summary: excerpt ? `永久删除反馈「${excerpt}」` : '永久删除反馈' });
  return json({ ok: true, id, status });
}
