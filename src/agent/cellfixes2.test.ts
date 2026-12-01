// General fixes, second set: date_format, strip_currency, set_if, blank_to.
// Expected values are worked out by hand from test-data/bookings_export.csv,
// row by row, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { applyFix, dryRunFix, undoFix, type Receipt } from "./fix";
import { dateFormatFix, stripCurrencyFix } from "./cellfixes";
import type { Rules } from "./types";

const BOOKINGS = fileURLToPath(new URL("../../test-data/bookings_export.csv", import.meta.url));
const rules: Rules = {
  row_id_field: "booking_ref",
  hands_off: ["booking_ref"],
  guardrails: { stop_if_share_of_rows_changed_over: 0.7, report_only_on_first_run: true },
};

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function copy(bytes: Buffer | string = readFileSync(BOOKINGS)) {
  const dir = mkdtempSync(join(tmpdir(), "sift-cellfix2-"));
  dirs.push(dir);
  const file = join(dir, "bookings.csv");
  writeFileSync(file, bytes);
  return file;
}
const column = (path: string, name: string) => {
  const rows = Papa.parse<string[]>(readFileSync(path, "utf8").trim()).data;
  const c = rows[0].indexOf(name);
  return rows.slice(1).map((r) => r[c]);
};

function roundTrip(fix: string, spec: { column: string; params?: Record<string, unknown> }, want: string[], r: Rules = rules) {
  const file = copy();
  const original = readFileSync(file);
  const d = dryRunFix(file, fix, r, spec);
  const a = applyFix(file, fix, r, { ...spec, dryRunId: d.dryRunId });
  if (a.status !== "applied") throw new Error(`should apply: ${a.reason}`);
  expect(column(a.outputPath, spec.column)).toEqual(want);
  expect(readFileSync(file).equals(original)).toBe(true);
  const receipt: Receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));
  const u = undoFix(a.receiptPath);
  expect(u.matchesOriginal).toBe(true);
  expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  return { d, a, receipt };
}

describe("date_format", () => {
  it("without a known order, a date that could be either way round is flagged, not guessed", () => {
    const d = dryRunFix(BOOKINGS, "date_format", rules, { column: "arrival", params: { to: "DD/MM/YYYY" } });
    expect(d).toMatchObject({ wouldChange: 3, flagged: 4, alreadyFine: 2, blank: 1 });
    expect(d.flagReasons).toEqual({
      "day and month could be either way round; set order to day_first or month_first": 1,
      "has a time of day, which this format would drop": 1,
      "not a readable date": 1,
      "two-digit year, so the century is not certain": 1,
    });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["BK-1003", "BK-1005", "BK-1006", "BK-1009"]);
  });

  it("apply and undo; flagged dates are left exactly as written", () => {
    const want = ["14/03/2026", "14/03/2026", "03/04/2026", "04/04/2026", "2026-04-05T15:00", "05/05/26", "", "31/12/2026", "2026-02-30", "07/07/2026"];
    roundTrip("date_format", { column: "arrival", params: { to: "DD/MM/YYYY" } }, want);
  });

  it("with order day_first, 03/04/2026 is 3 April", () => {
    const want = ["2026-03-14", "2026-03-14", "2026-04-03", "2026-04-04", "2026-04-05T15:00", "05/05/26", "", "2026-12-31", "2026-02-30", "2026-07-07"];
    const { d } = roundTrip("date_format", { column: "arrival", params: { to: "YYYY-MM-DD", order: "day_first" } }, want);
    expect(d).toMatchObject({ wouldChange: 5, flagged: 3, alreadyFine: 1, blank: 1 });
  });

  it("the order can come from the rules file, and month_first reads 03/04/2026 as 4 March", () => {
    const f = dateFormatFix({ to: "YYYY-MM-DD" }, { date_order: "month_first" });
    expect(f.check("03/04/2026")).toEqual({ status: "fixable", fixed: "2026-03-04" });
    // 14 can only be a day, which contradicts month_first: flagged for a person,
    // not quietly read the other way.
    expect(f.check("14/03/2026")).toEqual({ status: "flag", reason: "only works day first, but the order given is month_first" });
  });

  it("writes month names and short forms", () => {
    const f = dateFormatFix({ to: "D MMM YYYY" }, {});
    expect(f.check("2026-03-09")).toEqual({ status: "fixable", fixed: "9 Mar 2026" });
    expect(dateFormatFix({ to: "MMMM D, YYYY" }, {}).check("2026-03-09")).toEqual({ status: "fixable", fixed: "March 9, 2026" });
  });

  it("describes changes by shape with digits masked", () => {
    const d = dryRunFix(BOOKINGS, "date_format", rules, { column: "arrival", params: { to: "DD/MM/YYYY" } });
    expect(d.changePatterns).toEqual([
      { from: "9 Apr 9999", to: "99/99/9999", rows: 1 },
      { from: "9/9/9999", to: "99/99/9999", rows: 1 },
      { from: "9999-99-99", to: "99/99/9999", rows: 1 },
    ]);
  });

  it("settings fail plainly", () => {
    expect(() => dateFormatFix({}, {})).toThrow(/needs to/);
    expect(() => dateFormatFix({ to: "YYYY-MM" }, {})).toThrow(/once each/);
    expect(() => dateFormatFix({ to: "YYYY-MM-DD hh:mm" }, {})).toThrow(/once each/);
    expect(() => dateFormatFix({ to: "YYYY-MM-DD", order: "dmy" }, {})).toThrow(/day_first or month_first/);
  });
});

describe("strip_currency", () => {
  it("a column mixing £ and $ is flagged, not made into one number column", () => {
    const d = dryRunFix(BOOKINGS, "strip_currency", rules, { column: "rate" });
    expect(d).toMatchObject({ wouldChange: 1, flagged: 8, alreadyFine: 1 });
    expect(d.flagReasons).toEqual({ "the column mixes currencies ($ and £)": 7, "not an amount": 1 });
  });

  it("one currency: symbols and thousands separators come off; a bad separator is flagged", () => {
    const text = readFileSync(BOOKINGS, "utf8").replace("$99.00", "£99.00");
    const file = copy(text);
    const original = readFileSync(file);
    const d = dryRunFix(file, "strip_currency", rules, { column: "rate" });
    expect(d).toMatchObject({ wouldChange: 7, flagged: 2, alreadyFine: 1 });
    expect(d.flagReasons).toEqual({ "has a currency symbol but is not a plain amount": 1, "not an amount": 1 });
    // The limit is raised for this one job, not by swapping in a looser rules
    // file (that would need its own dry run).
    const a = applyFix(file, "strip_currency", rules, { column: "rate", dryRunId: d.dryRunId, maxShareChanged: 0.9 });
    if (a.status !== "applied") throw new Error(a.reason);
    expect(column(a.outputPath, "rate")).toEqual(["120.00", "95.50", "1050.00", "120", "99.00", "80", "abc", "£2,1,00", "60.00", "1200.00"]);
    expect(readFileSync(undoFix(a.receiptPath).restoredPath).equals(original)).toBe(true);
  });

  it("value by value", () => {
    const f = stripCurrencyFix({});
    expect(f.check("£ 1,250.50")).toEqual({ status: "fixable", fixed: "1250.50" });
    expect(f.check("12.50")).toEqual({ status: "standard" });
    expect(f.check("-£5").status).toBe("flag");
    expect(f.check("5 GBP").status).toBe("flag");
  });
});

describe("blank_to", () => {
  it("fills only the 3 blank channels, and undoes", () => {
    const want = ["web", "unknown", "phone", "web", "agent", "unknown", "web", "unknown", "web", "phone"];
    const { d, receipt } = roundTrip("blank_to", { column: "channel", params: { value: "unknown" } }, want);
    expect(d).toMatchObject({ wouldChange: 3, alreadyFine: 7, blank: 0 });
    expect(d.changePatterns).toEqual([{ from: "blank", to: "unknown", rows: 3 }]);
    expect(receipt.guardrails).toContain("fill_blanks_only: only blank cells were filled; no existing value changed");
  });

  it("a value with a comma is quoted in the file", () => {
    const { a } = roundTrip("blank_to", { column: "channel", params: { value: "unknown, check" } },
      ["web", "unknown, check", "phone", "web", "agent", "unknown, check", "web", "unknown, check", "web", "phone"]);
    if (a.status === "applied") expect(readFileSync(a.outputPath, "utf8")).toContain('Tom Hale,14/03/2026,2,£95.50,confirmed,"unknown, check"');
  });

  it("needs a value that isn't blank", () => {
    expect(() => dryRunFix(BOOKINGS, "blank_to", rules, { column: "channel", params: {} })).toThrow(/needs value/);
    expect(() => dryRunFix(BOOKINGS, "blank_to", rules, { column: "channel", params: { value: " " } })).toThrow(/needs value/);
  });
});

describe("set_if", () => {
  const where = { all: [{ field: "status", op: "eq", value: "pending" }, { field: "nights", op: "gte", value: 4 }] };

  it("sets status to review on the 2 pending stays of 4 nights or more", () => {
    const want = ["confirmed", "confirmed", "pending", "cancelled", "confirmed", "review", "confirmed", "review", "cancelled", "confirmed"];
    const { d, receipt } = roundTrip("set_if", { column: "status", params: { value: "review", where } }, want);
    expect(d).toMatchObject({ wouldChange: 2, alreadyFine: 8, details: { conditionMet: 2, unreadableDates: 0 } });
    expect(d.changePatterns).toEqual([{ from: "another value", to: "review", rows: 2 }]);
    expect(receipt.params).toEqual({ value: "review", where });
  });

  it("rows already holding the value count as met but don't change", () => {
    const d = dryRunFix(BOOKINGS, "set_if", rules, { column: "status", params: { value: "pending", where: { field: "status", op: "eq", value: "pending" } } });
    expect(d).toMatchObject({ wouldChange: 0, details: { conditionMet: 3 } });
  });

  it("can fill blanks the condition picks out", () => {
    const d = dryRunFix(BOOKINGS, "set_if", rules, {
      column: "channel", params: { value: "phone", where: { all: [{ field: "channel", op: "blank" }, { field: "status", op: "eq", value: "pending" }] } },
    });
    expect(d).toMatchObject({ wouldChange: 2, details: { conditionMet: 2 } }); // BK-1006 and BK-1008
  });

  it("date conditions use asOf, and an unreadable date is not met and is counted", () => {
    const d = dryRunFix(BOOKINGS, "set_if", rules, {
      column: "status", params: { value: "arrived", where: { field: "arrival", op: "within_days", value: 30 }, asOf: "2026-03-31" },
    });
    expect(d).toMatchObject({ wouldChange: 2, details: { conditionMet: 2, unreadableDates: 1 } });
    // 03/04/2026 could be 3 April or 4 March: flagged, never set.
    expect(d.flagged).toBe(1);
    expect(d.flaggedRows[0]).toMatchObject({ recordId: "BK-1003", reason: "a date the condition reads could be either way round, so the row is left as it is" });
  });

  it("a date condition with no asOf fails rather than using the clock", () => {
    expect(() => dryRunFix(BOOKINGS, "set_if", rules, {
      column: "status", params: { value: "x", where: { field: "arrival", op: "within_days", value: 30 } },
    })).toThrow(/never uses the clock/);
  });

  it("a typo in the condition fails loudly", () => {
    expect(() => dryRunFix(BOOKINGS, "set_if", rules, { column: "status", params: { value: "x", where: { field: "stauts", op: "blank" } } }))
      .toThrow(/no column called stauts/);
    expect(() => dryRunFix(BOOKINGS, "set_if", rules, { column: "status", params: { value: "x" } })).toThrow(/needs where/);
    expect(() => dryRunFix(BOOKINGS, "set_if", rules, { column: "status", params: { where } })).toThrow(/needs value/);
  });

  it("never touches a hands-off column, and the share limit applies", () => {
    expect(() => dryRunFix(BOOKINGS, "set_if", rules, { column: "booking_ref", params: { value: "x", where } })).toThrow(/hands-off/);
    const file = copy();
    const everything = { value: "x", where: { field: "guest", op: "not_blank" } };
    const d = dryRunFix(file, "set_if", rules, { column: "status", params: everything });
    expect(d.guardrail.wouldStop).toBe(true);
    expect(applyFix(file, "set_if", rules, { column: "status", params: everything, dryRunId: d.dryRunId }).status).toBe("stopped");
  });
});
