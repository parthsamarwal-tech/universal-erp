# Universal ERP — Implementation Audit & Delivery Tracker

Audit baseline: `main` branch at the time this document was created.
Specification: user-provided Ultimate Master Development Prompt.

## Verified current foundation
- Frontend: React 19, TypeScript, Vite.
- Identity: Firebase Authentication; Worker verifies Firebase ID tokens.
- API/backend: Cloudflare Workers.
- Operational database: Cloudflare D1 (production and separate preview binding configured in Wrangler).
- Existing UI modules imported by `src/App.tsx`: User Management, Employee Management, Attendance, Payroll, Finance, Financial Statements, Receivables Ageing, Fixed Assets, GST, Sales/Purchase, Inventory, CRM, Procurement, Module Catalogue, Code Generation Settings.
- Existing migrations cover tenant core, audit logs, branch membership, role permissions, HR, payroll, accounting, sales/purchase, inventory, CRM, procurement, GST, financial statements, fixed assets, financial-year opening balances, workbook-driven module records, and code generation.
- Worker contains authenticated tenant/admin endpoints and module-specific endpoints; this is not yet evidence that every prompt workflow is implemented end-to-end.

## Confirmed gaps from repository inspection
- README explicitly describes the repository as a multi-tenant ERP foundation and identifies projects/industry packages as planned.
- README identifies missing or incomplete capabilities including verified email/MFA policy, rate limiting/abuse protection, invitation expiry/revocation, secure email delivery, owner transfer, granular module permissions, tenant suspension enforcement, audit coverage, backups and restore drills.
- The current App imports a limited set of module screens; there is no React Router / route framework detected in `src/App.tsx`.
- No shared universal table/data-grid component or universal dynamic form engine was detected in the App entry point.
- Industry-specific workflows, POS, e-commerce, healthcare, education, hospitality, agriculture and advanced supply chain must not be marked complete until implemented and tested.
- Branch membership records exist, but a full audit is required to prove branch scoping on every branch-owned read/write endpoint.

## Delivery rules
1. Preserve Firebase, Cloudflare Workers, D1, production bindings, existing IDs, tenant data and working features.
2. No destructive production migration without a reviewed backup/restore plan.
3. No fake/demo data presented as production metrics.
4. No module marked complete solely because a menu item or screen exists.
5. Each implementation phase must have code changes, migration review (if applicable), tests, CI evidence and deployment verification.
6. Deploy only after CI and migration safety checks pass; verify production health after deployment.

## Phase tracker

| Phase | Scope | Status |
|---|---|---|
| 1 | Repository, infrastructure, module and API inventory | In progress |
| 2 | Database schema, data ownership, tenant/branch isolation audit | Pending |
| 3 | Global design tokens and shared UI components | Pending |
| 4 | Application shell, routing, navigation and responsive behavior | Pending |
| 5 | Super Admin portal | Partial — audit required |
| 6 | Company Admin portal | Partial — audit required |
| 7 | Organization and master data | Partial — audit required |
| 8 | CRM, Sales and Purchase | Partial — audit required |
| 9 | Inventory and Warehouse | Partial — audit required |
| 10 | Manufacturing and Quality | Not verified / likely missing |
| 11 | Finance, Accounting and GST | Partial — audit required |
| 12 | HRMS and Payroll | Partial — audit required |
| 13 | Logistics, Projects and Customer Support | Not verified / likely missing |
| 14 | MIS, analytics and reporting | Partial — audit required |
| 15 | Universal Add/Edit/View form engine | Pending |
| 16 | Approvals, automation and notifications | Pending |
| 17 | RBAC, tenant and branch isolation | Pending |
| 18 | Responsive mobile and PWA | Pending |
| 19 | End-to-end QA, security and performance | Pending |
| 20 | Production deployment and live verification | Existing deployment; re-verify after each release |

## Immediate next audit tasks
- Inventory every Worker route and map it to permission checks and tenant ownership.
- Inventory every D1 table, its tenant key, branch key, foreign keys and indexes.
- Identify tables without branch ownership and document whether they are company-wide by design.
- Test cross-company and cross-branch negative access.
- Map each frontend screen to real API operations and database tables.
- Create a module-by-module implementation matrix for list, create, edit, detail, delete, filters, exports, reports and approvals.

## Acceptance status
Nothing in this tracker is declared fully complete until implementation and verification evidence is attached.


## Phase 1 — database and tenant/branch security audit findings

Static audit of the migration files and Worker source on `main` found:

### Tenant isolation
- Core tenant tables use tenant IDs and the Worker has a central active-membership check for tenant-scoped routes.
- The source contains many tenant predicates; this is a positive baseline, but static counts are not proof that every route is safe.
- Tenant suspension handling must be checked on all tenant-scoped routes. README itself lists tenant suspension enforcement as an outstanding security item.

### Branch isolation — high-priority gap
- `branch_members` stores user-to-branch assignments.
- `employees.branch_id` and `erp_module_records.branch_id` exist, but their migration definitions do not declare a foreign key to a branch in the same tenant.
- Many operational tables (attendance, leave, payroll, invoices, inventory, CRM, procurement, finance, assets and GST) do not have a branch_id column in their initial schema.
- Worker source inspection found branch assignment endpoints, but no branch_id equality predicates in its SQL statements. This means branch assignments are not currently proven to restrict module reads/writes.
- `branch_members` has a foreign key for (tenant_id, uid) to tenant_members, but its branch reference is only branch_id -> branches.id. A composite tenant/branch constraint is not present in the migration.
- Do not simply add filters to all tables: first classify records as company-wide or branch-owned, then add safe branch ownership and constraints to branch-owned tables.

### Required Phase 1 remediation before declaring secure
1. Inventory every route, method, SQL statement and resource ownership model.
2. Add tenant-consistent branch constraints (including composite uniqueness/FKs where SQLite/D1 permits) after checking existing production data for orphan/mismatched references.
3. Define branch scope for each operational table and module; keep genuinely company-wide master data company-wide.
4. Enforce branch authorization for list/detail/create/update/delete and nested workflow actions, including validation that submitted branch IDs belong to the current tenant and that users are assigned to them.
5. Ensure updates/deletes verify the existing record's tenant and branch before mutation.
6. Add tests for two branches in one tenant, cross-branch read/write denial, unassigned users, owner/admin company-wide access, and cross-tenant denial.
7. Run read-only production diagnostics first; do not apply schema changes until a backup and migration/rollback plan is verified.

### Phase 1 status
`Audit findings documented — remediation pending`. Phase 1 is not marked complete because branch isolation has not yet been enforced or tested end-to-end.


### Production D1 read-only inventory (verified 2026-12-30)
Database: `universal-erp-db` (production D1 binding). These were read-only SELECT/count checks; no records were changed.
- 56 application/system tables are present.
- 2 tenant/company rows and 2 branch rows are present.
- 6 company membership rows are present.
- 0 branch assignment rows are currently present in `branch_members`.
- 0 employee rows are currently present in `employees`.
- 0 active (not soft-deleted) workbook-driven module records are currently present in `erp_module_records`.
- 17 audit log rows are present.

These counts are a snapshot, not a statement that the entire ERP has no data: module-specific business tables were not all counted in this first pass. The empty branch assignment table means branch-scoped access has no populated assignment evidence to validate against yet.

### Additional Worker authorization observation
- For non-super-admin users, the central scoped-tenant guard joins `tenant_members` to `tenants` and requires both active membership and active tenant status.
- Super Admin is exempt from that central membership guard; this may be intentional for platform administration, but tenant suspension must still be explicitly enforced on tenant business-data endpoints. Route-by-route review is required before treating this as safe.
