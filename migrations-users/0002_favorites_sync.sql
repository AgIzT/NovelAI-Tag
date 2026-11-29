-- 收藏同步：云端按对象存收藏、收藏夹和归属，删除只打标记。
-- 每次变化取一个按用户递增的 seq，设备用「上次同步到的 seq」拉取之后的变化。
-- 收藏或收藏夹删除时记下 cleared_seq；seq 不大于它的归属一律视为已失效，
-- 这样删一个大收藏夹只改一行，重新收藏也不会让旧归属复活。

CREATE TABLE IF NOT EXISTS sync_state (
  user_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  generation INTEGER NOT NULL DEFAULT 1,
  purged_before_seq INTEGER NOT NULL DEFAULT 0,
  presets_seeded INTEGER NOT NULL DEFAULT 0,
  last_snapshot_day TEXT NOT NULL DEFAULT '',
  last_push_id TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  CHECK (seq >= 0),
  CHECK (generation >= 1)
) WITHOUT ROWID;

-- 备注可能较长，三张对象表用普通 rowid 表。
CREATE TABLE IF NOT EXISTS fav_items (
  user_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  added_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  note_rev INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  cleared_seq INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, item_key),
  CHECK (deleted IN (0, 1))
);

CREATE INDEX IF NOT EXISTS fav_items_seq_idx ON fav_items (user_id, seq);

CREATE TABLE IF NOT EXISTS fav_folders (
  user_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  cleared_seq INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, folder_id),
  CHECK (deleted IN (0, 1))
);

CREATE INDEX IF NOT EXISTS fav_folders_seq_idx ON fav_folders (user_id, seq);

CREATE TABLE IF NOT EXISTS fav_memberships (
  user_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  added_at TEXT,
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, item_key, folder_id),
  CHECK (deleted IN (0, 1))
);

CREATE INDEX IF NOT EXISTS fav_memberships_seq_idx ON fav_memberships (user_id, seq);
CREATE INDEX IF NOT EXISTS fav_memberships_folder_idx ON fav_memberships (user_id, folder_id);

-- 同一条操作因网络重试发了两次，只执行一次；保留 30 天。
CREATE TABLE IF NOT EXISTS sync_receipts (
  user_id TEXT NOT NULL,
  op_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, op_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS sync_receipts_created_idx ON sync_receipts (created_at);
