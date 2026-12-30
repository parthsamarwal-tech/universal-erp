CREATE TABLE IF NOT EXISTS role_permissions (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('manager','staff','viewer')),
  module TEXT NOT NULL CHECK (module IN ('dashboard','branches','users','audit','finance','hr','crm','inventory','procurement')),
  action TEXT NOT NULL CHECK (action IN ('read','create','update','delete')),
  allowed INTEGER NOT NULL DEFAULT 0 CHECK (allowed IN (0,1)),
  updated_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, role, module, action)
);
CREATE INDEX IF NOT EXISTS idx_role_permissions_lookup ON role_permissions(tenant_id, role, module, action);
