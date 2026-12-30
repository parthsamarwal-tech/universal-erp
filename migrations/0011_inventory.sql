CREATE TABLE IF NOT EXISTS inventory_categories (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,code), UNIQUE(tenant_id,name)
);
CREATE TABLE IF NOT EXISTS inventory_warehouses (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 code TEXT NOT NULL, name TEXT NOT NULL, address TEXT,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,code)
);
CREATE TABLE IF NOT EXISTS inventory_products (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 sku TEXT NOT NULL, name TEXT NOT NULL, category_id TEXT REFERENCES inventory_categories(id),
 unit TEXT NOT NULL DEFAULT 'pcs', reorder_level REAL NOT NULL DEFAULT 0 CHECK(reorder_level>=0),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,sku)
);
CREATE TABLE IF NOT EXISTS inventory_stock_movements (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 product_id TEXT NOT NULL REFERENCES inventory_products(id), warehouse_id TEXT NOT NULL REFERENCES inventory_warehouses(id),
 movement_type TEXT NOT NULL CHECK(movement_type IN ('opening','in','out','transfer_in','transfer_out')),
 quantity REAL NOT NULL CHECK(quantity>0), unit_cost_paise INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paise>=0),
 reference TEXT, notes TEXT, related_movement_id TEXT, created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_inventory_products_tenant ON inventory_products(tenant_id,status);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_stock ON inventory_stock_movements(tenant_id,product_id,warehouse_id);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_date ON inventory_stock_movements(tenant_id,created_at);
