-- 2026 合订本（2026-12）：两份在截止后一次写好的编号，之后不再重排。由 tools/freeze_bound_2026.py 写入。

-- 注册：北京时间 2026-12-31 24:00 前注册的账号，按先后每人一页。UID 有内测段还能改，不能拿来当页码。
CREATE TABLE IF NOT EXISTS bound_2026_pages (
  user_id TEXT PRIMARY KEY,
  page INTEGER NOT NULL UNIQUE,
  CHECK (page > 0)
) WITHOUT ROWID;

-- 投稿：同一截止时间前投、已公开的稿，按先后每篇一个编号。归谁仍看 submission_owners，
-- 所以以后认领了 2026 年的稿，作者卡会自己出现，不用补发。
CREATE TABLE IF NOT EXISTS bound_2026_works (
  submission_id TEXT PRIMARY KEY,
  no INTEGER NOT NULL UNIQUE,
  CHECK (no > 0)
) WITHOUT ROWID;

-- 注销时由触发器清掉，程序里删账号的地方不用各记一遍。
CREATE TRIGGER IF NOT EXISTS bound_2026_after_user_delete
AFTER DELETE ON users
BEGIN
  DELETE FROM bound_2026_pages WHERE user_id = OLD.id;
END;
