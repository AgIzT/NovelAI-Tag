-- 共创投稿限频（2026-12-03 机审计划）：每篇投稿都要调一次看图模型，按 IP 和账号各分小时、天两档计数。
-- 0004 的 submission_rate_buckets 只许 scope='feedback'；SQLite 改不了 CHECK，只能换表。
-- 没跑这个迁移时，投稿限频写入失败会被当成 D1 不可用：照常收稿、只是不限频（见 functions/_submission_guards.js）。
CREATE TABLE submission_rate_buckets_v2 (
  scope TEXT NOT NULL,
  identifier_hash TEXT NOT NULL,
  bucket_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, identifier_hash, bucket_start),
  CHECK (scope IN ('feedback', 'community-ip-hour', 'community-ip-day', 'community-user-hour', 'community-user-day')),
  CHECK (request_count >= 0)
) WITHOUT ROWID;

INSERT INTO submission_rate_buckets_v2 (scope, identifier_hash, bucket_start, request_count, expires_at)
  SELECT scope, identifier_hash, bucket_start, request_count, expires_at FROM submission_rate_buckets;

DROP INDEX IF EXISTS submission_rate_buckets_expiry_idx;
DROP TABLE submission_rate_buckets;
ALTER TABLE submission_rate_buckets_v2 RENAME TO submission_rate_buckets;

CREATE INDEX submission_rate_buckets_expiry_idx ON submission_rate_buckets (expires_at);
