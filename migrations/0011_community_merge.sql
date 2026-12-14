-- 后台把几篇投稿合并成一张套图（2026-12）：来源稿的喜欢挪到留下的那篇时，逐行记在这里，拆回时照原样还回去。
-- target_created = 1 表示这台设备原来没给留下的那篇点过赞，这一行是合并带来的；拆回时只撤掉这些。
-- 只新建表，不改旧表；程序在表不存在时拒绝合并并提示先应用本迁移。
CREATE TABLE IF NOT EXISTS engagement_merge_likes (
  target_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  target_created INTEGER NOT NULL CHECK (target_created IN (0, 1)),
  PRIMARY KEY (target_id, source_id, actor_id)
) WITHOUT ROWID;

-- 挪赞会让 engagements 的触发器顺带记一批增减事件，后台喜欢曲线就多出假的增减。
-- 合并 / 拆回那一批开头在这里记下当时事件表的最大 id，批尾删掉它之后的事件和这一行（整批是一个事务）。
CREATE TABLE IF NOT EXISTS engagement_merge_marks (
  op_id TEXT PRIMARY KEY,
  event_floor INTEGER NOT NULL
) WITHOUT ROWID;
