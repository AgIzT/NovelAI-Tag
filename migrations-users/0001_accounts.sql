-- 账号底座：邮箱只存带密钥的摘要和打码显示；验证码与会话只存摘要。
-- 所有表都按 user_id 或摘要查找，不设外键：注销时由程序在一个 batch 里显式删除。

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email_hash TEXT NOT NULL UNIQUE,
  email_masked TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  email_changed_at INTEGER
);

-- 每个邮箱每种用途同时只有一个有效码；新码覆盖旧码。
-- user_id 只在更换邮箱、注销这类已登录操作里记下发起的账号。
CREATE TABLE IF NOT EXISTS login_codes (
  email_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  user_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (email_hash, purpose),
  CHECK (purpose IN ('login', 'change-email', 'delete')),
  CHECK (attempts >= 0)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS login_codes_expiry_idx ON login_codes (expires_at);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS account_rate_buckets (
  action TEXT NOT NULL,
  identifier_hash TEXT NOT NULL,
  bucket_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (action, identifier_hash, bucket_start),
  CHECK (request_count >= 0)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS account_rate_buckets_expiry_idx ON account_rate_buckets (expires_at);

-- 投稿归属：共创三期合进 main 后启用；先建表，免得以后再迁移一次。
CREATE TABLE IF NOT EXISTS submission_owners (
  submission_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  via TEXT NOT NULL,
  CHECK (via IN ('submit', 'claim'))
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS submission_owners_user_idx ON submission_owners (user_id, linked_at);
