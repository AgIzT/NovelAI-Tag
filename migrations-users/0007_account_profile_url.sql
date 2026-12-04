-- 创作者主页链接并入账号资料，共创非匿名投稿统一联动展示。
ALTER TABLE account_profiles ADD COLUMN author_url TEXT NOT NULL DEFAULT '';
