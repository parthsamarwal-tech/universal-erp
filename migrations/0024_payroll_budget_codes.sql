-- Add permanent universal identifiers to payroll runs and finance budgets.
ALTER TABLE payroll_records ADD COLUMN payroll_code TEXT;
UPDATE payroll_records
SET payroll_code='PAY-' || upper(replace(id,'-',''))
WHERE payroll_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_code_tenant_unique
ON payroll_records(tenant_id,payroll_code);

ALTER TABLE finance_budgets ADD COLUMN budget_code TEXT;
UPDATE finance_budgets
SET budget_code='BUD-' || upper(replace(id,'-',''))
WHERE budget_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_budget_code_tenant_unique
ON finance_budgets(tenant_id,budget_code);

-- Preserve historical identifiers in the permanent reservation ledger.
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-payroll-' || id,tenant_id,NULL,'payroll_record','legacy:' || id,1,payroll_code,id,'assigned',COALESCE(generated_by,'system-migration'),created_at
FROM payroll_records WHERE payroll_code IS NOT NULL;

INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-budget-' || id,tenant_id,NULL,'finance_budget','legacy:' || id,1,budget_code,id,'assigned',COALESCE(created_by,'system-migration'),created_at
FROM finance_budgets WHERE budget_code IS NOT NULL;
