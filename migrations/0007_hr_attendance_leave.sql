CREATE TABLE IF NOT EXISTS employee_attendance (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
 attendance_date TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('present','absent','half_day')),
 check_in TEXT, check_out TEXT, marked_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,employee_id,attendance_date)
);
CREATE TABLE IF NOT EXISTS leave_requests (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
 leave_type TEXT NOT NULL CHECK(leave_type IN ('casual','sick','earned','unpaid','other')),
 start_date TEXT NOT NULL, end_date TEXT NOT NULL, reason TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 review_note TEXT, reviewed_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL, reviewed_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK(end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_employee_attendance_tenant_date ON employee_attendance(tenant_id,attendance_date);
CREATE INDEX IF NOT EXISTS idx_leave_requests_tenant_status ON leave_requests(tenant_id,status,created_at);
