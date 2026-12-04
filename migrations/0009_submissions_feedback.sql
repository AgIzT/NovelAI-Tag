-- 共创投稿与反馈记录从 R2 搬进 D1（2026-12 后台重构）。图片字节、公开聚合 community/community.json、
-- 机审开关与心跳、征集话题仍在 R2。record 存整条规范化记录 JSON，其余列只为筛选排序从 record 拆出，
-- 每次写入由程序从 record 重新算出，不单独修改。
-- revision 是乐观锁版本号，搬迁时沿用 R2 里的版本继续递增（机审服务器拿它核对结论对应的稿件版本）。
-- op_id 是每次写入的随机号，同一批语句里的附属表改动只在主行确实由本次写入更新时生效。
-- purged_at > 0 表示已永久删除：正文清空，只留这一行挡住迟到的旧写入，清理中断时还能凭它重试。

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'hidden', 'rejected', 'deleted')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  op_id TEXT NOT NULL,
  record TEXT,
  title TEXT NOT NULL DEFAULT '',
  submitter TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  nsfw INTEGER NOT NULL DEFAULT 0 CHECK (nsfw IN (0, 1)),
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1)),
  nominate INTEGER NOT NULL DEFAULT 0 CHECK (nominate IN (0, 1)),
  moderation TEXT NOT NULL DEFAULT '',
  image_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  published_at INTEGER NOT NULL DEFAULT 0,
  withdrawn_at INTEGER NOT NULL DEFAULT 0,
  anonymized_at INTEGER NOT NULL DEFAULT 0,
  purged_at INTEGER NOT NULL DEFAULT 0,
  CHECK (purged_at > 0 OR record IS NOT NULL)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS submissions_status_created_idx ON submissions (status, created_at);
CREATE INDEX IF NOT EXISTS submissions_status_updated_idx ON submissions (status, updated_at);

-- 服务器算出的图片字节摘要，后台查重直接查这里。没有摘要的旧图不进表。
CREATE TABLE IF NOT EXISTS submission_images (
  submission_id TEXT NOT NULL,
  idx INTEGER NOT NULL CHECK (idx >= 0),
  content_hash TEXT NOT NULL,
  PRIMARY KEY (submission_id, idx)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS submission_images_hash_idx ON submission_images (content_hash);

-- 反馈记录。sort_time 是后台列表的排序时间（进度、回复、状态、处理、提交时间取最晚）。
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'resolved', 'ignored')),
  revision INTEGER NOT NULL CHECK (revision >= 1),
  op_id TEXT NOT NULL,
  record TEXT,
  type TEXT NOT NULL DEFAULT '',
  progress_status TEXT NOT NULL DEFAULT '',
  public_visible INTEGER NOT NULL DEFAULT 0 CHECK (public_visible IN (0, 1)),
  sort_time INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  purged_at INTEGER NOT NULL DEFAULT 0,
  CHECK (purged_at > 0 OR record IS NOT NULL)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS feedback_status_sort_idx ON feedback (status, sort_time);
CREATE INDEX IF NOT EXISTS feedback_public_idx ON feedback (public_visible, sort_time);

-- 存储开关。community_store：r2 读写 R2（旧）；freeze 只读 R2、写入暂停（搬迁时用）；d1 读写 D1。
-- 改这一行立即生效，不用重新发布。
CREATE TABLE IF NOT EXISTS store_settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  CHECK (name <> 'community_store' OR value IN ('r2', 'freeze', 'd1'))
) WITHOUT ROWID;

INSERT OR IGNORE INTO store_settings (name, value, updated_at) VALUES ('community_store', 'r2', 0);
