-- 账号 UID：按注册先后递增，从 1 开始，界面只显示给账号本人。
-- AUTOINCREMENT 记住发过的最大号，注销删掉这一行后号码也不会再发给别人。
-- 接口从不接受 UID 当参数（都按登录会话认人），所以顺序编号不能被拿来试探别人的账号。

CREATE TABLE IF NOT EXISTS account_numbers (
  uid INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- 已有账号按建号先后补号。
INSERT INTO account_numbers (user_id, created_at)
  SELECT u.id, u.created_at FROM users u
  WHERE NOT EXISTS (SELECT 1 FROM account_numbers n WHERE n.user_id = u.id)
  ORDER BY u.created_at, u.id;
