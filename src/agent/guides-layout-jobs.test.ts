// Guides beyond customer lists: a bank export into a statement import layout,
// a supplier's products into a shop's product CSV layout, expense categories
// tidied with a lookup table, big refunds and orders marked for review, rent
// payments matched to tenants, and tenancies ending soon with no renewal.
// Every number on those pages comes from here. Expected values were worked
// out by hand (and with Python's csv and decimal modules) from the fixtures,
// row by row, before Sift was run, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Papa from "papaparse";
import { applyFix, dryRunFix, undoFix } from "./fix";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { matchFiles, type MatchCheck, type MatchRequest } from "./match";
import { reshape, type Mapping } from "./reshape";
import { at } from "./answerkey.testutil";
import type { Rules } from "./types";

const rulesFile = (f: string): Rules => JSON.parse(readFileSync(at(f), "utf8"));

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function copy(src: string) {
  const dir = mkdtempSync(join(tmpdir(), "sift-guides-layout-"));
  dirs.push(dir);
  const file = join(dir, basename(src));
  copyFileSync(src, file);
  return file;
}
const column = (path: string, name: string) => {
  const rows = Papa.parse<string[]>(readFileSync(path, "utf8").trim()).data;
  const c = rows[0].indexOf(name);
  return rows.slice(1).map((r) => r[c]);
};
function applied(file: string, fix: string, rules: Rules, spec: { column: string; params?: Record<string, unknown> }) {
  const d = dryRunFix(file, fix, rules, spec);
  const a = applyFix(file, fix, rules, { ...spec, dryRunId: d.dryRunId });
  if (a.status !== "applied") throw new Error(`should apply: ${a.reason}`);
  return { d, a };
}

// --- 1. Bank export into a statement import layout ---------------------------

describe("guide: get a bank export into Xero's statement import layout", () => {
  const BANK = at("bank_statement_nov.csv");
  const TEMPLATE = at("xero_statement_template.csv");
  const rules = rulesFile("rules.bank-statement.json");
  const MAPPING: Mapping = { Date: "Date", Amount: "Amount", Payee: "Counterparty", Description: "Details", Reference: "Ref" };

  it("proposes only, writing nothing, until a mapping is agreed", async () => {
    const r = await reshape({ file: copy(BANK), template: TEMPLATE });
    if (r.status !== "proposed") throw new Error("should propose");
    expect(r.filesWritten).toEqual([]);
    // Date and Amount by name; Payee, Description and Reference by the usual bank-export names.
    expect(r.mappingToConfirm).toEqual(MAPPING);
    expect(r.proposal.find((p) => p.target === "Payee")).toMatchObject({ source: "Counterparty", reason: "synonym" });
  });

  it("16 lines in and out; 2 blockers (a blank date, a blank amount), 2 amounts not numbers, 1 date either way round", async () => {
    const r = await reshape({ file: copy(BANK), template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    expect(r).toMatchObject({ rowsIn: 16, rowsOut: 16, unusedSourceColumns: ["Type", "Balance"] });
    expect(r.readiness).toMatchObject({ ready: false, fromTemplateData: true, blockers: 2, warnings: 2 });
    expect(r.readiness.issues.map((i) => [i.target, i.kind, i.rows, i.blocker, i.sourceColumn])).toEqual([
      ["Date", "required", 1, true, "Date"],
      ["Date", "ambiguous_date", 1, false, "Date"],
      ["Amount", "required", 1, true, "Amount"],
      ["Amount", "type", 2, false, "Amount"],
    ]);
    expect(readFileSync(r.outputPath!, "utf8").split("\n")[0]).toBe("Date,Amount,Payee,Description,Reference");
  });

  it("then date_format (day first, DD/MM/YYYY): 14 change, 1 already right, 1 blank; strip_currency: 5 change, 1 flagged", async () => {
    const r = await reshape({ file: copy(BANK), template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    const original = readFileSync(r.outputPath!);
    const dates = applied(r.outputPath!, "date_format", rules, { column: "Date", params: { to: "DD/MM/YYYY", order: "day_first" } });
    expect(dates.d).toMatchObject({ rowsIn: 16, wouldChange: 14, flagged: 0, alreadyFine: 1, blank: 1, shareChanged: 0.875 });
    const money = applied(dates.a.outputPath, "strip_currency", rules, { column: "Amount" });
    expect(money.d).toMatchObject({ wouldChange: 5, flagged: 1, alreadyFine: 9, blank: 1 });
    expect(money.d.flagReasons).toEqual({ "has a currency symbol but is not a plain amount": 1 });
    expect(column(money.a.outputPath, "Date")).toEqual([
      "01/11/2026", "02/11/2026", "03/11/2026", "04/11/2026", "05/11/2026", "06/11/2026", "09/11/2026", "10/11/2026",
      "11/11/2026", "13/11/2026", "16/11/2026", "18/11/2026", "20/11/2026", "23/11/2026", "", "27/11/2026",
    ]);
    expect(column(money.a.outputPath, "Amount")).toEqual([
      "", "-1250.00", "-62.40", "2400.00", "-18.75", "-£24.00", "980.00", "-112.30",
      "640.00", "-14.20", "-3105.60", "-6.00", "12.50", "-48.99", "-7.80", "1150.00",
    ]);
    // Undo both, newest first: the reshaped file comes back byte for byte.
    expect(undoFix(money.a.receiptPath).matchesOriginal).toBe(true);
    const u = undoFix(dates.a.receiptPath);
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });
});

// --- 2. Supplier products into a product CSV layout ---------------------------

describe("guide: get a supplier's product list into Shopify's product CSV", () => {
  const SUPPLIER = at("supplier_products.csv");
  const TEMPLATE = at("shopify_product_template.csv");
  const rules = rulesFile("rules.shopify-products.json");
  const MAPPING: Mapping = {
    Title: "Product name", "URL handle": null, Description: "Description", Vendor: "Brand", Type: "Category", Tags: null,
    "Published on online store": { value: "false" }, Status: { value: "draft" }, SKU: "Item code", Price: "RRP",
    "Compare-at price": null, "Inventory quantity": "Stock",
  };

  it("the proposal pairs Price with RRP, the shop price, never Trade price; Title is left for the person", async () => {
    const r = await reshape({ file: copy(SUPPLIER), template: TEMPLATE });
    if (r.status !== "proposed") throw new Error("should propose");
    expect(r.proposal.find((p) => p.target === "Price")).toMatchObject({ source: "RRP", reason: "synonym" });
    expect(r.mappingToConfirm).toMatchObject({ Description: "Description", Vendor: "Brand", Type: "Category", SKU: "Item code", Price: "RRP", "Inventory quantity": "Stock", Title: null });
    expect(r.proposal.filter((p) => p.source !== null).map((p) => p.target)).toEqual(["Description", "Vendor", "Type", "SKU", "Price", "Inventory quantity"]);
  });

  it("12 products in and out; 1 blank title (the blocker), 11 prices and 2 stock counts not numbers", async () => {
    const r = await reshape({ file: copy(SUPPLIER), template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    expect(r).toMatchObject({ rowsIn: 12, rowsOut: 12, unusedSourceColumns: ["Trade price"] });
    expect(r.blankTargets).toEqual(["URL handle", "Tags", "Compare-at price"]);
    expect(r.readiness).toMatchObject({ ready: false, blockers: 1, warnings: 2 });
    expect(r.readiness.issues.map((i) => [i.target, i.kind, i.rows, i.blocker, i.sourceColumn])).toEqual([
      ["Title", "required", 1, true, "Product name"],
      ["Price", "type", 11, false, "RRP"],
      ["Inventory quantity", "type", 2, false, "Stock"],
    ]);
  });

  it("strip_currency on Price: 10 change, 1 already plain, 1 flagged (POA); undo is exact", async () => {
    const r = await reshape({ file: copy(SUPPLIER), template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    const original = readFileSync(r.outputPath!);
    const { d, a } = applied(r.outputPath!, "strip_currency", rules, { column: "Price" });
    expect(d).toMatchObject({ rowsIn: 12, wouldChange: 10, flagged: 1, alreadyFine: 1, blank: 0 });
    expect(d.flagReasons).toEqual({ "not an amount": 1 });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["FP-JG-03"]);
    expect(column(a.outputPath, "Price")).toEqual(["24.99", "39.00", "14.50", "9.99", "22.00", "16.00", "12.00", "18.00", "POA", "28.00", "8.50", "19.95"]);
    const u = undoFix(a.receiptPath);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });

  it("after the price fix, only the title blocker and the 2 stock counts are left", async () => {
    const r = await reshape({ file: copy(SUPPLIER), template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    const { a } = applied(r.outputPath!, "strip_currency", rules, { column: "Price" });
    const same: Mapping = Object.fromEntries(Object.keys(MAPPING).map((k) => [k, k]));
    const c = await reshape({ file: a.outputPath, template: TEMPLATE, mapping: same, checkOnly: true });
    if (c.status !== "checked") throw new Error("should check");
    expect(c.readiness.issues.map((i) => [i.target, i.kind, i.rows])).toEqual([
      ["Title", "required", 1],
      ["Price", "type", 1],
      ["Inventory quantity", "type", 2],
    ]);
  });
});

// --- 3. Expense categories with a lookup table -------------------------------

describe("guide: tidy expense categories before the accountant sees them", () => {
  const SPEND = at("card_spend_october.csv");
  const rules = rulesFile("rules.card-spend.json");
  const spec = { column: "category", params: { mapName: "accounts_categories" } };

  it("11 change, 5 already right, 3 flagged as not in the table, 1 blank; 55% within a 60% limit", () => {
    const d = dryRunFix(SPEND, "map_values", rules, spec);
    expect(d).toMatchObject({ rowsIn: 20, wouldChange: 11, flagged: 3, alreadyFine: 5, blank: 1, shareChanged: 0.55 });
    expect(d.guardrail.wouldStop).toBe(false);
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["CS-13", "CS-14", "CS-15"]);
  });

  it("apply and undo", () => {
    const file = copy(SPEND);
    const original = readFileSync(file);
    const { a } = applied(file, "map_values", rules, spec);
    expect(column(a.outputPath, "category")).toEqual([
      "Travel", "Travel", "Travel", "Meals", "Meals", "Meals", "Software", "Software", "Software", "Office supplies",
      "Office supplies", "Office supplies", "travel", "Postage", "Misc", "", "Travel", "Meals", "Travel", "Meals",
    ]);
    expect(readFileSync(undoFix(a.receiptPath).restoredPath).equals(original)).toBe(true);
  });
});

// --- 4. Big refunds and orders marked for review -----------------------------

describe("guide: flag big refunds and orders for review", () => {
  const TXNS = at("shop_transactions_nov.csv");
  const rules = rulesFile("rules.shop-review.json");
  const where = {
    any: [
      { all: [{ field: "type", op: "eq", value: "refund" }, { field: "amount", op: "gte", value: 100 }] },
      { all: [{ field: "type", op: "eq", value: "order" }, { field: "amount", op: "gte", value: 1000 }] },
    ],
  };
  const spec = { column: "review", params: { value: "check", where } };

  it("sift_count: 7 of 18 meet it, worth 5,465.00 (both engines)", async () => {
    const req = { where: where as never, sum: "amount" };
    const mem = countFile(TXNS, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: TXNS }, {}, req)).where!;
    expect(duck).toEqual(mem);
    expect(mem).toMatchObject({ count: 7, of: 18, sum: { total: 5465, values: 7, skipped: 0 } });
  });

  it("set_if dry run: 7 met, 6 change (1 already says check); 33.3% within a 40% limit", () => {
    const d = dryRunFix(TXNS, "set_if", rules, spec);
    expect(d).toMatchObject({ rowsIn: 18, wouldChange: 6, flagged: 0, alreadyFine: 1, blank: 11, details: { conditionMet: 7 } });
    expect(d.guardrail.wouldStop).toBe(false);
    expect(d.changePatterns).toEqual([{ from: "blank", to: "check", rows: 6 }]);
  });

  it("apply and undo", () => {
    const file = copy(TXNS);
    const original = readFileSync(file);
    const { a } = applied(file, "set_if", rules, spec);
    expect(column(a.outputPath, "review")).toEqual([
      "", "", "", "check", "check", "", "check", "", "", "check", "check", "", "", "check", "", "", "", "check",
    ]);
    expect(readFileSync(undoFix(a.receiptPath).restoredPath).equals(original)).toBe(true);
  });
});

// --- 5. Rent payments matched to tenants --------------------------------------

describe("guide: match rent payments to tenants", () => {
  const TENANTS = at("lettings_tenants.csv");
  const PAYMENTS = at("lettings_rent_payments_nov.csv");
  const CHECKS: MatchCheck[] = [
    { name: "active, no payment", rows: "left", where: { all: [{ matched: false }, { field: "left.status", op: "eq", value: "active" }] }, sum: "left.monthly_rent" },
    { name: "payment, no tenant", rows: "right", where: { matched: false }, sum: "right.amount" },
    { name: "ended, still paying", rows: "left", where: { all: [{ matched: true }, { field: "left.status", op: "eq", value: "ended" }] } },
  ];
  const request = (normalise: boolean): MatchRequest => ({
    left: { file: TENANTS, key: "tenancy_ref" },
    right: { file: PAYMENTS, key: "reference" },
    checks: CHECKS,
    ...(normalise ? { normaliseKeys: ["trim", "lowercase"] as Array<"trim" | "lowercase"> } : {}),
  });
  async function both(normalise: boolean) {
    const mem = matchFiles(request(normalise));
    const r = request(normalise);
    const duck = await duckMatch({
      left: { source: { type: "file", path: TENANTS }, key: "tenancy_ref" },
      right: { source: { type: "file", path: PAYMENTS }, key: "reference" },
      checks: r.checks, normaliseKeys: r.normaliseKeys,
    });
    for (const k of ["matched", "leftOnly", "rightOnly"] as const) expect(duck[k]).toBe(mem[k]);
    expect(duck.checks.map((c) => [c.count, c.sum])).toEqual(mem.checks.map((c) => [c.count, c.sum]));
    return mem;
  }

  it("exactly: 7 tenancies paid, 5 active with no payment owing 6,195.00, 3 payments worth 4,075.00 with no tenant", async () => {
    const m = await both(false);
    expect(m).toMatchObject({ matched: 7, leftOnly: 5, rightOnly: 2 });
    expect(m.right).toMatchObject({ blankKeys: 1, keysOnSeveralRows: 1 });
    expect(m.checks[0]).toMatchObject({ count: 5, sum: { total: 6195 } });
    expect(m.checks[1]).toMatchObject({ count: 3, sum: { total: 4075 } });
    expect(m.checks[2].count).toBe(1);
  });

  it("trimmed and lowercased, ten-107 matches: 4 owing 5,145.00, 2 payments worth 3,025.00 with no tenant", async () => {
    const m = await both(true);
    expect(m).toMatchObject({ matched: 8, leftOnly: 4, rightOnly: 1 });
    expect(m.checks[0]).toMatchObject({ count: 4, sum: { total: 5145 } });
    expect(m.checks[1]).toMatchObject({ count: 2, sum: { total: 3025 } });
  });
});

// --- 6. Tenancies ending soon with no renewal -------------------------------

describe("guide: find tenancies ending in the next 60 days with no renewal", () => {
  const TENANCIES = at("lettings_tenancies_ending.csv");
  const ending = { field: "end_date", op: "due_within_days" as const, value: 60 };
  const notRenewed = { all: [ending, { field: "renewed_on", op: "blank" as const }] };

  it("6 of 14 end within 60 days of 2026-11-30 with no renewal, 6,900.00 a month; 1 end date unreadable (both engines)", async () => {
    const req = { where: notRenewed as never, sum: "monthly_rent", asOf: "2026-11-30" };
    const mem = countFile(TENANCIES, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: TENANCIES }, {}, req)).where!;
    expect(duck).toEqual(mem);
    expect(mem).toMatchObject({ count: 6, of: 14, sum: { total: 6900 } });
    expect(JSON.stringify(mem.warnings ?? [])).toMatch(/1/);
  });

  it("9 end within 60 days in all, renewed or not", () => {
    const mem = countFile(TENANCIES, {}, { where: ending as never, asOf: "2026-11-30" }).where!;
    expect(mem.count).toBe(9);
  });
});
