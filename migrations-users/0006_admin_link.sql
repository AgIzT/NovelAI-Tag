-- 后台手动关联旧稿（2026-12 后台重构）：投稿归属的来源多一种 admin（后台关联）。
-- SQLite 改不了已有的 CHECK，只能建新表、搬数据、换名；列、主键和索引与原表一致。
CREATE TABLE submission_owners_v2 (
  submission_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  via TEXT NOT NULL,
  catalog TEXT CHECK (catalog IN ('production', 'preview')),
  CHECK (via IN ('submit', 'claim', 'admin'))
) WITHOUT ROWID;

INSERT INTO submission_owners_v2 (submission_id, user_id, linked_at, via, catalog)
  SELECT submission_id, user_id, linked_at, via, catalog FROM submission_owners;

DROP TABLE submission_owners;
ALTER TABLE submission_owners_v2 RENAME TO submission_owners;

CREATE INDEX IF NOT EXISTS submission_owners_user_idx ON submission_owners (user_id, linked_at);
