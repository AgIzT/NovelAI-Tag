import { json, err, validId, requireStorage, cleanText, LIMITS, findCommunityRecord, moveCommunityRecord,
  hasPublicHistory, rebuildCommunityAfterWrite, recoverLegacyPublicHistory } from '../_lib.js';
import { queueCommunityNotification } from '../_community-notify.js';
import { digestHex } from '../_community-owner.js';
import { countPendingRecords } from '../_record-store.js';
import { reservePendingSlot, releasePendingSlot } from '../_submission_guards.js';

function receipt(found) {
  const record = found.record;
  const status = record.withdrawnAt ? 'withdrawn' : found.status;
  return json({ ok: true, id: record.id, title: record.title, comment: record.comment, status,
    reason: status === 'rejected' ? record.publicReason || '' : '' });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const unavailable = requireStorage(env);
  if (unavailable) return unavailable;
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '')?.[1];
  if (!token) return err('缺少本次投稿的管理凭据', 403);
  let body;
  try { body = await request.json(); } catch { return err('请求格式无效'); }
  if (!validId(String(body?.id || ''))) return err('投稿凭据无效', 403);
  try {
    let found = await findCommunityRecord(env, body.id);
    if (!found || await digestHex(token) !== found.record.ownerDigest) return err('投稿凭据无效', 403);
    if (body.action === 'status') return receipt(found);
    if (body.action !== 'edit' && body.action !== 'withdraw') return err('未知投稿操作');
    found = await recoverLegacyPublicHistory(env, found);
    if (body.action === 'withdraw') {
      if (!found.record.withdrawnAt) {
        const saved = await moveCommunityRecord(env, found, 'deleted', {
          fields: { withdrawnAt: Date.now(), previousStatus: found.status }, rebuild: false,
        });
        found.status = 'deleted';
        found.record = saved;
      }
      // 写权威记录成功、更新公开列表失败后，重复撤回只需再同步列表。
      await rebuildCommunityAfterWrite(env);
      return receipt(found);
    }
    if (found.record.withdrawnAt || !['approved', 'pending'].includes(found.status)) {
      if (hasPublicHistory(found.record)) await rebuildCommunityAfterWrite(env);
      return err('此状态不支持修改说明', 409);
    }
    if (typeof body.comment !== 'string' || body.comment.trim().length > LIMITS.comment) return err('说明过长或格式无效');
    const comment = cleanText(body.comment, LIMITS.comment);
    if (comment === found.record.comment) {
      if (found.status === 'pending' && hasPublicHistory(found.record)) await rebuildCommunityAfterWrite(env);
      return receipt(found);
    }
    let slot;
    if (found.status === 'approved') {
      const count = await countPendingRecords(env.STRINGS_BUCKET, 'community', LIMITS.pendingMax);
      if (count >= LIMITS.pendingMax) return err('待审队列已满，稍后再试', 429);
      slot = await reservePendingSlot(env, { queue: 'community', pendingCount: count, max: LIMITS.pendingMax });
      if (slot && !slot.reserved) return err('待审队列已满，稍后再试', 429);
    }
    let saved;
    try {
      saved = await moveCommunityRecord(env, found, 'pending', { fields: { comment }, rebuild: false });
    } catch (error) {
      if (error.status === 409 || error.canonicalNotAttempted) await releasePendingSlot(env, { queue: 'community', id: slot?.id });
      throw error;
    }
    if (hasPublicHistory(saved)) await rebuildCommunityAfterWrite(env);
    if (found.status === 'approved' && typeof context.waitUntil === 'function') {
      context.waitUntil(queueCommunityNotification(env, saved));
    }
    return receipt({ status: 'pending', record: saved });
  } catch (error) {
    if (error.publicSyncFailed) return err(error.message, error.status);
    return err(error.status === 409 ? '审核状态刚刚变化，刷新后重试' : '暂时未能确认结果，刷新后重试', error.status || 503);
  }
}
