import { accountSubmission } from '../../_account-submissions.js';
import { attachWorkStats } from '../../_work-stats.js';
import { currentModerationMode } from '../../_community-moderation.js';
import { amendmentMode } from '../../_community-amendment.js';
import { nsfwZoneEnabled } from '../../_community-hub.js';
import { accountsReady, fail, readSession, serverError, signedOut, unavailable } from '../../_account.js';
import { findCommunityRecord, json, requireStorage, validId } from '../../_lib.js';

const PAGE_SIZE = 20;

export async function onRequestGet({ env, request }) {
  if (!accountsReady(env)) return unavailable();
  try {
    const session = await readSession(env, request, Date.now(), { renew: false });
    if (!session) return signedOut();
    const cursor = new URL(request.url).searchParams.get('cursor');
    const [time, id, ...rest] = cursor?.split('.') || [];
    if (cursor !== null && (rest.length || !/^\d{1,15}$/.test(time) || !id || !validId(id))) {
      return fail(400, 'BAD_REQUEST', '投稿列表游标无效，重新打开我的投稿');
    }
    const after = cursor ? 'AND (linked_at, submission_id) < (?, ?)' : '';
    const { results } = await env.USER_DB.prepare(`
      SELECT submission_id, linked_at FROM submission_owners WHERE user_id = ? AND (catalog IS NULL OR catalog = ?) ${after}
      ORDER BY linked_at DESC, submission_id DESC LIMIT ?
    `).bind(session.userId, env.ACCOUNT_SUBMISSION_CATALOG || null, ...(cursor ? [Number(time), id] : []), PAGE_SIZE + 1).all();
    const storageFailure = results.length && requireStorage(env);
    if (storageFailure) return storageFailure;
    const page = results.slice(0, PAGE_SIZE);
    const records = await Promise.all(page.map(row => findCommunityRecord(env, row.submission_id)));
    const last = page.at(-1);
    const nextCursor = results.length > PAGE_SIZE ? `${last.linked_at}.${last.submission_id}` : null;
    const [mode, amendment, nsfwZone] = records.some(Boolean)
      ? await Promise.all([currentModerationMode(env), amendmentMode(env), nsfwZoneEnabled(env)]) : ['off', 'off', false];
    // 作者移除的已撤回稿和永久删除的稿一样不再列出。
    const submissions = await Promise.all(records.filter(found => found && !found.record.ownerDismissedAt)
      .map(found => accountSubmission(env, found, mode, amendment, nsfwZone)));
    await attachWorkStats(env, submissions);
    return json({ ok: true, userId: session.userId, submissions, nextCursor });
  } catch (error) {
    return serverError('account submissions list failed', error);
  }
}
