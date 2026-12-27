'use strict';

// 后台操作记录（COMMUNITY_DB.admin_ops，0010 迁移）。只记维护者在后台点的动作，供「设置 › 操作记录」查看。
// 写不进去只打日志，不影响动作本身：动作已经生效，记录只是留痕。

const KEEP_ROWS = 5000;

function database(env) {
  const db = env?.COMMUNITY_DB;
  return db && typeof db.prepare === 'function' && typeof db.batch === 'function' ? db : null;
}

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// 只记录实际处理请求的接口代次。历史行不补猜，操作列表也不返回 detail。
// 批量操作最多 100 个 40 字符 ID 加退回理由；直接截断 JSON 会使来源和整批编号都无法解析。
function opDetail(detail, source) {
  const tagged = source === 'legacy' || source === 'v2';
  if (!tagged && detail == null) return null;
  const value = JSON.stringify(tagged ? { ...detail, source } : detail);
  if (value.length <= 6000) return value;
  return JSON.stringify({ ...(tagged && { source }), truncated: true });
}

export async function logOp(env, { action, target = '', summary, detail = null, source }, now = Date.now()) {
  const db = database(env);
  if (!db) return;
  try {
    await db.batch([
      db.prepare('INSERT INTO admin_ops (at, action, target, summary, detail) VALUES (?, ?, ?, ?, ?)')
        .bind(now, text(action, 40), text(target, 80), text(summary, 300), opDetail(detail, source)),
      db.prepare('DELETE FROM admin_ops WHERE id <= (SELECT MAX(id) FROM admin_ops) - ?').bind(KEEP_ROWS),
    ]);
  } catch (error) {
    // 0010 还没执行时整表不存在，静默跳过；其它错误留日志。
    if (/no such table/i.test(String(error?.message || error))) return;
    console.error(JSON.stringify({ message: 'admin op log failed', action, error: String(error?.message || error) }));
  }
}

export async function listOps(env, limit = 50) {
  const db = database(env);
  if (!db) return [];
  const size = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
  try {
    const { results } = await db.prepare('SELECT id, at, action, target, summary FROM admin_ops ORDER BY id DESC LIMIT ?')
      .bind(size).all();
    return results.map(row => ({ id: row.id, at: Number(row.at) || 0, action: row.action, target: row.target, summary: row.summary }));
  } catch (error) {
    if (/no such table/i.test(String(error?.message || error))) return [];
    throw error;
  }
}
