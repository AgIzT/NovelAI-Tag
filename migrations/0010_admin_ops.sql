-- 后台操作记录（2026-12 后台重构）：维护者在后台点的通过、退回、上下架、关联账号等动作，供「设置 › 操作记录」查看。
-- 后台只有一个管理口令，所以不记是谁；summary 是给人看的一句话，detail 存批量的 id 等补充信息（JSON）。
-- 程序每次写入顺带只留最近 5000 条。
CREATE TABLE IF NOT EXISTS admin_ops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  detail TEXT
);

CREATE INDEX IF NOT EXISTS admin_ops_at_idx ON admin_ops (at);
