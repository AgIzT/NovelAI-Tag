import { json, err, validId, requireStorage, cleanText, LIMITS, findCommunityRecord, moveCommunityRecord,
  hasPublicHistory, rebuildCommunityAfterWrite, recoverLegacyPublicHistory } from '../_lib.js';
import { notifyCommunitySubmission, queueCommunityNotification } from '../_community-notify.js';
import { aiRejected, appealFields, matchesOwnerToken, ownerReceipt, withdrawSubmission } from '../_community-owner.js';
import { currentModerationMode, ownerReviewStage } from '../_community-moderation.js';
import { submissionOwner, submissionSession } from '../_account-submissions.js';
import { sessionHeaders } from '../_account.js';
import { countPending } from '../_store.js';
import { reservePendingSlot, releasePendingSlot } from '../_submission_guards.js';

export async function onRequestPost(context) {
  const { request, env } = context;
  const unavailable = requireStorage(env);
  if (unavailable) return unavailable;
  const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') || '')?.[1];
  let body;
  try { body = await request.json(); } catch { return err('请求格式无效'); }
  if (typeof body?.id !== 'string' || !validId(body.id)) return err('投稿凭据无效', 403);
  try {
    const session = token ? null : await submissionSession(env, request);
    if (!token && !session) return err('缺少本次投稿的管理凭据', 403);
    let found = await findCommunityRecord(env, body.id);
    let account = session;
    if (!found || !await matchesOwnerToken(token, found.record.ownerDigest)) {
      if (token) account = await submissionSession(env, request);
      if (!account || !found || await submissionOwner(env, body.id) !== account.userId) return err('投稿凭据无效', 403);
    }
    const receipt = async item => json({ ok: true, ...ownerReceipt(item, await ownerReviewStage(item, await currentModerationMode(env))) },
      200, sessionHeaders(account));
    if (body.action === 'status') return receipt(found);
    if (!['edit', 'withdraw', 'appeal'].includes(body.action)) return err('未知投稿操作');
    if (body.action === 'appeal') return appeal(context, found, receipt);
    if (body.action === 'withdraw') {
      found = await withdrawSubmission(env, found);
      // 写权威记录成功、更新公开列表失败后，重复撤回只需再同步列表。
      await rebuildCommunityAfterWrite(env);
      return receipt(found);
    }
    found = await recoverLegacyPublicHistory(env, found);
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
      const count = await countPending(env, 'community', LIMITS.pendingMax);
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
      context.waitUntil(notifyCommunitySubmission(env, saved));
    }
    return receipt({ status: 'pending', record: saved });
  } catch (error) {
    if (error.publicSyncFailed) return err(error.message, error.status);
    return err(error.status === 409 ? '审核状态刚刚变化，刷新后重试' : '暂时未能确认结果，刷新后重试', error.status || 503);
  }
}

// AI 自动退回的稿，作者可以请求一次人工复审：回到待审，交给维护者。
async function appeal(context, found, receipt) {
  const { env } = context;
  if (found.record.withdrawnAt || found.status !== 'rejected') {
    if (found.record.appeal) return err('这篇已经请求过人工复审', 409);
    return err('只有 AI 审核退回的投稿可以请求人工复审', 409);
  }
  if (found.record.appeal) return err('这篇已经请求过人工复审', 409);
  if (!aiRejected(found.record, found.status)) return err('只有 AI 审核退回的投稿可以请求人工复审', 409);
  const count = await countPending(env, 'community', LIMITS.pendingMax);
  if (count >= LIMITS.pendingMax) return err('待审队列已满，稍后再试', 429);
  const slot = await reservePendingSlot(env, { queue: 'community', pendingCount: count, max: LIMITS.pendingMax });
  if (slot && !slot.reserved) return err('待审队列已满，稍后再试', 429);
  let saved;
  try {
    saved = await moveCommunityRecord(env, found, 'pending', { fields: appealFields(found.record, Date.now()), rebuild: false });
  } catch (error) {
    if (error.status === 409 || error.canonicalNotAttempted) await releasePendingSlot(env, { queue: 'community', id: slot?.id });
    throw error;
  }
  if (typeof context.waitUntil === 'function') context.waitUntil(queueCommunityNotification(env, saved, 'appeal'));
  return receipt({ status: 'pending', record: saved });
}
