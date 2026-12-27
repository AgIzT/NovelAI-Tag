// D1 进度只描述 community/community.json。稿件提交和变更登记由 0013 同事务完成，
// 重试只从当前稿件重建，不重放审核、撤回、合并或机审写入。
const REPAIR_INTERVAL_MS = 30_000;
export const COMMUNITY_PUBLIC_KEY = 'community/community.json';

// 记录读写和公开入口共用证据。旧程序可能覆盖掉对象标记，同一实例仍记得已跟踪的桶。
// 只防止把开关缺失当成旧部署，不替代明确的存储开关。
const trackedBuckets = new WeakSet();
export function rememberPublicTracking(bucket) {
  if (bucket) trackedBuckets.add(bucket);
}
export function trackedPublicBucket(bucket, head) {
  if (head?.customMetadata?.publicVersion) rememberPublicTracking(bucket);
  return trackedBuckets.has(bucket);
}

// D1 明确在用、进度表却找不到时，先区分未迁移旧库和跟踪表丢失。
// 重建已有聚合头，复用同一版本，不能重新写成没有标记的旧快照。
export async function requireUntrackedPublication(env, previous) {
  const bucket = env.STRINGS_BUCKET;
  if (trackedPublicBucket(bucket)
      || trackedPublicBucket(bucket, previous === undefined ? await bucket?.head?.(COMMUNITY_PUBLIC_KEY) : previous)) {
    throw Object.assign(new Error('公开列表同步进度缺失，请核对存储后重试'), { status: 503 });
  }
}

export function missingPublicSync(error) {
  return /no such table:\s*(?:main\.)?(?:community_public_sync|store_settings)\b/i.test(String(error?.message || error));
}

// 表被重新创建、进度丢失后，不能拿初始序号覆盖更新的快照或结清更晚的变更。
export function checkPublicProgress(row, previous) {
  if (!Number.isSafeInteger(row?.version) || row.version < 1 || !Number.isSafeInteger(row.published_version)
      || row.published_version < 0 || row.published_version > row.version || row.latest_change > row.version
      || Number(previous?.customMetadata?.publicVersion) > row.version) {
    throw Object.assign(new Error('公开列表进度无效，请核对存储后重试'), { status: 503 });
  }
}

// 正常读取只查开关与单行进度。仅在有待办时取暂不安全的旧稿 ID，不读取投稿正文。
export async function readPublicSync(env) {
  const db = env?.COMMUNITY_DB;
  if (!db?.prepare || !db.batch) return null;
  let row;
  try {
    row = await db.prepare(`
      SELECT version, published_version, published_at, retry_at,
        CASE WHEN version > published_version THEN (SELECT COUNT(*) FROM community_public_changes) END AS changed,
        CASE WHEN version > published_version THEN (SELECT MAX(version) FROM community_public_changes) END AS latest_change,
        CASE WHEN version > published_version THEN
          (SELECT json_group_array(id) FROM community_public_changes WHERE hide_old = 1) END AS hidden
      FROM store_settings LEFT JOIN community_public_sync ON singleton = 1
      WHERE name = 'community_store' AND value = 'd1'
    `).first();
  } catch (error) {
    if (!missingPublicSync(error)) throw error;
    if (/no such table:\s*(?:main\.)?community_public_sync\b/i.test(String(error?.message || error))) {
      const mode = await db.prepare("SELECT value FROM store_settings WHERE name = 'community_store'").first('value');
      if (mode === 'd1') await requireUntrackedPublication(env);
    }
  }
  // 迁移和首次重建可能刚在另一实例完成。不能用上一轮的缺表结果放过下架。
  if (!row) return null;
  rememberPublicTracking(env.STRINGS_BUCKET);
  // 表已存在且开关明确指向 D1 时，缺少进度行是存储异常，不能当成尚未迁移。
  checkPublicProgress(row);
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
      WHERE singleton = 1 AND published_version <= ? AND version >= ?
        AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
      RETURNING version
    `).bind(version, Date.now(), version, version, version),
    db.prepare(`DELETE FROM community_public_changes
      WHERE version <= ? AND EXISTS (
        SELECT 1 FROM community_public_sync WHERE singleton = 1 AND published_version = ?
          AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
      )`).bind(version, version),
  ]);
  if (progress.results.length) return progress.results[0].version === version;
  // 更晚的确认先完成是正常竞争。进度丢失、回退或开关切走不能报成功。
  const latest = await readPublicSync(env);
  if (latest && latest.publishedVersion >= version) return true;
  throw Object.assign(new Error('公开列表同步进度已变化，请核对后重试'), { status: 503 });
}

export function schedulePublicRepair(context, state, rebuild) {
  const now = Date.now();
  if (!state?.pending || state.retryAt > now || typeof context.waitUntil !== 'function') return;
  const { env } = context;
  const repair = async () => {
    // 多机房共用一次重试机会。失败或请求中断不清待办，下一窗口仍可接续。
    // 已结清后若对象丢失或被旧写入者替换，领到机会的请求同时登记一次新版本。
    // 比对两个序号，不能把另一请求才结清的待办重新打开。
    const claim = await env.COMMUNITY_DB.prepare(`
      UPDATE community_public_sync SET retry_at = ?,
        version = version + CASE WHEN published_version = version THEN 1 ELSE 0 END
      WHERE singleton = 1 AND version = ? AND published_version = ? AND retry_at <= ?
        AND (published_version < version OR ? = 1)
        AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
      RETURNING version
    `).bind(now + REPAIR_INTERVAL_MS, state.version, state.publishedVersion, now, state.drift ? 1 : 0).first();
    if (claim) await rebuild(env, { pendingOnly: true });
  };
  context.waitUntil(repair().catch(() => console.warn('公开列表仍待同步，稍后重试')));
}
