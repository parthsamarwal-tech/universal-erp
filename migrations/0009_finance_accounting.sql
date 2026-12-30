CREATE TABLE IF NOT EXISTS finance_accounts (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL,
 account_type TEXT NOT NULL CHECK(account_type IN ('asset','liability','equity','income','expense')),
 normal_balance TEXT NOT NULL CHECK(normal_balance IN ('debit','credit')),
 is_system INTEGER NOT NULL DEFAULT 0 CHECK(is_system IN (0,1)),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,code), UNIQUE(tenant_id,name)
);
CREATE TABLE IF NOT EXISTS finance_journal_entries (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 entry_date TEXT NOT NULL, entry_type TEXT NOT NULL CHECK(entry_type IN ('income','expense')),
 amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
 debit_account_id TEXT NOT NULL REFERENCES finance_accounts(id),
 credit_account_id TEXT NOT NULL REFERENCES finance_accounts(id),
 memo TEXT, reference TEXT, created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK(debit_account_id <> credit_account_id)
);
CREATE INDEX IF NOT EXISTS idx_finance_entries_tenant_date ON finance_journal_entries(tenant_id,entry_date);
CREATE INDEX IF NOT EXISTS idx_finance_accounts_tenant_type ON finance_accounts(tenant_id,account_type,status);
