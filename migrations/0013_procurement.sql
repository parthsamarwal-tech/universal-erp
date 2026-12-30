CREATE TABLE IF NOT EXISTS procurement_requisitions (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 requisition_no TEXT NOT NULL,requested_by TEXT REFERENCES user_accounts(uid),needed_by TEXT,department TEXT,notes TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','ordered','cancelled')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(tenant_id,requisition_no)
);
CREATE TABLE IF NOT EXISTS procurement_quotations (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 requisition_id TEXT REFERENCES procurement_requisitions(id) ON DELETE SET NULL,
 vendor_id TEXT NOT NULL REFERENCES purchase_vendors(id),quotation_no TEXT NOT NULL,quotation_date TEXT NOT NULL,
 valid_until TEXT,total_paise INTEGER NOT NULL CHECK(total_paise>=0),notes TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(tenant_id,quotation_no)
);
CREATE TABLE IF NOT EXISTS procurement_orders (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 po_number TEXT NOT NULL,vendor_id TEXT NOT NULL REFERENCES purchase_vendors(id),quotation_id TEXT REFERENCES procurement_quotations(id),
 order_date TEXT NOT NULL,expected_date TEXT,total_paise INTEGER NOT NULL CHECK(total_paise>0),
 status TEXT NOT NULL DEFAULT 'pending_approval' CHECK(status IN ('pending_approval','approved','rejected','part_received','received','cancelled')),
 approved_by TEXT REFERENCES user_accounts(uid),approved_at TEXT,notes TEXT,created_by TEXT REFERENCES user_accounts(uid),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(tenant_id,po_number)
);
CREATE TABLE IF NOT EXISTS procurement_order_items (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 order_id TEXT NOT NULL REFERENCES procurement_orders(id) ON DELETE CASCADE,
 product_id TEXT NOT NULL REFERENCES inventory_products(id),description TEXT NOT NULL,quantity REAL NOT NULL CHECK(quantity>0),
 received_quantity REAL NOT NULL DEFAULT 0 CHECK(received_quantity>=0),unit_price_paise INTEGER NOT NULL CHECK(unit_price_paise>=0)
);
CREATE TABLE IF NOT EXISTS procurement_grns (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 grn_number TEXT NOT NULL,order_id TEXT NOT NULL REFERENCES procurement_orders(id),warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id),
 received_date TEXT NOT NULL,notes TEXT,created_by TEXT REFERENCES user_accounts(uid),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(tenant_id,grn_number)
);
CREATE TABLE IF NOT EXISTS procurement_grn_items (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 grn_id TEXT NOT NULL REFERENCES procurement_grns(id) ON DELETE CASCADE,
 order_item_id TEXT NOT NULL REFERENCES procurement_order_items(id),quantity REAL NOT NULL CHECK(quantity>0)
);
CREATE TABLE IF NOT EXISTS procurement_returns (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 return_number TEXT NOT NULL,grn_id TEXT NOT NULL REFERENCES procurement_grns(id),
 product_id TEXT NOT NULL REFERENCES inventory_products(id),warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id),
 quantity REAL NOT NULL CHECK(quantity>0),return_date TEXT NOT NULL,reason TEXT NOT NULL,
 created_by TEXT REFERENCES user_accounts(uid),created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,return_number)
);
CREATE INDEX IF NOT EXISTS idx_proc_orders_tenant_status ON procurement_orders(tenant_id,status,order_date);
CREATE INDEX IF NOT EXISTS idx_proc_grns_order ON procurement_grns(tenant_id,order_id);
