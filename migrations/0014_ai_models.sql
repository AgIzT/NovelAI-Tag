-- 模型调度。只保留渠道别名和已验证的非敏感参数，密钥与地址留在执行服务。
CREATE TABLE IF NOT EXISTS ai_nodes (
  role TEXT PRIMARY KEY CHECK(role IN ('review','translate')),
  directory TEXT NOT NULL,
  catalog TEXT NOT NULL,
  runtime TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  warm_until INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS ai_versions (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT UNIQUE NOT NULL,
  parent INTEGER NOT NULL,
  manifest TEXT NOT NULL,
  catalog TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','live','rejected','expired','cancelled')),
  need_review INTEGER NOT NULL,
  need_translate INTEGER NOT NULL,
  ready_review INTEGER NOT NULL DEFAULT 0,
  ready_translate INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_one_pending ON ai_versions(state) WHERE state='pending';
CREATE INDEX IF NOT EXISTS ai_versions_live ON ai_versions(state,version);

-- 每次人工测试只有一个领取者。已领取但没有回执的不再自动试，避免扣两次费。
CREATE TABLE IF NOT EXISTS ai_probes (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  spec TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  purpose TEXT NOT NULL,
  state TEXT NOT NULL,
  lease TEXT,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  finished_at INTEGER,
  code TEXT,
  elapsed INTEGER,
  actual TEXT,
  calibrated_at INTEGER
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ai_probe_queue ON ai_probes(role,state,created_at);
CREATE INDEX IF NOT EXISTS ai_probe_recent ON ai_probes(created_at);
CREATE INDEX IF NOT EXISTS ai_probe_evidence ON ai_probes(fingerprint,purpose,finished_at);

CREATE TABLE IF NOT EXISTS ai_usage (
  role TEXT NOT NULL,
  day TEXT NOT NULL,
  counters TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(role,day)
) WITHOUT ROWID;
