import { accountsReady, isSameOriginWrite, readSession } from './_account.js';
import { enabledFlag } from './_engagements.js';
import { safeForActivity } from './_community-hub.js';
import { ownerReceipt, withdrawSubmission } from './_community-owner.js';
import { findCommunityRecord, hasPublicHistory, imageUrl, normalizeImageFile, rebuildCommunityAfterWrite, recoverLegacyPublicHistory,
  writeCommunityRecord } from './_lib.js';

export async function submissionSession(env, request) {
  return accountsReady(env) && isSameOriginWrite(request) ? readSession(env, request) : null;
}

export async function submissionOwner(env, id) {
  return env.USER_DB.prepare('SELECT user_id FROM submission_owners WHERE submission_id = ? AND (catalog IS NULL OR catalog = ?)')
    .bind(id, env.ACCOUNT_SUBMISSION_CATALOG || null).first('user_id');
}

// 在同一事务检查归属。注销可能在读会话后完成，所以插入还要检查用户存在。
export async function linkSubmissions(env, ids, userId, via) {
  if (!ids.length) return new Map();
  const db = env.USER_DB;
  const placeholders = ids.map(() => '?').join(', ');
  const catalog = env.ACCOUNT_SUBMISSION_CATALOG || null;
  const results = await db.batch([
    db.prepare(`
      WITH links(id) AS (VALUES ${ids.map(() => '(?)').join(', ')})
      INSERT INTO submission_owners (submission_id, user_id, linked_at, via, catalog)
      SELECT links.id, users.id, ?, ?, ? FROM links, users WHERE users.id = ?
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
      ON CONFLICT (submission_id) DO NOTHING
    `).bind(...ids, Date.now(), via, catalog, userId),
    db.prepare(`
      SELECT submission_id, user_id FROM submission_owners WHERE submission_id IN (${placeholders})
        AND (catalog IS NULL OR catalog = ?)
    `).bind(...ids, catalog),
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
  if (found.record.withdrawnAt) return false;
  found = await recoverLegacyPublicHistory(env, found);
  if (!found.record.anonymizedAt || found.record.submitter || found.record.authorUrl) {
    await writeCommunityRecord(env, found.status,
      { ...found.record, anonymizedAt: found.record.anonymizedAt || now, updatedAt: now }, found);
  }
  // 上一次可能已保存匿名状态但未更新公开列表，重试仍需重建。
  return found.status === 'approved' || hasPublicHistory(found.record);
}

// 注销前逐批处理账号下的投稿：mode 为 withdraw 撤回，anonymize 转匿名。
// 公开列表同步成功后游标才前进。遇到 R2 故障时保留账号和全部关联供重试。
export async function settleAccountBatch(env, userId, afterId, mode) {
  const { results } = await env.USER_DB.prepare(
    'SELECT submission_id, catalog FROM submission_owners WHERE user_id = ? AND submission_id > ? ORDER BY submission_id LIMIT 5'
  ).bind(userId, afterId).all();
  const page = results.slice(0, 4);
  if (!page.length) return { count: 0, next: '' };
  if (!env.STRINGS_BUCKET) throw new Error('community storage unavailable');
  const catalogs = new Map([[env.ACCOUNT_SUBMISSION_CATALOG || null, env]]);
  if (env.ACCOUNT_SUBMISSION_CATALOG === 'production') {
    const peerBucket = env.ACCOUNT_PEER_STRINGS_BUCKET;
    const peerPublicBase = env.ACCOUNT_PEER_STRINGS_PUBLIC_BASE;
    if (peerBucket && peerPublicBase) {
      // 内测桶的稿件只在它自己的 R2 里，不读本站 D1 里的投稿表。
      catalogs.set('preview', { ...env, STRINGS_BUCKET: peerBucket, STRINGS_PUBLIC_BASE: peerPublicBase, ADMIN_TOKEN: undefined,
        COMMUNITY_DB: undefined });
    } else if (peerBucket || peerPublicBase || !enabledFlag(env.ACCOUNT_PREVIEW_CATALOG_RETIRED)) {
      throw new Error('preview community storage unavailable');
    }
  }
  if (page.some(({ catalog }) => catalog && !catalogs.has(catalog))) {
    throw new Error('submission catalog unavailable');
  }
  const syncPublic = new Set();
  try {
    for (const { submission_id: id, catalog } of page) {
      const targets = catalog ? [catalogs.get(catalog)] : [...catalogs.values()];
      const matches = (await Promise.all(targets.map(async target => ({
        target, found: await findCommunityRecord(target, id),
      })))).filter(match => match.found);
      if (matches.length > 1) throw new Error('submission catalog is ambiguous');
      if (!matches.length) continue;
      const { target, found } = matches[0];
      if (mode === 'withdraw') {
        syncPublic.add(target);
        await withdrawSubmission(target, found);
      } else if (await anonymizeSubmission(target, found)) {
        syncPublic.add(target);
      }
    }
  } finally {
    const rebuilds = await Promise.allSettled([...syncPublic].map(rebuildCommunityAfterWrite));
    const failed = rebuilds.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
  return { count: page.length, next: results.length > page.length ? page.at(-1).submission_id : '' };
}
