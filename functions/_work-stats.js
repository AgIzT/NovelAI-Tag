import { siteMetricBinding } from './_site_metrics.js';
import { validId } from './_lib.js';
import { publicCommunityEntry, nsfwZoneEnabled } from './_community-hub.js';

// 和全站报表分开。只接受作品 ID 和动作，次数由服务端累加。
export function parseWorkEvents(body) {
  if (!Array.isArray(body) || !body.length || body.length > 16) return null;
  return body.every(event => event && Object.keys(event).length === 2
    && typeof event.id === 'string' && validId(event.id)
    && (event.kind === 'view' || event.kind === 'copy')) ? body : null;
}

const placeholders = ids => ids.map(() => '?').join(',');

export async function countWorkEvents(env, events, now = Date.now()) {
  const db = siteMetricBinding(env);
  if (!db) return;
  const grouped = new Map();
  for (const { id, kind } of events) {
    const counts = grouped.get(id) || { view: 0, copy: 0 };
    counts[kind]++;
    grouped.set(id, counts);
  }
  const ids = [...grouped.keys()];
  // 只查公开判定用的列。后续写入时再次核对版本，避免撤回、合并或改分区后迟到的计数。
  const { results } = await db.prepare(`
    SELECT id, revision, nsfw, json_extract(record, '$.rating') AS rating,
      json_extract(record, '$.level') AS level,
      EXISTS (SELECT 1 FROM json_each(record, '$.images')
        WHERE type = 'object' AND json_extract(value, '$.label') = 'nsfw') AS flagged
    FROM submissions WHERE id IN (${placeholders(ids)}) AND status = 'approved'
      AND withdrawn_at = 0 AND purged_at = 0
      AND (SELECT value FROM store_settings WHERE name = 'community_store') = 'd1'
  `).bind(...ids).all();
  const rows = results.map(row => ({ ...row, nsfw: Boolean(row.nsfw || row.flagged) }));
  const zone = rows.some(row => !publicCommunityEntry(row)) && await nsfwZoneEnabled(env);
  const minute = Math.floor(now / 60000);
  // 每篇每分钟上限，超出后停止增长。不借用喜欢的设备标识，也不写访客限流表。
  const writes = rows.filter(row => publicCommunityEntry(row, zone)).map(row => {
    const { view, copy } = grouped.get(row.id);
    return db.prepare(`
      INSERT INTO community_work_stats (submission_id, views, copies, minute, minute_events)
      SELECT id, ?, ?, ?, ? FROM submissions WHERE id = ? AND revision = ?
        AND status = 'approved' AND purged_at = 0 AND withdrawn_at = 0
      ON CONFLICT(submission_id) DO UPDATE SET
        views = views + excluded.views, copies = copies + excluded.copies,
        minute = excluded.minute,
        minute_events = CASE WHEN minute = excluded.minute THEN minute_events ELSE 0 END + excluded.minute_events
      WHERE minute < excluded.minute OR (minute = excluded.minute AND minute_events + excluded.minute_events <= 240)
    `).bind(view, copy, minute, view + copy, row.id, row.revision);
  });
  if (writes.length) await db.batch(writes);
}

// 输入只来自已过滤的公开列表或已验权的作者回执。大列表用一个 JSON 参数，
// 只返回两项累计次数。缺表或读取失败用 null 区分真实的零。
export async function readWorkStats(env, entries) {
  const db = siteMetricBinding(env);
  const stats = new Map();
  if (!db || !entries.length) return stats;
  for (const entry of entries) {
    const id = String(entry.id ?? '');
    if (validId(id)) stats.set(id, { views: 0, copies: 0 });
  }
  if (!stats.size) return stats;
  try {
    const { success, results } = await db.prepare(`
      SELECT submission_id, views, copies FROM community_work_stats
      WHERE submission_id IN (SELECT value FROM json_each(?))
    `).bind(JSON.stringify([...stats.keys()])).all();
    if (success === false) return null;
    for (const { submission_id, views, copies } of results) {
      stats.set(submission_id, { views, copies });
    }
    return stats;
  } catch { return null; }
}

export async function attachWorkStats(env, receipts) {
  const visible = receipts.filter(item => item.status === 'approved' || item.status === 'merged');
  const stats = await readWorkStats(env, visible);
  for (const item of visible) {
    if (stats?.has(item.id)) item.workStats = stats.get(item.id);
  }
}
