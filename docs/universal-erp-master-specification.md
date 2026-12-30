# Universal ERP — Master Implementation Specification

This is the canonical implementation contract combining the owner-provided 21-section Ultimate Master Prompt in [ultimate-master-prompt.md](./ultimate-master-prompt.md) with the Universal Auto Code Generation Engine requirement.

## Preservation and architecture
Preserve the current React + Firebase Authentication + Cloudflare Worker + D1 stack, all valid IDs, existing records, relationships, routes, business logic and working behavior. Do not use mock data as production data. Enforce tenant and branch isolation on the server. A phase is complete only after implementation, build, migration and applicable tests pass.

## Auto Code Generation Engine
Every applicable new master, registration, transaction, document and future entity must be assigned a unique permanent code from a centralized entity-key-based service. Entity keys cover Business & Organization, Masters, CRM/Sales, Purchase, Inventory, Manufacturing, Finance, HR, Logistics, Projects/Services, Quality/Compliance and Administration.

Configurable settings: prefix/suffix; module/submodule prefix; company/branch prefix; calendar/financial year; date token; sequential number; leading-zero padding; separator; Never/Daily/Monthly/Yearly/Financial-Year reset; custom pattern; enabled flag; and manual override policy.

Supported custom tokens: {prefix}, {module}, {company}, {branch}, {year}, {date}, {sequence}, {suffix}.

### Safety requirements
- Allocate only in the authenticated backend Worker.
- D1 atomic sequence allocation; unique constraints on tenant/entity/code and tenant/entity/scope/sequence.
- Tenant and branch scope resolved and authorized server-side.
- Reserved codes are never recycled, including cancellation, deletion or failed record creation.
- Code reservation must be linked to the business record in the same database transaction in each entity create API.
- Edit APIs preserve the existing code and never regenerate.
- Manual override requires explicit setting, permission, uniqueness validation and audit history.
- Lists, detail views, print/PDF, Excel, CSV and reports must read the persisted code.

## Implementation checklist for each entity
1. Resolve authenticated tenant and authorized branch.
2. Confirm active entity configuration.
3. Reserve code server-side.
4. Persist record and code together; mark reservation assigned.
5. Return persisted code from list/detail/report/export APIs.
6. Preserve code on edit.
7. Retain code reservation on cancellation/soft delete.
8. Add a unique constraint to the entity code field where applicable.
9. Test simultaneous requests, retries, scope isolation and edit preservation.

## Complete ERP acceptance
The linked 21-section master prompt remains mandatory for business types, full module/submodule architecture, sidebar, Add/Edit/View/List forms, tables, workflows, approvals, reporting, MIS, permissions, responsive/PWA, existing-system preservation, phased delivery and final QA. No module should be marked complete based on a placeholder or a plan alone.
