import { findCommunityRecord, moveCommunityRecord, recoverLegacyPublicHistory } from './_lib.js';

export const validRequestKey = value => /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value || '');

export async function digestHex(value) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
}

// 稳定的投稿 ID 和作者密钥使用独立域。私有请求键由浏览器在首次发送前生成，
// 响应丢失可以用相同密钥取回结果；公开 ID 和服务端保存的摘要都不能当凭据。
export async function submissionIdentity(key) {
  const secret = key || Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
  const token = await digestHex('community-owner-v1/' + secret);
  const hash = key ? await digestHex('community-entry-v1/' + secret) : '';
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

export function ownerReceipt({ record, status }) {
  const state = record.withdrawnAt ? 'withdrawn' : status;
  return { id: record.id, title: record.title, comment: record.comment, status: state,
    reason: state === 'rejected' ? record.publicReason || '' : '' };
}

// 调用方在一篇或一批权威记录写完后重建公开列表；失败后可用同一凭据重试。
export async function withdrawSubmission(env, found) {
  if (found.record.withdrawnAt) return found;
  found = await recoverLegacyPublicHistory(env, found);
  const record = await moveCommunityRecord(env, found, 'deleted', {
    fields: { withdrawnAt: Date.now(), previousStatus: found.status }, rebuild: false,
  });
  return { status: 'deleted', record };
}
