# Excel module field import contract

Source workbook: Universal_Business_ERP_All_Module_Field_Names.xlsx

The workbook's authoritative source is the `All Module Fields` worksheet:
- Header columns: Module, Screen / Submodule, Field Names (screen-specific), Common System Fields (where applicable)
- 514 data rows, 42 module categories, 43 worksheets total.
- Field names are comma-separated in the source cells.

## Import rules
1. Import every data row from `All Module Fields`; do not infer fields from sheet names or silently omit rows.
2. Preserve source module name, screen/submodule name, field label, and source order.
3. Create a stable normalized key from each label; preserve the original label as display text.
4. Add common system fields as metadata, not user-editable business fields. Avoid duplicating common fields when the same label appears in a screen-specific list.
5. Infer input type conservatively: date-like labels -> date; email -> email; phone/mobile -> tel; URL/website -> url; amount/price/rate/quantity/percentage/limit/balance/value/cost -> decimal; count/days/number -> number; remarks/description/notes/address -> textarea; status/type/category/source/priority/mode/currency/state/country/unit -> select only when an options catalog exists, otherwise text; all others -> text.
6. Do not invent dropdown options. Store option catalog as empty until approved master data is connected.
7. Validate requiredness only where explicitly defined by source or approved business rules; do not mark every field required.
8. Preserve tenant_id and branch_id scoping on records; enforce authorization server-side.
9. Import must be idempotent: stable IDs/keys and upsert semantics; report inserted, updated, skipped, and rejected counts.
10. Existing purpose-built modules remain authoritative for their workflows. Generic dynamic screens must not duplicate or bypass finance, inventory, payroll, GST, approvals, or invitation security rules.

## Rollout acceptance
- All 514 rows imported and reconciled against source.
- Every screen/submodule is navigable.
- Add, view, edit, soft-delete/restore and search work with tenant isolation.
- Common audit metadata is system-managed.
- Attachments use controlled storage references, not arbitrary client paths.
- Role permissions are enforced by API, not merely hidden in UI.
- Import errors and unsupported field types are reported without partial silent loss.

This document is a rollout contract, not a claim that the dynamic UI/API or workbook data import is already complete.
