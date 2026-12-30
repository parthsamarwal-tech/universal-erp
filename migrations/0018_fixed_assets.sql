CREATE TABLE IF NOT EXISTS finance_fixed_assets (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 asset_code TEXT NOT NULL,name TEXT NOT NULL,category TEXT NOT NULL,
 purchase_date TEXT NOT NULL,cost_paise INTEGER NOT NULL CHECK(cost_paise>0),
 residual_paise INTEGER NOT NULL DEFAULT 0 CHECK(residual_paise>=0),
 useful_life_months INTEGER NOT NULL CHECK(useful_life_months BETWEEN 1 AND 1200),
 asset_account_id TEXT NOT NULL REFERENCES finance_accounts(id),
 accumulated_depreciation_account_id TEXT NOT NULL REFERENCES finance_accounts(id),
 depreciation_expense_account_id TEXT NOT NULL REFERENCES finance_accounts(id),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disposed')),
 created_by TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,asset_code),FOREIGN KEY(asset_account_id,tenant_id) REFERENCES finance_accounts(id,tenant_id)
);
CREATE TABLE IF NOT EXISTS finance_asset_depreciation (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 asset_id TEXT NOT NULL REFERENCES finance_fixed_assets(id),period TEXT NOT NULL,
 amount_paise INTEGER NOT NULL CHECK(amount_paise>0),journal_entry_id TEXT NOT NULL REFERENCES finance_journal_entries(id),
 created_by TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,asset_id,period)
);
CREATE INDEX IF NOT EXISTS idx_fixed_assets_tenant_status ON finance_fixed_assets(tenant_id,status);
CREATE INDEX IF NOT EXISTS idx_asset_depreciation_period ON finance_asset_depreciation(tenant_id,period);
