-- Extend permanent universal identifiers to operational records not covered by earlier migrations.
ALTER TABLE employee_attendance ADD COLUMN attendance_code TEXT;
ALTER TABLE leave_requests ADD COLUMN leave_code TEXT;
ALTER TABLE employee_salary_structures ADD COLUMN salary_structure_code TEXT;
ALTER TABLE crm_activities ADD COLUMN activity_code TEXT;
ALTER TABLE inventory_stock_movements ADD COLUMN movement_code TEXT;
ALTER TABLE finance_asset_depreciation ADD COLUMN depreciation_code TEXT;

UPDATE employee_attendance SET attendance_code='ATT-' || upper(replace(id,'-','')) WHERE attendance_code IS NULL;
UPDATE leave_requests SET leave_code='LEV-' || upper(replace(id,'-','')) WHERE leave_code IS NULL;
UPDATE employee_salary_structures SET salary_structure_code='SAL-' || upper(replace(id,'-','')) WHERE salary_structure_code IS NULL;
UPDATE crm_activities SET activity_code='ACT-' || upper(replace(id,'-','')) WHERE activity_code IS NULL;
UPDATE inventory_stock_movements SET movement_code='MOV-' || upper(replace(id,'-','')) WHERE movement_code IS NULL;
UPDATE finance_asset_depreciation SET depreciation_code='DEP-' || upper(replace(id,'-','')) WHERE depreciation_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_attendance_code_unique ON employee_attendance(tenant_id,attendance_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leave_request_code_unique ON leave_requests(tenant_id,leave_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_structure_code_unique ON employee_salary_structures(tenant_id,salary_structure_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_crm_activity_code_unique ON crm_activities(tenant_id,activity_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_movement_code_unique ON inventory_stock_movements(tenant_id,movement_code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_depreciation_code_unique ON finance_asset_depreciation(tenant_id,depreciation_code);

INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-attendance-' || id,tenant_id,NULL,'employee_attendance','legacy:' || id,1,attendance_code,id,'assigned','system-migration',created_at
FROM employee_attendance WHERE attendance_code IS NOT NULL;
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-leave-' || id,tenant_id,NULL,'leave_request','legacy:' || id,1,leave_code,id,'assigned','system-migration',created_at
FROM leave_requests WHERE leave_code IS NOT NULL;
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-salary-structure-' || id,tenant_id,NULL,'salary_structure','legacy:' || id,1,salary_structure_code,id,'assigned','system-migration',updated_at
FROM employee_salary_structures WHERE salary_structure_code IS NOT NULL;
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-crm-activity-' || id,tenant_id,NULL,'crm_activity','legacy:' || id,1,activity_code,id,'assigned','system-migration',created_at
FROM crm_activities WHERE activity_code IS NOT NULL;
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-stock-movement-' || id,tenant_id,NULL,'inventory_stock_movement','legacy:' || id,1,movement_code,id,'assigned','system-migration',created_at
FROM inventory_stock_movements WHERE movement_code IS NOT NULL;
INSERT OR IGNORE INTO generated_codes
(id,tenant_id,branch_id,entity_key,scope_key,sequence_value,code,record_id,status,reserved_by,assigned_at)
SELECT 'legacy-depreciation-' || id,tenant_id,NULL,'finance_asset_depreciation','legacy:' || id,1,depreciation_code,id,'assigned','system-migration',created_at
FROM finance_asset_depreciation WHERE depreciation_code IS NOT NULL;
