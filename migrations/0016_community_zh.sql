-- 提示词译文和审核记录独立存放。日预算单位为百万分之一美元。
CREATE TABLE IF NOT EXISTS zh_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL DEFAULT 1,
  mode TEXT NOT NULL DEFAULT 'off' CHECK(mode IN ('off','preview','auto')),
  show_zh INTEGER NOT NULL DEFAULT 1,
  external INTEGER NOT NULL DEFAULT 0,
  nsfw_external INTEGER NOT NULL DEFAULT 0,
  daily_cap INTEGER NOT NULL DEFAULT 500000,
  since_ms INTEGER NOT NULL DEFAULT 0,
  op_id TEXT NOT NULL DEFAULT '',
  scanned INTEGER NOT NULL DEFAULT 0,
  scanned_at INTEGER NOT NULL DEFAULT 0,
  dictionary TEXT NOT NULL DEFAULT '',
  last_zone INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO zh_settings(singleton) VALUES(1);

CREATE TABLE IF NOT EXISTS zh_seen (
  id TEXT PRIMARY KEY, revision INTEGER NOT NULL, shape TEXT NOT NULL, dictionary TEXT NOT NULL, seen_at INTEGER NOT NULL,
  enrolled INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- 先冻结清单，再显式启动。旧稿清单只记 ID 和版本，不复制正文。
CREATE TABLE IF NOT EXISTS zh_batches (
  id TEXT PRIMARY KEY, state TEXT NOT NULL, mode TEXT NOT NULL,
  cap INTEGER NOT NULL, created_at INTEGER NOT NULL, started_at INTEGER, settings_version INTEGER NOT NULL,
  size INTEGER NOT NULL, chars INTEGER NOT NULL, zone TEXT NOT NULL, plan TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
  op_id TEXT NOT NULL UNIQUE, last_op TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 1
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_batch_recent ON zh_batches(created_at);
CREATE TABLE IF NOT EXISTS zh_jobs (
  id TEXT PRIMARY KEY, work TEXT NOT NULL, source TEXT NOT NULL, image INTEGER NOT NULL, slot TEXT NOT NULL,
  batch TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
  attempt INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL DEFAULT 0, lease TEXT NOT NULL DEFAULT '',
  expires INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1, locked INTEGER NOT NULL DEFAULT 0,
  dictionary TEXT NOT NULL DEFAULT '', last_op TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL,
  candidate TEXT, published TEXT, UNIQUE(work,source)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_queue ON zh_jobs(state,available_at,updated_at);
CREATE INDEX IF NOT EXISTS zh_job_recent ON zh_jobs(updated_at);
CREATE INDEX IF NOT EXISTS zh_job_batch ON zh_jobs(batch,state);

-- 先按最坏用量预留。每个尝试单独结算，结果不明时保留预留。
CREATE TABLE IF NOT EXISTS zh_attempts (
  id TEXT PRIMARY KEY, job TEXT NOT NULL, lease TEXT NOT NULL, batch TEXT NOT NULL, created_at INTEGER NOT NULL,
  model_id TEXT NOT NULL, purpose TEXT NOT NULL, version INTEGER NOT NULL,
  model_code TEXT NOT NULL, reported_model TEXT NOT NULL DEFAULT '', elapsed INTEGER,
  price_in REAL NOT NULL, price_out REAL NOT NULL,
  state TEXT NOT NULL, reserved INTEGER NOT NULL, charge INTEGER NOT NULL, input INTEGER, output INTEGER, finished_at INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_attempt_day ON zh_attempts(created_at);
CREATE INDEX IF NOT EXISTS zh_attempt_job ON zh_attempts(job,lease,state);
CREATE INDEX IF NOT EXISTS zh_attempt_batch ON zh_attempts(batch);
