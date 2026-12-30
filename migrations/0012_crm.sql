CREATE TABLE IF NOT EXISTS crm_leads (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 title TEXT NOT NULL, company_name TEXT, contact_name TEXT NOT NULL, email TEXT, phone TEXT,
 source TEXT NOT NULL DEFAULT 'other', stage TEXT NOT NULL DEFAULT 'new' CHECK(stage IN ('new','qualified','proposal','negotiation','won','lost')),
 value_paise INTEGER NOT NULL DEFAULT 0 CHECK(value_paise>=0), next_follow_up TEXT, notes TEXT,
 assigned_uid TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS crm_activities (
 id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 lead_id TEXT NOT NULL REFERENCES crm_leads(id) ON DELETE CASCADE,
 activity_type TEXT NOT NULL CHECK(activity_type IN ('call','email','meeting','note','task')),
 subject TEXT NOT NULL, activity_date TEXT NOT NULL, notes TEXT,
 created_by TEXT REFERENCES user_accounts(uid) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_crm_leads_tenant_stage ON crm_leads(tenant_id,stage,created_at);
CREATE INDEX IF NOT EXISTS idx_crm_activities_lead_date ON crm_activities(tenant_id,lead_id,activity_date);
