-- Universal Code Generation Engine: tenant-scoped, atomic, permanent reservations.
CREATE TABLE IF NOT EXISTS code_generation_settings (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_key TEXT NOT NULL, module_key TEXT NOT NULL, submodule_key TEXT, label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)), prefix TEXT NOT NULL DEFAULT '',
  suffix TEXT NOT NULL DEFAULT '', module_prefix TEXT NOT NULL DEFAULT '', company_prefix TEXT NOT NULL DEFAULT '',
  branch_prefix TEXT NOT NULL DEFAULT '', include_year TEXT NOT NULL DEFAULT 'none' CHECK (include_year IN ('none','calendar','financial')),
  date_format TEXT NOT NULL DEFAULT '', separator TEXT NOT NULL DEFAULT '-', padding INTEGER NOT NULL DEFAULT 6 CHECK (padding BETWEEN 1 AND 18),
  reset_frequency TEXT NOT NULL DEFAULT 'never' CHECK (reset_frequency IN ('never','daily','monthly','yearly','financial_year')),
  custom_pattern TEXT, allow_manual_override INTEGER NOT NULL DEFAULT 0 CHECK (allow_manual_override IN (0,1)),
  updated_by TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), UNIQUE (tenant_id, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_code_settings_tenant ON code_generation_settings(tenant_id, module_key);
CREATE TABLE IF NOT EXISTS code_generation_sequences (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, entity_key TEXT NOT NULL,
  scope_key TEXT NOT NULL, next_value INTEGER NOT NULL DEFAULT 1 CHECK (next_value > 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (tenant_id, entity_key, scope_key)
);
CREATE TABLE IF NOT EXISTS generated_codes (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT, entity_key TEXT NOT NULL, scope_key TEXT NOT NULL, sequence_value INTEGER NOT NULL,
  code TEXT NOT NULL, record_id TEXT, status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','assigned','cancelled')),
  reserved_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), assigned_at TEXT,
  UNIQUE (tenant_id, entity_key, code), UNIQUE (tenant_id, entity_key, scope_key, sequence_value)
);
CREATE INDEX IF NOT EXISTS idx_generated_codes_record ON generated_codes(tenant_id, entity_key, record_id);
CREATE INDEX IF NOT EXISTS idx_generated_codes_status ON generated_codes(tenant_id, status);
CREATE TABLE IF NOT EXISTS code_generation_audit (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_key TEXT NOT NULL, action TEXT NOT NULL, actor_uid TEXT NOT NULL, before_json TEXT, after_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
