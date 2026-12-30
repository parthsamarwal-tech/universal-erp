-- Financial year opening balances and controlled year-end close.
CREATE TABLE IF NOT EXISTS finance_years (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closing','closed')),
  closed_at TEXT,
  closed_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(tenant_id,label),
  UNIQUE(tenant_id,start_date),
  CHECK(start_date < end_date)
);
CREATE INDEX IF NOT EXISTS idx_finance_years_tenant_dates
  ON finance_years(tenant_id,start_date,end_date);

CREATE TABLE IF NOT EXISTS finance_opening_balances (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  financial_year_id TEXT NOT NULL REFERENCES finance_years(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES finance_accounts(id),
  debit_paise INTEGER NOT NULL DEFAULT 0 CHECK(debit_paise >= 0),
  credit_paise INTEGER NOT NULL DEFAULT 0 CHECK(credit_paise >= 0),
  source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','carry_forward')),
  source_year_id TEXT REFERENCES finance_years(id),
  created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(tenant_id,financial_year_id,account_id),
  CHECK(NOT (debit_paise > 0 AND credit_paise > 0))
);
CREATE INDEX IF NOT EXISTS idx_finance_opening_balances_year
  ON finance_opening_balances(tenant_id,financial_year_id);

CREATE TABLE IF NOT EXISTS finance_year_closings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  financial_year_id TEXT NOT NULL REFERENCES finance_years(id),
  next_financial_year_id TEXT NOT NULL REFERENCES finance_years(id),
  closing_trial_debit_paise INTEGER NOT NULL,
  closing_trial_credit_paise INTEGER NOT NULL,
  carry_forward_count INTEGER NOT NULL DEFAULT 0,
  retained_earnings_paise INTEGER NOT NULL DEFAULT 0,
  closed_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
  closed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(tenant_id,financial_year_id)
);
