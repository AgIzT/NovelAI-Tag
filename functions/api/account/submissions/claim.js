import { accountDeleting, accountDeletionMode, accountsReady, crossOrigin, fail, isSameOriginWrite, readJsonBody, readSession,
  serverError, sessionHeaders, signedOut, unavailable } from '../../../_account.js';
import { linkSubmissions } from '../../../_account-submissions.js';
import { matchesOwnerToken } from '../../../_community-owner.js';
import { findCommunityRecord, json, requireStorage, validId } from '../../../_lib.js';
import { readSubmissionPage, requireWritable } from '../../../_store.js';

export async function onRequestPost({ env, request }) {
  if (!accountsReady(env)) return unavailable();
  if (!isSameOriginWrite(request)) return crossOrigin();
  const body = await readJsonBody(request, 12 * 1024);
  if (body.response) return body.response;
  const { items, expectedUserId } = body.data;
  if (!Array.isArray(items) || !items.length || items.length > 50) return fail(400, 'BAD_REQUEST', '每次可认领 1 至 50 篇投稿');
  try {
    const session = await readSession(env, request);
    if (!session) return signedOut();
    if (expectedUserId !== undefined && expectedUserId !== session.userId) {
      return fail(409, 'ACCOUNT_CHANGED', '登录账号已变更，确认账号后重新认领');
    }
    if (await accountDeletionMode(env, session.userId)) return accountDeleting();
    const unavailableStorage = requireStorage(env);
    if (unavailableStorage) return unavailableStorage;
    const checked = [];
    const digests = new Map();
    const candidates = [...new Set(items.filter(item => typeof item?.id === 'string' && validId(item.id)
      && typeof item.ownerToken === 'string' && /^[a-f0-9]{64}$/.test(item.ownerToken)).map(item => item.id))];
    const batch = await readSubmissionPage(env, candidates);
    if (batch) batch.forEach((found, index) => digests.set(candidates[index], found?.record.ownerDigest));
    else for (const id of candidates) digests.set(id, (await findCommunityRecord(env, id))?.record.ownerDigest);
    for (const item of items) {
      const id = typeof item?.id === 'string' ? item.id : '';
      const valid = await matchesOwnerToken(item?.ownerToken, digests.get(id));
      checked.push({ id, valid });
    }
    const ids = [...new Set(checked.filter(row => row.valid).map(row => row.id))];
    if (candidates.length) await requireWritable(env, batch ? 'd1' : 'r2');
    const owners = await linkSubmissions(env, ids, session.userId, 'claim');
    if (ids.some(id => !owners.has(id))) {
      if (await accountDeletionMode(env, session.userId)) return accountDeleting();
      return fail(409, 'SUBMISSION_CHANGED', '未能关联该投稿，刷新后重试');
    }
    const results = checked.map(({ id, valid }) => ({ id,
      status: !valid ? 'invalid' : owners.get(id) === session.userId ? 'linked' : 'other_account' }));
    return json({ ok: true, results }, 200, sessionHeaders(session));
  } catch (error) {
    return serverError('account submission claim failed', error);
  }
}
