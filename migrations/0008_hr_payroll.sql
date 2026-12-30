CREATE TABLE IF NOT EXISTS employee_salary_structures (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
 basic_paise INTEGER NOT NULL CHECK(basic_paise >= 0), allowances_paise INTEGER NOT NULL DEFAULT 0 CHECK(allowances_paise >= 0),
 deductions_paise INTEGER NOT NULL DEFAULT 0 CHECK(deductions_paise >= 0),
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,employee_id)
);
CREATE TABLE IF NOT EXISTS payroll_records (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE, period TEXT NOT NULL,
 basic_paise INTEGER NOT NULL CHECK(basic_paise >= 0), allowances_paise INTEGER NOT NULL CHECK(allowances_paise >= 0),
 deductions_paise INTEGER NOT NULL CHECK(deductions_paise >= 0), net_paise INTEGER NOT NULL CHECK(net_paise >= 0),
 status TEXT NOT NULL DEFAULT 'generated' CHECK(status IN ('generated','paid')),
 generated_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL, paid_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 paid_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,employee_id,period)
);
CREATE INDEX IF NOT EXISTS idx_payroll_records_tenant_period ON payroll_records(tenant_id,period,status);
