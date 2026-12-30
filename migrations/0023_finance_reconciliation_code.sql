-- Persist the generated reconciliation identifier on the finance record.
-- Nullable to preserve existing historical reconciliation rows.
ALTER TABLE finance_bank_reconciliations ADD COLUMN reconciliation_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_reconciliation_code
  ON finance_bank_reconciliations(tenant_id, reconciliation_code)
  WHERE reconciliation_code IS NOT NULL;
