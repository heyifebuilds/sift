// Guides on fixes for any column: strip_currency, date_format, blank_to,
// map_values and set_if. Every number on those pages comes from here.
// Expected values are worked out by hand from the fixtures, row by row, and
// are not adjusted: test-data/expense_claims.csv (new), and the existing
// test-data/bookings_export.csv and test-data/price_list.csv.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { applyFix, dryRunFix, undoFix } from "./fix";
import { blankToFix, stripCurrencyFix } from "./cellfixes";
import type { Rules } from "./types";

const fixture = (name: string) => fileURLToPath(new URL(`../../test-data/${name}`, import.meta.url));
const EXPENSES = fixture("expense_claims.csv");
const BOOKINGS = fixture("bookings_export.csv");
const PRICES = fixture("price_list.csv");

const rulesFor = (id: string, limit: number): Rules => ({
  row_id_field: id,
  hands_off: [id],
  guardrails: { stop_if_share_of_rows_changed_over: limit, report_only_on_first_run: true },
});

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function copy(src: string) {
  const dir = mkdtempSync(join(tmpdir(), "sift-guides-colfix-"));
  dirs.push(dir);
  const file = join(dir, src.split("/").pop()!);
  writeFileSync(file, readFileSync(src));
  return file;
}
const column = (path: string, name: string) => {
  const rows = Papa.parse<string[]>(readFileSync(path, "utf8").trim()).data;
  const c = rows[0].indexOf(name);
  return rows.slice(1).map((r) => r[c]);
};

/** Dry run, apply, check the column, then undo to the original bytes. */
function applyAndUndo(src: string, fix: string, rules: Rules, spec: { column: string; params?: Record<string, unknown> }, want: string[], maxShareChanged?: number) {
  const file = copy(src);
  const original = readFileSync(file);
  const d = dryRunFix(file, fix, rules, spec);
  const a = applyFix(file, fix, rules, { ...spec, dryRunId: d.dryRunId, maxShareChanged });
  if (a.status !== "applied") throw new Error(`should apply: ${a.reason}`);
  expect(column(a.outputPath, spec.column)).toEqual(want);
  expect(readFileSync(file).equals(original)).toBe(true);
  const u = undoFix(a.receiptPath);
  expect(u.matchesOriginal).toBe(true);
  expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  return { d, a };
}

describe("guide: remove currency symbols from a CSV column", () => {
  const rules = rulesFor("claim_id", 0.6);

  it("one currency: 6 change, 3 flagged, 2 already plain, 1 blank", () => {
    const d = dryRunFix(EXPENSES, "strip_currency", rules, { column: "amount" });
    expect(d).toMatchObject({ rowsIn: 12, wouldChange: 6, flagged: 3, alreadyFine: 2, blank: 1, shareChanged: 0.5 });
    expect(d.guardrail.wouldStop).toBe(false);
    expect(d.flagReasons).toEqual({ "has a currency symbol but is not a plain amount": 2, "not an amount": 1 });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["EX-107", "EX-110", "EX-111"]);
  });

  it("apply and undo; flagged amounts stay exactly as written", () => {
    applyAndUndo(EXPENSES, "strip_currency", rules, { column: "amount" },
      ["45.00", "12.50", "1250.00", "8.40", "", "1200.00", "TBC", "9.99", "310", "£2,50.00", "-£15.00", "75"]);
  });

  it("with the usual 20% limit, 50% of rows changing stops the apply", () => {
    const file = copy(EXPENSES);
    const strict = rulesFor("claim_id", 0.2);
    const d = dryRunFix(file, "strip_currency", strict, { column: "amount" });
    expect(d.guardrail.wouldStop).toBe(true);
    expect(applyFix(file, "strip_currency", strict, { column: "amount", dryRunId: d.dryRunId }).status).toBe("stopped");
  });

  it("a column mixing £ and $ is refused: 7 flagged for mixing, 1 not an amount", () => {
    const d = dryRunFix(BOOKINGS, "strip_currency", rulesFor("booking_ref", 0.2), { column: "rate" });
    expect(d).toMatchObject({ wouldChange: 1, flagged: 8, alreadyFine: 1, blank: 0 });
    expect(d.flagReasons).toEqual({ "the column mixes currencies ($ and £)": 7, "not an amount": 1 });
  });
});

describe("guide: currency symbols, value by value", () => {
  it("the symbol must come first; a code or a symbol after the number is flagged", () => {
    const f = stripCurrencyFix({});
    expect(f.check("€45.00")).toEqual({ status: "fixable", fixed: "45.00" });
    expect(f.check("¥1,200")).toEqual({ status: "fixable", fixed: "1200" });
    expect(f.check("45 €").status).toBe("flag");
    expect(f.check("GBP 45").status).toBe("flag");
  });
});

describe("guide: convert mixed date formats to YYYY-MM-DD", () => {
  const rules = rulesFor("booking_ref", 0.2);
  const spec = { column: "arrival", params: { to: "YYYY-MM-DD", order: "day_first" } };

  it("day first: 5 change, 3 flagged, 1 already right, 1 blank; 50% is over a 20% limit", () => {
    const d = dryRunFix(BOOKINGS, "date_format", rules, spec);
    expect(d).toMatchObject({ rowsIn: 10, wouldChange: 5, flagged: 3, alreadyFine: 1, blank: 1, shareChanged: 0.5 });
    expect(d.guardrail.wouldStop).toBe(true);
    expect(d.flaggedRows.map((f) => [f.recordId, f.reason])).toEqual([
      ["BK-1005", "has a time of day, which this format would drop"],
      ["BK-1006", "two-digit year, so the century is not certain"],
      ["BK-1009", "not a readable date"],
    ]);
  });

  it("stopped at 20%, applied with the limit raised to 50% for this job, then undone", () => {
    const file = copy(BOOKINGS);
    const d = dryRunFix(file, "date_format", rules, spec);
    expect(applyFix(file, "date_format", rules, { ...spec, dryRunId: d.dryRunId }).status).toBe("stopped");
    applyAndUndo(BOOKINGS, "date_format", rules, spec,
      ["2026-03-14", "2026-03-14", "2026-04-03", "2026-04-04", "2026-04-05T15:00", "05/05/26", "", "2026-12-31", "2026-02-30", "2026-07-07"], 0.5);
  });

  it("with no order given, 03/04/2026 is flagged too: 4 change, 4 flagged", () => {
    const d = dryRunFix(BOOKINGS, "date_format", rules, { column: "arrival", params: { to: "YYYY-MM-DD" } });
    expect(d).toMatchObject({ wouldChange: 4, flagged: 4, alreadyFine: 1, blank: 1 });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["BK-1003", "BK-1005", "BK-1006", "BK-1009"]);
  });
});

describe("guide: fill blank cells with a value", () => {
  const rules = rulesFor("booking_ref", 0.2);
  const spec = { column: "channel", params: { value: "unknown" } };

  it("3 blanks filled, 7 left alone; 30% is over a 20% limit", () => {
    const d = dryRunFix(BOOKINGS, "blank_to", rules, spec);
    expect(d).toMatchObject({ wouldChange: 3, flagged: 0, alreadyFine: 7, shareChanged: 0.3 });
    expect(d.guardrail.wouldStop).toBe(true);
  });

  it("applies with the limit raised to 30% for this job, and undoes", () => {
    applyAndUndo(BOOKINGS, "blank_to", rules, spec,
      ["web", "unknown", "phone", "web", "agent", "unknown", "web", "unknown", "web", "phone"], 0.3);
  });
});

describe("guide: a cell of only spaces counts as blank", () => {
  it("is filled", () => {
    expect(blankToFix({ value: "unknown" }).check("   ")).toEqual({ status: "fixable", fixed: "unknown" });
    expect(blankToFix({ value: "unknown" }).check("web")).toEqual({ status: "standard" });
  });
});

describe("guide: fill only some blanks with set_if", () => {
  it("blank channel on a pending booking: 2 rows (BK-1006 and BK-1008)", () => {
    const d = dryRunFix(BOOKINGS, "set_if", rulesFor("booking_ref", 0.2), {
      column: "channel", params: { value: "phone", where: { all: [{ field: "channel", op: "blank" }, { field: "status", op: "eq", value: "pending" }] } },
    });
    expect(d).toMatchObject({ wouldChange: 2, details: { conditionMet: 2 } });
  });
});

describe("guide: find and replace many values with a lookup table", () => {
  const rules = rulesFor("sku", 0.4);
  const map = { HW: "Hardware", "hardware dept": "Hardware", "Gardening Stuff": "Garden" };

  it("4 replaced, 4 already a target, 4 flagged as not in the table", () => {
    const d = dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map } });
    expect(d).toMatchObject({ rowsIn: 12, wouldChange: 4, flagged: 4, alreadyFine: 4, blank: 0 });
    expect(d.guardrail.wouldStop).toBe(false);
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["SKU-005", "SKU-006", "SKU-008", "SKU-009"]);
  });

  it("apply and undo", () => {
    applyAndUndo(PRICES, "map_values", rules, { column: "category", params: { map } },
      ["Hardware", "Hardware", "Hardware", "Garden", "Decorating", "Decorating", "Hardware", "Electrical", "Electrical", "Garden", "Garden", "Hardware"]);
  });

  it("listing the good values as themselves clears the flags: 4 change, 0 flagged, 8 fine", () => {
    const full = { ...map, Decorating: "Decorating", Electrical: "Electrical" };
    const d = dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map: full } });
    expect(d).toMatchObject({ wouldChange: 4, flagged: 0, alreadyFine: 8 });
  });
});

describe("guide: change a column's value where a condition is true", () => {
  const rules = rulesFor("booking_ref", 0.2);
  const where = { all: [{ field: "status", op: "eq", value: "pending" }, { field: "nights", op: "gte", value: 4 }] };
  const spec = { column: "status", params: { value: "review", where } };

  it("2 of 3 pending bookings are 4 nights or more; 20% is within a 20% limit", () => {
    const d = dryRunFix(BOOKINGS, "set_if", rules, spec);
    expect(d).toMatchObject({ wouldChange: 2, flagged: 0, alreadyFine: 8, shareChanged: 0.2, details: { conditionMet: 2 } });
    expect(d.guardrail.wouldStop).toBe(false);
  });

  it("applies without raising the limit, and undoes", () => {
    applyAndUndo(BOOKINGS, "set_if", rules, spec,
      ["confirmed", "confirmed", "pending", "cancelled", "confirmed", "review", "confirmed", "review", "cancelled", "confirmed"]);
  });
});
