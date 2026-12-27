'use strict';

import { json, err, requireAdmin, validId, cleanLine, cleanText } from '../../_lib.js';
import { readRecord, writeRecord, requireWritable } from '../../_store.js';
import {
  FEEDBACK_REPLY_LIMIT,
  defaultFeedbackProgressStatus,
  feedbackStatusForProgress,
  findFeedback,
  normalizeFeedbackProgressStatus,
  normalizeFeedbackStatus,
  sanitizeAdminFeedbackRecord,
  syncPublicFeedback,
} from '../../_feedback.js';

const LEGACY_ACTION_STATUS = Object.freeze({
  resolve: 'resolved',
  ignore: 'ignored',
});

export async function onRequestPost(context) {
  try { return await updateFeedback(context); }
  catch (error) { return err(error.message || '反馈更新失败', error.status || 503); }
}

async function updateFeedback(context) {
  const denied = await requireAdmin(context);
  if (denied) return denied;
  const { request, env } = context;
  if (!env.STRINGS_BUCKET) return err('服务端未绑定存储桶 STRINGS_BUCKET', 503);
  // 同结果重试会跳过 writeRecord，直接修复公开投影，也必须遵守停写。
  await requireWritable(env);

  let body;
  try { body = await request.json(); } catch { return err('请求格式错误'); }
  const id = String(body?.id || '');
  const action = cleanLine(body?.action, 20);
  if (!validId(id)) return err('无效的反馈 id');
  if (action && action !== 'update' && !LEGACY_ACTION_STATUS[action]) return err('未知反馈操作');

  const sourceStatusRaw = cleanLine(body?.sourceStatus, 20);
  const sourceStatus = sourceStatusRaw ? normalizeFeedbackStatus(sourceStatusRaw) : '';
  if (sourceStatusRaw && !sourceStatus) return err('反馈来源状态无效');

  const targetStatusRaw = cleanLine(body?.targetStatus, 20);
  const requestedTargetStatus = targetStatusRaw ? normalizeFeedbackStatus(targetStatusRaw) : '';
  if (targetStatusRaw && !requestedTargetStatus) return err('反馈目标状态无效');
  const legacyTargetStatus = LEGACY_ACTION_STATUS[action] || '';
  if (requestedTargetStatus && legacyTargetStatus && requestedTargetStatus !== legacyTargetStatus) {
    return err('旧操作与目标状态冲突');
  }
  const requestedBucketStatus = requestedTargetStatus || legacyTargetStatus;

  const progressStatusRaw = cleanLine(body?.progressStatus, 30);
  const requestedProgressStatus = progressStatusRaw
    ? normalizeFeedbackProgressStatus(progressStatusRaw)
    : '';
  if (progressStatusRaw && !requestedProgressStatus) return err('反馈展示进度无效');

  const found = await findFeedback(env, id, sourceStatus);
  if (!found) {
    if (await readRecord(env, 'feedback', id)) {
      // 状态迁移后重试可能仍带旧 sourceStatus；只修投影，不执行旧回复/公开设置。
      await syncPublicFeedback(env, { removeIds: [id] });
      return err('反馈状态已变化，公开列表已同步；请刷新反馈后重试', 409);
    }
    return err('这条反馈不存在或状态已变化，点「刷新反馈」重新加载', 404);
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const record = found.record;
  const currentItem = sanitizeAdminFeedbackRecord(record, found.status);
  const currentProgressStatus = currentItem.progressStatus;
  let progressStatus = requestedProgressStatus;
  if (!progressStatus) {
    if (!requestedBucketStatus || requestedBucketStatus === found.status) {
      progressStatus = currentProgressStatus;
    } else if (requestedBucketStatus === 'resolved') {
      progressStatus = 'completed';
    } else if (requestedBucketStatus === 'ignored') {
      progressStatus = 'declined';
    } else {
      progressStatus = 'accepted';
    }
  }
  progressStatus = normalizeFeedbackProgressStatus(
    progressStatus,
    defaultFeedbackProgressStatus(found.status),
  );
  const targetStatus = feedbackStatusForProgress(progressStatus);
  if (!targetStatus) return err('反馈展示进度无效');
  if (requestedProgressStatus && requestedBucketStatus && requestedBucketStatus !== targetStatus) {
    return err('展示进度与后台归档状态冲突');
  }

  const hasReply = Object.prototype.hasOwnProperty.call(body || {}, 'adminReply')
    || Object.prototype.hasOwnProperty.call(body || {}, 'reply');
  const currentReply = cleanText(record.adminReply, FEEDBACK_REPLY_LIMIT);
  let adminReply = currentReply;
  if (hasReply) {
    const rawReply = cleanText(body.adminReply ?? body.reply, FEEDBACK_REPLY_LIMIT + 1);
    if (rawReply.length > FEEDBACK_REPLY_LIMIT) {
      return err(`回复最多 ${FEEDBACK_REPLY_LIMIT} 个字`);
    }
    adminReply = rawReply;
  }

  const hasPublicVisible = Object.prototype.hasOwnProperty.call(body || {}, 'publicVisible');
  if (hasPublicVisible && typeof body.publicVisible !== 'boolean') {
    return err('公开展示设置无效');
  }
  const currentPublicVisible = record.publicVisible === true;
  const publicVisible = hasPublicVisible ? body.publicVisible === true : currentPublicVisible;

  const statusChanged = found.status !== targetStatus;
  const progressChanged = currentProgressStatus !== progressStatus;
  const replyChanged = currentReply !== adminReply;
  const publicVisibleChanged = currentPublicVisible !== publicVisible;
  // 老审核页没有版本字段。新后台用管理端专有版本区分同组的多次保存，旧记录从空版本开始。
  if (body.expectedEditVersion !== undefined && body.expectedEditVersion !== currentItem.editVersion) {
    if (statusChanged || progressChanged || replyChanged || publicVisibleChanged) {
      return json({ ok: false, code: 'FEEDBACK_CHANGED', error: '这条反馈已经更新，请核对两份回复。', item: currentItem }, 409);
    }
    // 先前的写入已经成功，仅回执或公开列表更新失败。不要为同一结果再写一个版本。
    await syncPublicFeedback(env, { upsertRecord: { id } });
    return json({ ok: true, id, action: action || 'update', status: targetStatus, previousStatus: found.status,
      progressStatus, previousProgressStatus: currentProgressStatus, item: currentItem });
  }
  const nextRecord = {
    ...record,
    editVersion: crypto.randomUUID(),
    status: targetStatus,
    statusUpdatedAt: statusChanged
      ? nowMs
      : Number(record.statusUpdatedAt || record.handledAt || record.createdAt || nowMs),
    statusUpdatedAtIso: statusChanged
      ? nowIso
      : String(record.statusUpdatedAtIso || record.handledAtIso || ''),
    progressStatus,
    progressStatusUpdatedAt: progressChanged
      ? nowMs
      : Number(currentItem.progressStatusUpdatedAt || record.createdAt || nowMs),
    progressStatusUpdatedAtIso: progressChanged
      ? nowIso
      : String(currentItem.progressStatusUpdatedAtIso || record.receivedAt || ''),
    adminReply,
    replyUpdatedAt: replyChanged ? nowMs : Number(record.replyUpdatedAt || 0),
    replyUpdatedAtIso: replyChanged ? nowIso : String(record.replyUpdatedAtIso || ''),
    publicVisible,
    publicVisibleUpdatedAt: publicVisibleChanged
      ? nowMs
      : Number(record.publicVisibleUpdatedAt || 0),
    publicVisibleUpdatedAtIso: publicVisibleChanged
      ? nowIso
      : String(record.publicVisibleUpdatedAtIso || ''),
  };
  if (progressChanged) nextRecord.previousProgressStatus = currentProgressStatus;
  if (statusChanged) {
    nextRecord.previousStatus = found.status;
    nextRecord.handledAction = targetStatus === 'resolved'
      ? 'resolve'
      : targetStatus === 'ignored'
        ? 'ignore'
        : 'reopen';
    if (targetStatus === 'pending') {
      nextRecord.handledAt = 0;
      nextRecord.handledAtIso = '';
    } else {
      nextRecord.handledAt = nowMs;
      nextRecord.handledAtIso = nowIso;
    }
  }

  await writeRecord(env, 'feedback', id, found, { status: targetStatus, record: nextRecord });
  // 即使已撤回/原本私密也刷新，修复先前投影失败；调用者只提供 ID。
  await syncPublicFeedback(env, { upsertRecord: { id } });
  return json({
    ok: true,
    id,
    action: action || 'update',
    status: targetStatus,
    previousStatus: found.status,
    progressStatus,
    previousProgressStatus: currentProgressStatus,
    item: sanitizeAdminFeedbackRecord(nextRecord, targetStatus),
  });
}
