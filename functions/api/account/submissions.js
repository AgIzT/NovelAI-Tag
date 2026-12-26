import { accountSubmission, attachOwnerBylines } from '../../_account-submissions.js';
import { attachWorkStats } from '../../_work-stats.js';
import { currentModerationMode } from '../../_community-moderation.js';
import { amendmentMode } from '../../_community-amendment.js';
import { nsfwZoneEnabled } from '../../_community-hub.js';
import { accountsReady, fail, readSession, serverError, signedOut, unavailable } from '../../_account.js';
import { findCommunityRecord, json, normalizeCommunityRecord, rebuildCommunityAfterWrite, requireStorage, validId } from '../../_lib.js';
import { repairOwnerWithdrawals } from '../../_community-withdrawal.js';
import { readSubmissionPage } from '../../_store.js';

const PAGE_SIZE = 20;

export async function onRequestGet({ env, request }) {
  if (!accountsReady(env)) return unavailable();
  try {
    const session = await readSession(env, request, Date.now(), { renew: false });
    if (!session) return signedOut();
    const query = new URL(request.url).searchParams;
    const cursor = query.get('cursor');
    const [time, id, ...rest] = cursor?.split('.') || [];
    if (cursor !== null && (rest.length || !/^\d{1,15}$/.test(time) || !id || !validId(id))) {
      return fail(400, 'BAD_REQUEST', '投稿列表游标无效，重新打开我的投稿');
    }
    const after = cursor ? 'AND (linked_at, submission_id) < (?, ?)' : '';
    const { results } = await env.USER_DB.prepare(`
      SELECT submission_id, linked_at FROM submission_owners WHERE user_id = ? AND (catalog IS NULL OR catalog = ?) ${after}
      ORDER BY linked_at DESC, submission_id DESC LIMIT ?
    `).bind(session.userId, env.ACCOUNT_SUBMISSION_CATALOG || null, ...(cursor ? [Number(time), id] : []), PAGE_SIZE + 1).all();
    const page = results.slice(0, PAGE_SIZE);
    const last = page.at(-1);
    const nextCursor = results.length > PAGE_SIZE ? `${last.linked_at}.${last.submission_id}` : null;
    // 角标只需要已关联 ID，包括已从账号列表移除的稿，避免把旧凭据误报成待认领。
    if (query.get('keys') === '1') {
      return json({ ok: true, userId: session.userId, submissions: page.map(row => ({ id: row.submission_id })), nextCursor });
    }
    const storageFailure = results.length && requireStorage(env);
    if (storageFailure) return storageFailure;
    const ids = page.map(row => row.submission_id).filter(validId);
    const batch = await readSubmissionPage(env, ids);
    const records = batch ? batch.map(found => found && { ...found, record: normalizeCommunityRecord(found.record, found.status) })
      : await Promise.all(ids.map(id => findCommunityRecord(env, id)));
    const [mode, amendment, nsfwZone] = records.some(Boolean)
      ? await Promise.all([currentModerationMode(env), amendmentMode(env), nsfwZoneEnabled(env)]) : ['off', 'off', false];
    // 作者移除的已撤回稿和永久删除的稿一样不再列出。
    const visible = records.filter(found => found && !found.record.ownerDismissedAt);
    const submissions = await Promise.all(visible.map(found => accountSubmission(env, found, mode, amendment, nsfwZone)));
    const projection = visible.map(found => found.record);
    const [pending] = await Promise.all([repairOwnerWithdrawals(env, projection, rebuildCommunityAfterWrite),
      attachWorkStats(env, submissions), attachOwnerBylines(env, projection, submissions)]);
    for (const row of submissions) if (pending.has(row.id)) row.publicSyncPending = true;
    return json({ ok: true, userId: session.userId, submissions, nextCursor });
  } catch (error) {
    return serverError('account submissions list failed', error);
  }
}
