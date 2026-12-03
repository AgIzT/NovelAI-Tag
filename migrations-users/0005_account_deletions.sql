-- 记录已验证的注销，跨请求冻结新写入，直到投稿和云端快照处理完成。
CREATE TABLE IF NOT EXISTS account_deletions (
  user_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('withdraw', 'anonymize'))
) WITHOUT ROWID;

-- R2 写入结果不明时保留日期，注销可以先在原 key 写入空标记再结束。
CREATE TABLE IF NOT EXISTS account_snapshot_writes (
  user_id TEXT NOT NULL,
  write_id TEXT NOT NULL,
  day TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, write_id)
) WITHOUT ROWID;

-- 老程序可继续读取未发完的验证码，新程序用发码批次标识条件清理。
ALTER TABLE login_codes ADD COLUMN issue_id TEXT;

-- 旧关联没有来源。注销时同时核对两个桶，再按实际找到的记录处理。
ALTER TABLE submission_owners ADD COLUMN catalog TEXT CHECK (catalog IN ('production', 'preview'));
