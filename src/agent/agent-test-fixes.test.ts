// From the agent test run of 5 Dec 2026: six agents ran the answer key
// through the MCP tools and every number came out right, but they could not
// say which rows a count meant, could not see what a fix would write without
// applying it, and the history did not connect a fixed copy to its original.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchFiles } from "./match";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { applyFix, dryRunFix } from "./fix";
import { checkLanded } from "./landed";
import { checkSource } from "./check";
import { loadRules } from "./rules";
import { WITHHELD } from "./profile";
import type { Rules } from "./types";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sift-agentfix-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const copy = (name: string) => {
  const p = join(dir, `${Math.random().toString(36).slice(2, 8)}-${name}`);
  copyFileSync(at(name), p);
  return p;
};

describe("listKeys on sift_match", () => {
  const request = {
    left: { file: at("invoices.csv"), key: "invoice_no" },
    right: { file: at("payments.csv"), key: "invoice_no" },
    listKeys: 10,
    checks: [{ name: "paid", rows: "left" as const, where: { matched: true } }],
  };
  it("lists the keys on one side only, and each check's customers", () => {
    const m = matchFiles(request);
    expect(m.rightOnlyKeys).toEqual({ total: 2, values: ["INV-1999", "inv-2005"], more: 0 });
    expect(m.leftOnlyKeys).toMatchObject({ total: 6, more: 0 });
    expect((m.leftOnlyKeys as { values: string[] }).values).toHaveLength(6);
    expect(m.checks[0].keys).toMatchObject({ total: 6 });
  });
  it("the DuckDB engine lists the same keys", async () => {
    const m = matchFiles(request);
    const d = await duckMatch({
      ...request,
      left: { source: { type: "file", path: request.left.file }, key: "invoice_no" },
      right: { source: { type: "file", path: request.right.file }, key: "invoice_no" },
    });
    expect(d.leftOnlyKeys).toEqual(m.leftOnlyKeys);
    expect(d.rightOnlyKeys).toEqual(m.rightOnlyKeys);
    expect(d.checks[0].keys).toEqual(m.checks[0].keys);
  });
  it("caps the list and says how many more there are", () => {
    const m = matchFiles({
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("product_accounts.csv"), key: "account_id" },
      listKeys: 5,
    });
    expect(m.rightOnlyKeys).toMatchObject({ total: 140, more: 135 });
    const shown = (m.rightOnlyKeys as { values: string[] }).values;
    expect(shown).toEqual([...shown].sort());
  });
  it("withholds personal keys unless the person agreed", () => {
    const ask = {
      left: { file: at("workshop_registrations.csv"), key: "email" },
      right: { file: at("workshop_checkins.csv"), key: "email" },
      listKeys: 10,
    };
    expect(matchFiles(ask).rightOnlyKeys).toMatchObject({ withheld: WITHHELD });
    expect(matchFiles({ ...ask, allowPersonalFields: true }).rightOnlyKeys).toHaveProperty("values");
  });
  it("refuses a list size outside 1 to 100", () => {
    expect(() => matchFiles({ ...request, listKeys: 0 })).toThrow(/1 to 100/);
    expect(() => matchFiles({ ...request, listKeys: 101 })).toThrow(/1 to 100/);
  });
  it("no list unless asked", () => {
    const m = matchFiles({ ...request, listKeys: undefined });
    expect(m).not.toHaveProperty("leftOnlyKeys");
    expect(m.checks[0]).not.toHaveProperty("keys");
  });
});

describe("listKeys on sift_count", () => {
  const ask = {
    where: { field: "renewal_date", op: "due_within_days" as const, value: 30 },
    asOf: "2026-11-01", listKeys: 10, keyField: "member_id",
  };
  it("lists the IDs of the rows counted", async () => {
    const c = countFile(at("renewals_due.csv"), {}, ask);
    expect(c.where!.count).toBe(3);
    expect(c.where!.keys).toEqual({ total: 3, values: ["M-01", "M-02", "M-07"], more: 0 });
    const d = await duckCount({ type: "file", path: at("renewals_due.csv") }, {}, ask);
    expect(d.where!.keys).toEqual(c.where!.keys);
  });
  it("uses row_id_field when no keyField is given, and asks for one when there is neither", () => {
    const { keyField: _, ...noField } = ask;
    expect(countFile(at("renewals_due.csv"), { row_id_field: "member_id" }, noField).where!.keys).toMatchObject({ total: 3 });
    expect(() => countFile(at("renewals_due.csv"), {}, noField)).toThrow(/keyField/);
  });
});

describe("dry run: which rows would change", () => {
  const rules: Rules = { row_id_field: "sku", hands_off: ["sku"], guardrails: { stop_if_share_of_rows_changed_over: 0.2 } };
  it("lists the rows by row number and ID, with no values unless asked", () => {
    const d = dryRunFix(copy("price_list.csv"), "number", rules, { column: "price", params: { op: "add", value: "+10%" } });
    expect(d.guardrail.wouldStop).toBe(true);
    expect(d.changedRows).toHaveLength(8);
    expect(d.changedRows[0]).toEqual({ row: 1, recordId: "SKU-001" });
  });
  it("with showValues, gives the value before and after, without applying or raising the limit", () => {
    const d = dryRunFix(copy("price_list.csv"), "number", rules, { column: "price", params: { op: "add", value: "+10%" }, showValues: true });
    expect(d.changedRows[0]).toEqual({ row: 1, recordId: "SKU-001", from: "10.00", to: "11.00" });
    expect(d.filesWritten).toEqual([]);
  });
  it("never shows the values of a personal column", () => {
    const companies = loadRules(root("rules.companies.json"));
    const d = dryRunFix(copy("landed_crm_contacts.csv"), "phone", companies, { showValues: true });
    expect(d.changedRows.map((r) => r.recordId)).toEqual(["CRM-003", "CRM-007", "CRM-011", "CRM-016", "CRM-022"]);
    expect(d.changedRows.every((r) => r.from === undefined && r.to === undefined)).toBe(true);
    expect(d.changedValuesWithheld).toMatch(/personal/);
  });
});

describe("landed check names the records that landed", () => {
  it("as well as the ones that didn't", () => {
    const companies = loadRules(root("rules.companies.json"));
    const f = copy("landed_crm_contacts.csv");
    const a = applyFix(f, "phone", companies, { dryRunId: dryRunFix(f, "phone", companies).dryRunId });
    if (a.status !== "applied") throw new Error("expected applied");
    const r = checkLanded(a.receiptPath, at("landed_crm_reexport.csv"));
    expect(r.landedRows.map((x) => x.recordId)).toEqual(["CRM-003", "CRM-022"]);
    expect(r.notLanded.map((x) => x.recordId).sort()).toEqual(["CRM-007", "CRM-011", "CRM-016"]);
  });
});

describe("history across a fix", () => {
  const rules = loadRules(root("rules.contacts.json"));
  it("compares the fixed copy with the file the fix started from", async () => {
    const history = join(dir, "fix-history.jsonl");
    const list = copy("outreach_prospects.csv");
    const first = await checkSource({ file: list, history }, rules);
    expect(first.sincePrevious).toBeNull();
    expect(first.historyNote).toMatch(/baseline/);
    const fixed = applyFix(list, "email", rules, { dryRunId: dryRunFix(list, "email", rules).dryRunId });
    if (fixed.status !== "applied") throw new Error("expected applied");
    const second = await checkSource({ file: fixed.outputPath, history }, rules);
    expect(second.sincePrevious!.source).toBe(list);
    const moved = Object.fromEntries(second.sincePrevious!.changes.map((c) => [c.name, [c.before, c.after]]));
    expect(moved["not_standard.email"]).toEqual([117, 21]);
    expect(moved.duplicates).toEqual([26, 27]);
  });
  it("says why there is nothing to compare with", async () => {
    const history = join(dir, "other-history.jsonl");
    await checkSource({ file: copy("outreach_prospects.csv"), history }, rules);
    const r = await checkSource({ file: copy("outreach_prospects.csv"), history }, rules);
    expect(r.sincePrevious).toBeNull();
    expect(r.historyNote).toMatch(/No earlier run of/);
  });
});

describe("a rules file whose row_id_field the file doesn't have", () => {
  it("says so in the dry run, and the receipt names no ID column", () => {
    const rules: Rules = { row_id_field: "SKU", guardrails: { stop_if_share_of_rows_changed_over: 0.9 } };
    const f = copy("supplier_products.csv");
    const d = dryRunFix(f, "strip_currency", rules, { column: "RRP" });
    expect(d.notes?.[0]).toMatch(/names SKU as row_id_field, but this file has no such column/);
    expect(d.changedRows[0].recordId).toBeNull();
    const a = applyFix(f, "strip_currency", rules, { column: "RRP", dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("expected applied");
    expect(JSON.parse(readFileSync(a.receiptPath, "utf8")).recordIdColumn).toBeNull();
  });
  it("no note when the column is there", () => {
    const rules: Rules = { row_id_field: "sku", guardrails: { stop_if_share_of_rows_changed_over: 0.9 } };
    expect(dryRunFix(copy("price_list.csv"), "trim", rules, { column: "product" }).notes).toBeUndefined();
  });
});
