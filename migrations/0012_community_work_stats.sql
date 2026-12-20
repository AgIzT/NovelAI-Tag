-- 每篇作品一行。窗口只用于限流，不记录访客或单次操作。
CREATE TABLE IF NOT EXISTS community_work_stats (
  submission_id TEXT PRIMARY KEY,
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0),
  copies INTEGER NOT NULL DEFAULT 0 CHECK (copies >= 0),
  minute INTEGER NOT NULL DEFAULT 0,
  minute_events INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
