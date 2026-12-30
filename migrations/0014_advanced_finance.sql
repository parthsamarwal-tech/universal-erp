CREATE TABLE IF NOT EXISTS finance_cost_centres (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL,name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(tenant_id,code)
);
ALTER TABLE finance_journal_entries ADD COLUMN cost_centre_id TEXT REFERENCES finance_cost_centres(id);
CREATE TABLE IF NOT EXISTS finance_budgets (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 period TEXT NOT NULL,account_id TEXT NOT NULL REFERENCES finance_accounts(id),budget_paise INTEGER NOT NULL CHECK(budget_paise>=0),
 cost_centre_id TEXT REFERENCES finance_cost_centres(id),notes TEXT,created_by TEXT REFERENCES user_accounts(uid),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,period,account_id,cost_centre_id)
);
CREATE TABLE IF NOT EXISTS finance_bank_reconciliations (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES finance_accounts(id),statement_date TEXT NOT NULL,
 statement_balance_paise INTEGER NOT NULL,book_balance_paise INTEGER NOT NULL,
 difference_paise INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN ('matched','difference')),
 notes TEXT,created_by TEXT REFERENCES user_accounts(uid),created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_finance_budgets_period ON finance_budgets(tenant_id,period);
CREATE INDEX IF NOT EXISTS idx_finance_reconcile_date ON finance_bank_reconciliations(tenant_id,statement_date);
