-- 后台设备会话与用户登录、机审服务隔离。只存绑定站点与管理口令的不可逆指纹。
CREATE TABLE IF NOT EXISTS admin_devices (
  fingerprint TEXT PRIMARY KEY,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > issued_at),
  remembered INTEGER NOT NULL CHECK(remembered IN (0,1))
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS admin_device_expiry ON admin_devices(expires_at);
