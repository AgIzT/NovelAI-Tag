-- 稿件与公开列表的同步进度。首次启用也要核对一次旧快照，采用单调版本，不能用时间戳代替。
-- 一行进度 + 每篇至多一个未结标记，不存投稿内容。老程序可以继续写 submissions。
CREATE TABLE IF NOT EXISTS community_public_sync (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version INTEGER NOT NULL DEFAULT 1,
  published_version INTEGER NOT NULL DEFAULT 0 CHECK (published_version <= version),
  published_at INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO community_public_sync (singleton) VALUES (1);

CREATE TABLE IF NOT EXISTS community_public_changes (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  hide_old INTEGER NOT NULL CHECK (hide_old IN (0, 1))
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS community_public_insert AFTER INSERT ON submissions
WHEN NEW.status = 'approved' AND NEW.purged_at = 0
BEGIN
  UPDATE community_public_sync SET version = version + 1 WHERE singleton = 1;
  INSERT INTO community_public_changes (id, version, hide_old)
    VALUES (NEW.id, (SELECT version FROM community_public_sync WHERE singleton = 1), 0)
    ON CONFLICT (id) DO UPDATE SET version = excluded.version;
END;

-- 未通过的修改和机审结论留在私有记录。保守跟踪其它正文变动，包括直接用 SQL 修补的旧稿。
-- 下架、换图、改分级或改署名时先挡住过时的条目。普通改标题、精选等仍可读上一版。
CREATE TRIGGER IF NOT EXISTS community_public_update
AFTER UPDATE OF status, record, purged_at, withdrawn_at ON submissions
WHEN (OLD.status = 'approved' OR NEW.status = 'approved') AND (
  OLD.status <> NEW.status OR OLD.purged_at <> NEW.purged_at OR OLD.withdrawn_at <> NEW.withdrawn_at
  OR CASE WHEN json_valid(OLD.record) AND json_valid(NEW.record) THEN
    json_remove(OLD.record, '$.amendment', '$.moderation', '$.adminNote', '$.updatedAt', '$.nominate')
    IS NOT json_remove(NEW.record, '$.amendment', '$.moderation', '$.adminNote', '$.updatedAt', '$.nominate')
  ELSE OLD.record IS NOT NEW.record END
)
BEGIN
  UPDATE community_public_sync SET version = version + 1 WHERE singleton = 1;
  INSERT INTO community_public_changes (id, version, hide_old)
    VALUES (NEW.id, (SELECT version FROM community_public_sync WHERE singleton = 1),
      CASE WHEN OLD.status <> 'approved' THEN 0
        WHEN NEW.status <> 'approved' OR NEW.purged_at OR NEW.withdrawn_at
          OR NOT json_valid(OLD.record) OR NOT json_valid(NEW.record) THEN 1
        ELSE json_extract(OLD.record, '$.withdrawnAt', '$.nsfw', '$.rating', '$.level', '$.images',
          '$.anonymous', '$.anonymizedAt', '$.accountByline', '$.submitter', '$.authorUrl')
          IS NOT json_extract(NEW.record, '$.withdrawnAt', '$.nsfw', '$.rating', '$.level', '$.images',
          '$.anonymous', '$.anonymizedAt', '$.accountByline', '$.submitter', '$.authorUrl') END)
    ON CONFLICT (id) DO UPDATE SET version = excluded.version, hide_old = MAX(hide_old, excluded.hide_old);
END;

CREATE TRIGGER IF NOT EXISTS community_public_delete AFTER DELETE ON submissions
WHEN OLD.status = 'approved'
BEGIN
  UPDATE community_public_sync SET version = version + 1 WHERE singleton = 1;
  INSERT INTO community_public_changes (id, version, hide_old)
    VALUES (OLD.id, (SELECT version FROM community_public_sync WHERE singleton = 1), 1)
    ON CONFLICT (id) DO UPDATE SET version = excluded.version, hide_old = 1;
END;
