CREATE TABLE IF NOT EXISTS gst_registrations (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
 legal_name TEXT NOT NULL,gstin TEXT NOT NULL,state_code TEXT NOT NULL CHECK(length(state_code)=2),
 state_name TEXT NOT NULL,registration_type TEXT NOT NULL DEFAULT 'regular' CHECK(registration_type IN ('regular','composition','unregistered')),
 filing_frequency TEXT NOT NULL DEFAULT 'monthly' CHECK(filing_frequency IN ('monthly','quarterly')),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE business_invoices ADD COLUMN gst_type TEXT NOT NULL DEFAULT 'intra' CHECK(gst_type IN ('intra','inter','exempt'));
ALTER TABLE business_invoices ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoices ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoices ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoices ADD COLUMN place_of_supply TEXT;
ALTER TABLE business_invoice_items ADD COLUMN hsn_sac TEXT;
ALTER TABLE business_invoice_items ADD COLUMN gst_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK(gst_rate_bps>=0 AND gst_rate_bps<=2800);
ALTER TABLE business_invoice_items ADD COLUMN taxable_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoice_items ADD COLUMN cgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoice_items ADD COLUMN sgst_paise INTEGER NOT NULL DEFAULT 0;
ALTER TABLE business_invoice_items ADD COLUMN igst_paise INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_gst_invoice_period ON business_invoices(tenant_id,invoice_type,invoice_date,status);
