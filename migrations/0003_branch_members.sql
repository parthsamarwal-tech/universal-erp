CREATE TABLE IF NOT EXISTS branch_members (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  uid TEXT NOT NULL REFERENCES user_accounts(uid) ON DELETE CASCADE,
  assigned_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (branch_id, uid),
  FOREIGN KEY (tenant_id, uid) REFERENCES tenant_members(tenant_id, uid) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_branch_members_tenant_uid ON branch_members(tenant_id, uid);
CREATE INDEX IF NOT EXISTS idx_branch_members_branch ON branch_members(branch_id);
