import { findCommunityRecord, hasPublicHistory, moveCommunityRecord, recoverLegacyPublicHistory } from './_lib.js';
import { beginWithdrawal, finishWithdrawals } from './_community-withdrawal.js';
import { ownerAmendment } from './_community-amendment.js';
import { returnSources } from './_community-return-sources.js';
import { MODERATION_REJECT_REASONS, rejectedByAi } from './_community-moderation.js';

export const validRequestKey = value => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value || '');

export async function digestHex(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

// 稳定的投稿 ID 和作者密钥使用独立域。私有请求键由浏览器在首次发送前生成，
// 响应丢失可以用相同密钥取回结果；公开 ID 和服务端保存的摘要都不能当凭据。
export async function submissionIdentity(key, editing = false) {
  const secret = key || Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
  const token = await digestHex('community-owner-v1/' + secret);
  // 修改稿的临时清单不能被新投稿引用。原图最终归在原作品的目录下。
  const hash = key ? await digestHex((editing ? 'community-edit-v1/' : 'community-entry-v1/') + secret) : '';
  const id = key ? [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-') : crypto.randomUUID();
  return { id, token, digest: await digestHex(token) };
}

export async function priorSubmission(env, identity) {
  const found = await findCommunityRecord(env, identity.id);
  return found?.record.ownerDigest === identity.digest;
}

export async function matchesOwnerToken(token, digest) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)
    && Boolean(digest) && await digestHex(token) === digest;
}

export const APPEAL_REASON = '作者请求人工复审';

// AI 自动退回、作者还没请求过人工复审。维护者后来退回的（包括 AI 退回、改判公开后又退回）不算。
export function aiRejected(record, status) {
  return status === 'rejected' && !record.withdrawnAt && !record.appeal && rejectedByAi(record);
}

// 旧稿保留当时的记录。只在作者查看机审退回理由时使用现行的改稿指引。
export function ownerRejectionReason(record) {
  if (rejectedByAi(record) && record.moderation.rejectCode === 'mismatch') return MODERATION_REJECT_REASONS.mismatch;
  return record.publicReason || '';
}

// stage 是审核进度代号（见 _community-moderation.js 的 ownerReviewStage），调用方按当前机审开关算好传进来；
// amendmentMode 是修改审开关，用来算公开稿那份修改的阶段。
// 维护者在后台把它和作者的其它稿合成了一张套图：status 报 merged，带上套图的 ID、标题和一共几篇。
export function ownerReceipt({ record, status }, stage = '', amendmentMode = 'off', imageMode = 'off') {
  const into = !record.withdrawnAt && status === 'deleted' && record.mergedInto?.id ? record.mergedInto : null;
  const state = record.withdrawnAt ? 'withdrawn' : into ? 'merged' : status;
  const category = Array.isArray(record.category) ? (record.category[0] || '') : String(record.category || '');
  const imageCount = Array.isArray(record.images) ? record.images.length : 0;
  return { id: record.id, title: record.title, comment: record.comment, status: state, stage,
    ...(state === 'approved' && record.returnOnly === true && { returnOnly: true }),
    returnSourceIds: returnSources(record),
    ...(into ? { mergedInto: { id: String(into.id), title: String(into.title || ''), count: Number(into.count) || 0 } } : {}),
    category, imageCount, anonymous: Boolean(record.anonymous || record.anonymizedAt),
    ...(state === 'pending' && { previewVersion: Number(record.updatedAt || record.createdAt) || 0 }),
    ...(record.ownerDismissedAt ? { dismissed: true } : {}),
    ...(state === 'withdrawn' && restorable(record) ? { restorable: true } : {}),
    reason: state === 'rejected' ? ownerRejectionReason(record) : '',
    aiRejected: aiRejected(record, state), appealedAt: Number(record.appeal?.at) || 0,
    amendmentId: state === 'approved' ? record.amendment?.id || '' : '',
    amendment: state === 'approved' ? ownerAmendment(record, amendmentMode, imageMode) : null };
}

// 作者请求人工复审：留下机审原结论，机审结论改成转人工，待审列表里排到最前。
export function appealFields(record, now) {
  const moderation = record.moderation || {};
  const reasons = (Array.isArray(moderation.reasons) ? moderation.reasons : []).filter(reason => reason !== APPEAL_REASON);
  return {
    appeal: { at: now, rejectCode: moderation.rejectCode || '', publicReason: record.publicReason || '' },
    moderation: { ...moderation, decision: 'hold', rejectCode: '', appealedAt: now, reasons: [APPEAL_REASON, ...reasons].slice(0, 8) },
  };
}

// 作者撤回的稿能否恢复：撤回前在审核或已公开、没从「我的投稿」移除。退回、下架后再撤回的不能恢复。
export function restorable(record) {
  return Boolean(record.withdrawnAt) && !record.ownerDismissedAt && ['pending', 'approved'].includes(record.previousStatus);
}

// 调用方在一篇或一批权威记录写完后重建公开列表；失败后可用同一凭据重试。
// 已并进套图的稿不单独撤回：要撤回的是那张套图。
export async function withdrawSubmission(env, found) {
  if (found.record.withdrawnAt || (found.status === 'deleted' && found.record.mergedInto)) return found;
  found = await recoverLegacyPublicHistory(env, found);
  const intent = found.status === 'approved' || hasPublicHistory(found.record) ? await beginWithdrawal(env, found) : null;
  try {
    const record = await moveCommunityRecord(env, found, 'deleted', {
      fields: { withdrawnAt: Date.now(), previousStatus: found.status }, rebuild: false,
    });
    return { status: 'deleted', record };
  } catch (error) {
    // 提交结果不明时保留标记，不能把迟到的成功误作未保存。
    if (intent && (error.canonicalNotAttempted || error.status === 409)) await finishWithdrawals(env, [intent]);
    throw error;
  }
}
