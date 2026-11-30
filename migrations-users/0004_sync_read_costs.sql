-- 省 D1 读取：
-- 1. sync_state.live_items 记在用收藏条数，上传时不再每次 COUNT 全部收藏（5000 条的账号每次读 5000 行）。
--    初始为 NULL：新程序第一次上传时数一次再记下。故意不在迁移里回填——迁移和新程序部署之间旧程序还在写，回填会过时。
-- 2. 删除标记的部分索引：每日清理只读已删除的行，不再扫全部收藏。

ALTER TABLE sync_state ADD COLUMN live_items INTEGER;

CREATE INDEX IF NOT EXISTS fav_items_tomb_idx ON fav_items (user_id, updated_at) WHERE deleted = 1;
CREATE INDEX IF NOT EXISTS fav_folders_tomb_idx ON fav_folders (user_id, updated_at) WHERE deleted = 1;
CREATE INDEX IF NOT EXISTS fav_memberships_tomb_idx ON fav_memberships (user_id, updated_at) WHERE deleted = 1;
