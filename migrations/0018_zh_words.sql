-- 绘集译名改为按词保存，一个词一条，和主站译名表同形。金额单位为百万分之一美元。
-- 旧的按图译文表（zh_jobs 等）保留不删，程序回滚后仍可读取。
CREATE TABLE IF NOT EXISTS zh_words (
  key TEXT PRIMARY KEY,
  zh TEXT NOT NULL DEFAULT '',
  via TEXT NOT NULL DEFAULT '' CHECK(via IN ('','a','empty','blocked')),
  manual TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_words_updated ON zh_words(updated_at,key);

-- 每次模型请求一行，先登记再发送。没有回执的请求按已花费计算。
CREATE TABLE IF NOT EXISTS zh_runs (
  id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, finished_at INTEGER NOT NULL DEFAULT 0,
  model_id TEXT NOT NULL, model_code TEXT NOT NULL,
  items INTEGER NOT NULL, chars INTEGER NOT NULL, rates TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'sent', words INTEGER NOT NULL DEFAULT 0,
  input INTEGER, output INTEGER, charge INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_runs_created ON zh_runs(created_at);

CREATE TABLE IF NOT EXISTS zh_word_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  revision INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 0,
  show_zh INTEGER NOT NULL DEFAULT 1,
  nsfw INTEGER NOT NULL DEFAULT 0,
  price INTEGER NOT NULL DEFAULT 0,
  price_model TEXT NOT NULL DEFAULT '',
  daily_cap INTEGER NOT NULL DEFAULT 2000000,
  halted TEXT NOT NULL DEFAULT '',
  resumed_at INTEGER NOT NULL DEFAULT 0,
  stats TEXT NOT NULL DEFAULT '{}',
  published_at INTEGER NOT NULL DEFAULT 0
);
-- 自动翻译一律从关闭开始，只沿用原来的展示和分区选择。
INSERT OR IGNORE INTO zh_word_settings(singleton,show_zh,nsfw)
  SELECT 1,show_zh,nsfw_external FROM zh_settings WHERE singleton=1;
INSERT OR IGNORE INTO zh_word_settings(singleton) VALUES(1);
