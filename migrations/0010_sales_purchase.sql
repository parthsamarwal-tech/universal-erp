CREATE TABLE IF NOT EXISTS sales_customers (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, email TEXT, phone TEXT, gst_number TEXT, address TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,code)
);
CREATE TABLE IF NOT EXISTS purchase_vendors (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, email TEXT, phone TEXT, gst_number TEXT, address TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,code)
);
CREATE TABLE IF NOT EXISTS business_invoices (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 invoice_type TEXT NOT NULL CHECK(invoice_type IN ('sales','purchase')),
 invoice_number TEXT NOT NULL, party_id TEXT NOT NULL, party_name TEXT NOT NULL,
 invoice_date TEXT NOT NULL, due_date TEXT,
 subtotal_paise INTEGER NOT NULL CHECK(subtotal_paise >= 0),
 tax_paise INTEGER NOT NULL DEFAULT 0 CHECK(tax_paise >= 0),
 total_paise INTEGER NOT NULL CHECK(total_paise > 0),
 paid_paise INTEGER NOT NULL DEFAULT 0 CHECK(paid_paise >= 0 AND paid_paise <= total_paise),
 status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN ('unpaid','partial','paid','cancelled')),
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,invoice_type,invoice_number)
);
CREATE TABLE IF NOT EXISTS business_invoice_items (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 invoice_id TEXT NOT NULL REFERENCES business_invoices(id) ON DELETE CASCADE,
 description TEXT NOT NULL, quantity REAL NOT NULL CHECK(quantity > 0),
 unit_price_paise INTEGER NOT NULL CHECK(unit_price_paise >= 0),
 line_total_paise INTEGER NOT NULL CHECK(line_total_paise >= 0)
);
CREATE TABLE IF NOT EXISTS business_invoice_payments (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 invoice_id TEXT NOT NULL REFERENCES business_invoices(id) ON DELETE CASCADE,
 payment_date TEXT NOT NULL, amount_paise INTEGER NOT NULL CHECK(amount_paise > 0),
 method TEXT NOT NULL CHECK(method IN ('cash','bank','upi','card','cheque','other')),
 reference TEXT, created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_business_invoices_tenant_type_date ON business_invoices(tenant_id,invoice_type,invoice_date);
CREATE INDEX IF NOT EXISTS idx_business_invoice_payments_tenant_date ON business_invoice_payments(tenant_id,payment_date);
CREATE INDEX IF NOT EXISTS idx_business_invoice_items_invoice ON business_invoice_items(invoice_id);
