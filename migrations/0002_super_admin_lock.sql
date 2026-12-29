CREATE TABLE IF NOT EXISTS super_admin_lock (
  id TEXT PRIMARY KEY CHECK (id = 'primary'),
  uid TEXT NOT NULL UNIQUE REFERENCES user_accounts(uid),
  initialized_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
