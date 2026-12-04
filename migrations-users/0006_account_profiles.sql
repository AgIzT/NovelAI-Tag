CREATE TABLE IF NOT EXISTS account_profiles (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  avatar_preset TEXT,
  avatar_id TEXT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  CHECK (avatar_preset IS NULL OR avatar_id IS NULL)
) WITHOUT ROWID;

-- 先登记键再写 R2。遗留的写入仍可随下次保存或注销清理。
CREATE TABLE IF NOT EXISTS account_avatar_objects (
  user_id TEXT NOT NULL,
  avatar_id TEXT NOT NULL,
  pending_until INTEGER NOT NULL,
  PRIMARY KEY (user_id, avatar_id)
) WITHOUT ROWID;
