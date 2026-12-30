CREATE TABLE IF NOT EXISTS gst_adjustment_notes (
 id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 invoice_id TEXT NOT NULL, note_type TEXT NOT NULL CHECK(note_type IN ('credit','debit')),
 note_number TEXT NOT NULL,note_date TEXT NOT NULL,reason TEXT NOT NULL,
 taxable_paise INTEGER NOT NULL CHECK(taxable_paise>0),
 cgst_paise INTEGER NOT NULL DEFAULT 0,sgst_paise INTEGER NOT NULL DEFAULT 0,igst_paise INTEGER NOT NULL DEFAULT 0,
 total_paise INTEGER NOT NULL CHECK(total_paise>0),created_by TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(tenant_id,note_type,note_number),
 FOREIGN KEY(invoice_id,tenant_id) REFERENCES business_invoices(id,tenant_id)
);
CREATE INDEX IF NOT EXISTS idx_gst_notes_invoice ON gst_adjustment_notes(tenant_id,invoice_id,note_date);
