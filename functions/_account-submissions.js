import { accountsReady, isSameOriginWrite, readSession } from './_account.js';
import { safeForActivity } from './_community-hub.js';
import { ownerReceipt, withdrawSubmission } from './_community-owner.js';
import { findCommunityRecord, hasPublicHistory, imageUrl, normalizeImageFile, rebuildCommunityAfterWrite, recoverLegacyPublicHistory,
  writeCommunityRecord } from './_lib.js';

export async function submissionSession(env, request) {
  return accountsReady(env) && isSameOriginWrite(request) ? readSession(env, request) : null;
}

export async function submissionOwner(env, id) {
  return env.USER_DB.prepare('SELECT user_id FROM submission_owners WHERE submission_id = ?')
    .bind(id).first('user_id');
}

// 在同一事务检查归属。注销可能在读会话后完成，所以插入还要检查用户存在。
export async function linkSubmissions(env, ids, userId, via) {
  if (!ids.length) return new Map();
  const db = env.USER_DB;
  const placeholders = ids.map(() => '?').join(', ');
  const results = await db.batch([
    db.prepare(`
      WITH links(id) AS (VALUES ${ids.map(() => '(?)').join(', ')})
      INSERT INTO submission_owners (submission_id, user_id, linked_at, via)
      SELECT links.id, users.id, ?, ? FROM links, users WHERE users.id = ?
      ON CONFLICT (submission_id) DO NOTHING
    `).bind(...ids, Date.now(), via, userId),
    db.prepare(`SELECT submission_id, user_id FROM submission_owners WHERE submission_id IN (${placeholders})`).bind(...ids),
  ]);
  return new Map(results.at(-1).results.map(row => [row.submission_id, row.user_id]));
}

export function accountSubmission(env, found) {
  const receipt = ownerReceipt(found);
  const record = found.record;
  const cover = record.images[record.coverIndex];
  const nsfw = !safeForActivity(record);
  const showCover = !nsfw && ['pending', 'approved'].includes(receipt.status) && cover;
  return { ...receipt, createdAt: record.createdAt, nsfw,
    thumbnail: showCover ? (cover.key ? imageUrl(env, cover.key) : normalizeImageFile(cover.file)) : '' };
}

// 注销时不撤回：清掉署名和主页链接，稿件留在原状态。已撤回的稿子不再改。
// 返回 true 表示公开列表里可能有它，需要重建。
export async function anonymizeSubmission(env, found, now = Date.now()) {
  if (found.record.withdrawnAt || (!found.record.submitter && !found.record.authorUrl)) return false;
  found = await recoverLegacyPublicHistory(env, found);
  await writeCommunityRecord(env, found.status,
    { ...found.record, submitter: '', authorUrl: '', anonymizedAt: now, updatedAt: now }, found);
  return found.status === 'approved' || hasPublicHistory(found.record);
}

// 注销前逐批处理账号下的投稿：mode 为 withdraw 撤回，anonymize 转匿名。
// 公开列表同步成功后游标才前进。遇到 R2 故障时保留账号和全部关联供重试。
export async function settleAccountBatch(env, userId, afterId, mode) {
  const { results } = await env.USER_DB.prepare(
    'SELECT submission_id FROM submission_owners WHERE user_id = ? AND submission_id > ? ORDER BY submission_id LIMIT 5'
  ).bind(userId, afterId).all();
  const page = results.slice(0, 4);
  let syncPublic = false;
  try {
    for (const { submission_id: id } of page) {
      const found = await findCommunityRecord(env, id);
      if (!found) continue;
      if (mode === 'withdraw') {
        syncPublic = true;
        await withdrawSubmission(env, found);
      } else if (await anonymizeSubmission(env, found)) {
        syncPublic = true;
      }
    }
  } finally {
    if (syncPublic) await rebuildCommunityAfterWrite(env);
  }
  return { count: page.length, next: results.length > page.length ? page.at(-1).submission_id : '' };
}
