-- 只记录编号，原文仍取自已公开作品。旧任务默认走原协议。
ALTER TABLE zh_attempts ADD COLUMN units TEXT;
ALTER TABLE zh_jobs ADD COLUMN omitted TEXT NOT NULL DEFAULT '[]';
-- 人工修改（含主动清空）按编号保护。旧版整栏锁保持原义。词库复核独立于付费队列。
ALTER TABLE zh_jobs ADD COLUMN pinned TEXT NOT NULL DEFAULT '[]';
ALTER TABLE zh_jobs ADD COLUMN redo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE zh_jobs ADD COLUMN recheck TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS zh_lexicon_check ON zh_jobs(recheck,id) WHERE recheck<>'';

-- 估量清单按页冻结，每页只保存作品/栏位版本，不存原文。
CREATE TABLE IF NOT EXISTS zh_gap_pages (
  scan TEXT NOT NULL, page INTEGER NOT NULL, created INTEGER NOT NULL, settings_version INTEGER NOT NULL,
  first_pos INTEGER NOT NULL, next_pos INTEGER NOT NULL, cursor TEXT NOT NULL, done INTEGER NOT NULL,
  plan TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY(scan,page)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS zh_gap_pos ON zh_gap_pages(scan,first_pos,next_pos);

-- 供绘集公共数据直接使用的已发布投影。未发布候选及拦截表不出后台。
CREATE TABLE IF NOT EXISTS zh_display (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, work TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL,
  body TEXT NOT NULL
);
-- 同一作品有多个并行栏位。刷新标记删除后重新创建也必须是新一代，防止较慢回执覆盖新结果。
CREATE TABLE IF NOT EXISTS zh_refresh (work TEXT PRIMARY KEY, generation TEXT NOT NULL DEFAULT (hex(randomblob(16)))) WITHOUT ROWID;
INSERT OR IGNORE INTO zh_refresh(work) SELECT DISTINCT work FROM zh_jobs WHERE published IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS zh_render_insert AFTER INSERT ON zh_jobs WHEN NEW.published IS NOT NULL
BEGIN
  INSERT INTO zh_refresh(work) VALUES(NEW.work) ON CONFLICT(work) DO UPDATE SET generation=excluded.generation;
END;
CREATE TRIGGER IF NOT EXISTS zh_render_change AFTER UPDATE OF published ON zh_jobs WHEN NEW.published IS NOT OLD.published
BEGIN
  INSERT INTO zh_refresh(work) VALUES(NEW.work) ON CONFLICT(work) DO UPDATE SET generation=excluded.generation;
END;
CREATE TRIGGER IF NOT EXISTS zh_render_edited AFTER UPDATE OF revision ON submissions
WHEN NEW.revision<>OLD.revision AND EXISTS(SELECT 1 FROM zh_display WHERE work=NEW.id)
BEGIN
  INSERT INTO zh_refresh(work) VALUES(NEW.id) ON CONFLICT(work) DO UPDATE SET generation=excluded.generation;
END;
