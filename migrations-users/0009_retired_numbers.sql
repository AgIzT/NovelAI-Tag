-- 后台改 UID（2026-12）：记下发过又空出来的号，后台再把它给别人时提示「以前有人用过」。
-- 只记号码，不记是谁的：注销后不留能对上原账号的东西。
-- 大号本来就不会重发（AUTOINCREMENT），这张表管的是后台手动挑号。
CREATE TABLE IF NOT EXISTS retired_numbers (
  uid INTEGER PRIMARY KEY
);

-- 号码按顺序发，已经发到的范围里缺的就是注销掉的：内测段从 1000 起，正式段从 10001 起。
WITH RECURSIVE issued (uid, last) AS (
  SELECT 1000, (SELECT MAX(uid) FROM account_numbers WHERE uid BETWEEN 1000 AND 1999)
  UNION ALL
  SELECT 10001, (SELECT seq FROM sqlite_sequence WHERE name = 'account_numbers')
  UNION ALL
  SELECT uid + 1, last FROM issued WHERE uid < last
)
INSERT OR IGNORE INTO retired_numbers (uid)
  SELECT uid FROM issued WHERE uid <= last AND uid NOT IN (SELECT uid FROM account_numbers);

-- 注销和改号都由触发器登记，程序里删号、改号的地方不用各记一遍。
CREATE TRIGGER IF NOT EXISTS account_numbers_after_delete
AFTER DELETE ON account_numbers
BEGIN
  INSERT OR IGNORE INTO retired_numbers (uid) VALUES (OLD.uid);
END;

CREATE TRIGGER IF NOT EXISTS account_numbers_after_change
AFTER UPDATE OF uid ON account_numbers
WHEN NEW.uid <> OLD.uid
BEGIN
  INSERT OR IGNORE INTO retired_numbers (uid) VALUES (OLD.uid);
  DELETE FROM retired_numbers WHERE uid = NEW.uid;
END;
