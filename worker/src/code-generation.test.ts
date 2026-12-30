import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { codeDateParts, renderGeneratedCode } from "./code-generation.ts";

const base = {
  id: "setting-1", tenant_id: "tenant-1", entity_key: "student", module_key: "admissions",
  submodule_key: null, label: "Student", enabled: 1, prefix: "STU", suffix: "",
  module_prefix: "", company_prefix: "", branch_prefix: "", include_year: "none",
  date_format: "", separator: "-", padding: 4, reset_frequency: "never",
  custom_pattern: null, allow_manual_override: 0
};

test("serial is padded and default code parts are joined consistently", () => {
  assert.equal(renderGeneratedCode(base, 7, { company: "", branch: "", year: "", date: "" }), "STU-0007");
});

test("custom patterns render supported tokens and leave unknown tokens untouched", () => {
  const setting = { ...base, custom_pattern: "{prefix}/{company}/{year}/{sequence}/{suffix}/{unknown}" };
  assert.equal(renderGeneratedCode(setting, 23, { company: "ACME", branch: "NORTH", year: "2026", date: "" }), "STU/ACME/2026/0023//{unknown}");
});

test("calendar and financial year values use UTC and Indian financial-year boundary", () => {
  const march = codeDateParts(new Date("2026-03-31T23:30:00Z"), "daily", "calendar", "DD-MM-YYYY");
  assert.deepEqual(march, { scope: "20260331", year: "2026", date: "31-03-2026" });
  const april = codeDateParts(new Date("2026-04-01T00:00:00Z"), "financial_year", "financial", "YY/MM");
  assert.deepEqual(april, { scope: "2026-27", year: "2026-27", date: "26/04" });
});

test("reset scopes are stable for daily, monthly, yearly and never", () => {
  const date = new Date("2026-12-30T10:00:00Z");
  assert.equal(codeDateParts(date, "daily", "none", "").scope, "20261230");
  assert.equal(codeDateParts(date, "monthly", "none", "").scope, "202612");
  assert.equal(codeDateParts(date, "yearly", "none", "").scope, "2026");
  assert.equal(codeDateParts(date, "never", "none", "").scope, "all");
});

test("D1 schema enforces tenant/entity code uniqueness and scoped sequence uniqueness", () => {
  const migration = readFileSync(new URL("../../migrations/0022_universal_code_generation.sql", import.meta.url), "utf8");
  assert.match(migration, /UNIQUE\s*\(tenant_id,\s*entity_key,\s*code\)/);
  assert.match(migration, /UNIQUE\s*\(tenant_id,\s*entity_key,\s*scope_key,\s*sequence_value\)/);
  assert.match(migration, /PRIMARY KEY\s*\(tenant_id,\s*entity_key,\s*scope_key\)/);
});

test("server allocator uses an atomic D1 upsert and persists reservation with record id", () => {
  const worker = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(worker, /ON CONFLICT\(tenant_id,entity_key,scope_key\) DO UPDATE SET next_value=code_generation_sequences\.next_value\+1[\s\S]*?RETURNING next_value-1 AS allocated/);
  assert.match(worker, /INSERT INTO generated_codes[\s\S]*?record_id,status,reserved_by,assigned_at/);
  assert.match(worker, /prepareGeneratedCode\(/);
});


test("branch assignment reads and writes are restricted to company owners and admins", () => {
  const worker = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const route = worker.slice(worker.indexOf("const memberBranchesMatch"), worker.indexOf("const memberRoleMatch"));
  assert.equal((route.match(/Only company Owner or Admin can/g) ?? []).length, 2);
  assert.match(route, /if \(!branchAdmin \|\| !\["owner", "admin"\]\.includes\(branchAdmin\.role\)\) return json\(\{ error: "Only company Owner or Admin can view branch assignments" \}, 403/);
  assert.match(route, /if \(!branchAdmin \|\| !\["owner", "admin"\]\.includes\(branchAdmin\.role\)\) return json\(\{ error: "Only company Owner or Admin can change branch assignments" \}, 403/);
});
