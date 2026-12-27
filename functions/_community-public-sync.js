// D1 进度只描述 community/community.json。稿件提交和变更登记由 0013 同事务完成，
// 重试只从当前稿件重建，不重放审核、撤回、合并或机审写入。
const REPAIR_INTERVAL_MS = 30_000;
const untracked = new WeakMap();

export function missingPublicSync(error) {
  return /no such table:\s*(?:main\.)?(?:community_public_sync|store_settings)\b/i.test(String(error?.message || error));
}

// 正常读取只查开关与单行进度。仅在有待办时取暂不安全的旧稿 ID，不读取投稿正文。
export async function readPublicSync(env, { cacheMissing = false } = {}) {
  const db = env?.COMMUNITY_DB;
  if (!db?.prepare || !db.batch) return null;
  if (cacheMissing && untracked.get(db) > Date.now()) return null;
  let row;
  try {
    row = await db.prepare(`
      SELECT version, published_version, published_at, retry_at,
        CASE WHEN version > published_version THEN (SELECT COUNT(*) FROM community_public_changes) END AS changed,
        CASE WHEN version > published_version THEN
          (SELECT json_group_array(id) FROM community_public_changes WHERE hide_old = 1) END AS hidden
      FROM community_public_sync WHERE singleton = 1
        AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
    `).first();
  } catch (error) {
    if (!missingPublicSync(error)) throw error;
  }
  if (!row) {
    // 旧库沿用存储开关的一秒容差。不缓存已启用的进度，也不把 D1 故障当成未迁移。
    if (cacheMissing) untracked.set(db, Date.now() + 1000);
    return null;
  }
  untracked.delete(db);
  return {
    version: row.version, publishedVersion: row.published_version, publishedAt: row.published_at,
    pending: row.version > row.published_version, changed: row.changed || 0,
    retryAt: row.retry_at, hidden: new Set(JSON.parse(row.hidden || '[]')),
  };
}

// 只在 R2 条件写明确成功后结清同一个读事务取得的版本。写入期间新到的变更（包括同一 ID）
// 不能一起清掉；旧请求的确认迟到也不能让已发布版本倒退。
export async function confirmPublicSync(env, version) {
  const db = env.COMMUNITY_DB;
  const [progress] = await db.batch([
    db.prepare(`
      UPDATE community_public_sync SET published_version = ?, published_at = ?,
        retry_at = CASE WHEN version = ? THEN 0 ELSE retry_at END
      WHERE singleton = 1 AND published_version <= ? AND version >= ? RETURNING version
    `).bind(version, Date.now(), version, version, version),
    db.prepare(`DELETE FROM community_public_changes
      WHERE version <= (SELECT published_version FROM community_public_sync WHERE singleton = 1)`),
  ]);
  return !progress.results.length || progress.results[0].version === version;
}

export function schedulePublicRepair(context, state, rebuild) {
  const now = Date.now();
  if (!state?.pending || state.retryAt > now || typeof context.waitUntil !== 'function') return;
  const { env } = context;
  const repair = async () => {
    // 多机房共用一次重试机会。失败或请求中断不清待办，下一窗口仍可接续。
    const claim = await env.COMMUNITY_DB.prepare(`
      UPDATE community_public_sync SET retry_at = ?
      WHERE singleton = 1 AND version = ? AND published_version < version AND retry_at <= ?
        AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
      RETURNING version
    `).bind(now + REPAIR_INTERVAL_MS, state.version, now).first();
    if (claim) await rebuild(env, { pendingOnly: true });
  };
  context.waitUntil(repair().catch(() => console.warn('公开列表仍待同步，稍后重试')));
}
