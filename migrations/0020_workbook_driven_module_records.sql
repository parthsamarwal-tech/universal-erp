-- Workbook-driven configurable records for all Universal ERP modules.
CREATE TABLE IF NOT EXISTS erp_module_definitions (
  id TEXT PRIMARY KEY,
  module_key TEXT NOT NULL UNIQUE,
  module_name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS erp_module_field_definitions (
  id TEXT PRIMARY KEY,
  module_id TEXT NOT NULL REFERENCES erp_module_definitions(id) ON DELETE CASCADE,
  submodule_key TEXT NOT NULL,
  submodule_name TEXT NOT NULL,
  field_key TEXT NOT NULL,
  field_label TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'text' CHECK(data_type IN ('text','textarea','number','decimal','date','datetime','email','tel','url','boolean','select','multiselect','file','json')),
  required INTEGER NOT NULL DEFAULT 0 CHECK(required IN (0,1)),
  options_json TEXT,
  validation_json TEXT,
  display_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  UNIQUE(module_id,submodule_key,field_key)
);
CREATE INDEX IF NOT EXISTS idx_erp_field_defs_submodule ON erp_module_field_definitions(module_id,submodule_key,display_order);
CREATE TABLE IF NOT EXISTS erp_module_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT,
  module_key TEXT NOT NULL,
  submodule_key TEXT NOT NULL,
  record_code TEXT,
  record_data_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  remarks TEXT,
  attachments_json TEXT,
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  approved_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  approved_at TEXT,
  created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_erp_module_records_tenant_module ON erp_module_records(tenant_id,module_key,submodule_key,status,created_at);
CREATE INDEX IF NOT EXISTS idx_erp_module_records_branch ON erp_module_records(tenant_id,branch_id);
