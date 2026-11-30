// General fixes for any column: trim, case, map_values and number. Each runs
// through the same dry run, guardrails, receipt and byte-exact undo as the
// contact fixes. Expected values are worked out by hand from
// test-data/price_list.csv, row by row, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { applyFix, dryRunFix, undoFix, type Receipt } from "./fix";
import { caseFix, mapValuesFix, numberFix, trimFix } from "./cellfixes";
import type { Rules } from "./types";

const PRICES = fileURLToPath(new URL("../../test-data/price_list.csv", import.meta.url));
const rules: Rules = {
  row_id_field: "sku",
  hands_off: ["sku"],
  guardrails: { stop_if_share_of_rows_changed_over: 0.5, report_only_on_first_run: true },
};

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function copy(bytes: Buffer | string = readFileSync(PRICES)) {
  const dir = mkdtempSync(join(tmpdir(), "sift-cellfix-"));
  dirs.push(dir);
  const file = join(dir, "price_list.csv");
  writeFileSync(file, bytes);
  return file;
}
const column = (path: string, name: string) => {
  const rows = Papa.parse<string[]>(readFileSync(path, "utf8").trim()).data;
  const c = rows[0].indexOf(name);
  return rows.slice(1).map((r) => r[c]);
};

/** Dry run, apply, check the column, undo, and require the original bytes back. */
function roundTrip(fix: string, spec: { column: string; params?: Record<string, unknown> }, want: string[], extra: { maxShareChanged?: number } = {}) {
  const file = copy();
  const original = readFileSync(file);
  const d = dryRunFix(file, fix, rules, spec);
  const a = applyFix(file, fix, rules, { ...spec, ...extra, dryRunId: d.dryRunId });
  if (a.status !== "applied") throw new Error(`should apply: ${a.reason}`);
  expect(column(a.outputPath, spec.column)).toEqual(want);
  expect(readFileSync(file).equals(original)).toBe(true); // input untouched
  const receipt: Receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));
  const u = undoFix(a.receiptPath);
  expect(u.matchesOriginal).toBe(true);
  expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  return { d, a, receipt };
}

describe("trim", () => {
  it("dry run: 4 to trim, 1 blank, 7 fine, and no product names in the patterns", () => {
    const d = dryRunFix(PRICES, "trim", rules, { column: "product" });
    expect(d).toMatchObject({ column: "product", wouldChange: 4, flagged: 0, alreadyFine: 7, blank: 1, rowsIn: 12 });
    expect(d.changePatterns).toEqual([{ from: "extra spaces", to: "trimmed", rows: 4 }]);
    expect(JSON.stringify(d)).not.toMatch(/Tape|Screws|hose|Sandpaper/);
  });

  it("apply and undo, byte for byte", () => {
    const want = column(PRICES, "product");
    want[1] = "Tape Measure 5m";
    want[2] = "Wood Screws, pack of 100";
    want[3] = "garden hose 15m";
    want[5] = "Sandpaper Assorted";
    const { receipt } = roundTrip("trim", { column: "product" }, want);
    expect(receipt.rowsChanged).toBe(4);
    expect(receipt.column).toBe("product");
    expect(receipt.changes.map((c) => c.recordId)).toEqual(["SKU-002", "SKU-003", "SKU-004", "SKU-006"]);
  });

  it("takes no settings", () => {
    expect(() => trimFix({ style: "x" })).toThrow(/no setting called style/);
  });
});

describe("case", () => {
  it("upper on supplier_status changes 11 of 12 and the 50% limit stops it", () => {
    const file = copy();
    const spec = { column: "supplier_status", params: { style: "upper" } };
    const d = dryRunFix(file, "case", rules, spec);
    expect(d).toMatchObject({ wouldChange: 11, alreadyFine: 1, flagged: 0, shareChangedPct: "91.7%" });
    expect(d.guardrail.wouldStop).toBe(true);
    const a = applyFix(file, "case", rules, { ...spec, dryRunId: d.dryRunId });
    expect(a.status).toBe("stopped");
    expect(a.filesWritten).toEqual([]);
  });

  it("upper applies when the person raises the limit for this job, and undoes", () => {
    const want = ["ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "ON HOLD", "ACTIVE", "DISCONTINUED", "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE"];
    roundTrip("case", { column: "supplier_status", params: { style: "upper" } }, want, { maxShareChanged: 1 });
  });

  it("each style, value by value", () => {
    const run = (style: string, v: string) => {
      const r = caseFix({ style }).check(v);
      return r.status === "fixable" ? r.fixed : r.status === "standard" ? v : `flag: ${r.reason}`;
    };
    expect(run("upper", "on hold")).toBe("ON HOLD");
    expect(run("lower", "ON Hold")).toBe("on hold");
    expect(run("title", "PAINT ROLLER SET")).toBe("Paint Roller Set");
    expect(run("title", "LED work light")).toBe("LED Work Light"); // acronym kept
    expect(run("sentence", "PAINT ROLLER SET")).toBe("Paint roller set");
    expect(run("sentence", "  \"quoted\" start")).toBe("  \"Quoted\" start");
    expect(caseFix({ style: "lower" }).check("already lower")).toEqual({ status: "standard" });
  });

  it("a missing or unknown style fails plainly", () => {
    expect(() => caseFix({})).toThrow(/style/);
    expect(() => caseFix({ style: "camel" })).toThrow(/upper, lower, title, sentence/);
  });

  it("describes a change by its shape, never the value", () => {
    const d = dryRunFix(PRICES, "case", rules, { column: "product", params: { style: "upper" } });
    expect(d.changePatterns.every((p) => /^(all lower case|mixed case|all capitals)$/.test(p.from))).toBe(true);
    expect(JSON.stringify(d)).not.toMatch(/Hammer|hose/i);
  });
});

describe("map_values", () => {
  const map = { HW: "Hardware", "hardware dept": "Hardware", "Gardening Stuff": "Garden" };

  it("dry run: 4 mapped, 4 flagged as not in the table, 4 already a target", () => {
    const d = dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map } });
    expect(d).toMatchObject({ wouldChange: 4, flagged: 4, alreadyFine: 4, blank: 0 });
    expect(d.flagReasons).toEqual({ "not in the lookup table, left as it is": 4 });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["SKU-005", "SKU-006", "SKU-008", "SKU-009"]);
    expect(d.changePatterns).toEqual([
      { from: "HW", to: "Hardware", rows: 2 },
      { from: "Gardening Stuff", to: "Garden", rows: 1 },
      { from: "hardware dept", to: "Hardware", rows: 1 },
    ]);
    expect(d.params).toEqual({ map });
  });

  it("apply and undo; flagged values are left exactly as they were", () => {
    const want = ["Hardware", "Hardware", "Hardware", "Garden", "Decorating", "Decorating", "Hardware", "Electrical", "Electrical", "Garden", "Garden", "Hardware"];
    const { receipt } = roundTrip("map_values", { column: "category", params: { map } }, want);
    expect(receipt.params).toEqual({ map });
    expect(receipt.rowsFlagged).toBe(4);
  });

  it("matches exactly: no trimming, no case folding, no near matches", () => {
    const f = mapValuesFix({ map: { HW: "Hardware" } }, {});
    expect(f.check("HW")).toEqual({ status: "fixable", fixed: "Hardware" });
    expect(f.check("hw").status).toBe("flag");
    expect(f.check("HW ").status).toBe("flag");
    expect(f.check("H.W.").status).toBe("flag");
    expect(f.check("Hardware")).toEqual({ status: "standard" });
  });

  it("is safe with names that look like object properties", () => {
    const f = mapValuesFix({ map: { a: "b" } }, {});
    expect(f.check("constructor").status).toBe("flag");
    expect(f.check("__proto__").status).toBe("flag");
    expect(f.check("toString").status).toBe("flag");
  });

  it("reads a named table from the rules file", () => {
    const withMaps: Rules = { ...rules, value_maps: { categories: map } };
    const d = dryRunFix(PRICES, "map_values", withMaps, { column: "category", params: { mapName: "categories" } });
    expect(d.wouldChange).toBe(4);
    expect(() => dryRunFix(PRICES, "map_values", withMaps, { column: "category", params: { mapName: "cats" } }))
      .toThrow(/no value map called cats. Value maps: categories/);
  });

  it("needs exactly one table, of text values", () => {
    expect(() => mapValuesFix({}, {})).toThrow(/exactly one of map/);
    expect(() => mapValuesFix({ map: {}, mapName: "x" }, {})).toThrow(/exactly one of map/);
    expect(() => mapValuesFix({ map: {} }, {})).toThrow(/empty/);
    expect(() => mapValuesFix({ map: { a: 1 } }, {})).toThrow(/must be text/);
  });

  it("different tables on the same file get different dry run IDs", () => {
    const a = dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map } });
    const b = dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map: { HW: "Tools" } } });
    expect(a.dryRunId).not.toBe(b.dryRunId);
    // Key order in the table doesn't matter.
    const reordered = Object.fromEntries(Object.entries(map).reverse());
    expect(dryRunFix(PRICES, "map_values", rules, { column: "category", params: { map: reordered } }).dryRunId).toBe(a.dryRunId);
    // An apply with another table's dryRunId is stopped.
    const file = copy();
    const d = dryRunFix(file, "map_values", rules, { column: "category", params: { map } });
    const stopped = applyFix(file, "map_values", rules, { column: "category", params: { map: { HW: "Tools" } }, dryRunId: d.dryRunId });
    expect(stopped.status).toBe("stopped");
  });
});

describe("number", () => {
  it("dry run of +10%: 8 change, 3 flagged with reasons, 1 blank", () => {
    const d = dryRunFix(PRICES, "number", rules, { column: "price", params: { op: "add", value: "+10%" } });
    expect(d).toMatchObject({ wouldChange: 8, flagged: 3, blank: 1, alreadyFine: 0 });
    expect(d.flagReasons).toEqual({
      "has a currency symbol, run strip_currency first": 1,
      "more than one decimal point": 1,
      "not a plain number": 1,
    });
    expect(d.standardForm).toBe("plus 10%, rounded half up to the value's own decimal places");
    expect(d.guardrail.wouldStop).toBe(true); // 66.7% is over the 50% limit
  });

  it("+10% applies exactly, keeping each value's decimal places, and undoes", () => {
    const want = ["11.00", "4.95", "1375.55", "£4.99", "abc", "", "3.9", "13.580", "-2.20", "7.1.2", "65.99", "1.09"];
    roundTrip("number", { column: "price", params: { op: "add", value: "+10%" } }, want, { maxShareChanged: 1 });
  });

  it("round to 1 decimal place, half up", () => {
    const want = ["10.0", "4.5", "1250.5", "£4.99", "abc", "", "3.5", "12.3", "-2.0", "7.1.2", "60.0", "1.0"];
    roundTrip("number", { column: "price", params: { op: "round", decimals: 1 } }, want, { maxShareChanged: 1 });
  });

  it("exact decimal arithmetic, never floating point drift", () => {
    const run = (params: Record<string, unknown>, v: string) => {
      const r = numberFix(params).check(v);
      return r.status === "fixable" ? r.fixed : r.status === "standard" ? v : `flag: ${r.reason}`;
    };
    expect(run({ op: "add", value: 0.2 }, "0.1")).toBe("0.3"); // 0.1 + 0.2 in floating point is 0.30000000000000004
    expect(run({ op: "multiply", value: 3 }, "1.10")).toBe("3.30");
    expect(run({ op: "multiply", value: "1.175" }, "19.99")).toBe("23.49"); // 23.48825 rounds half up
    expect(run({ op: "multiply", value: 0.5, decimals: 3 }, "2.5")).toBe("1.250");
    expect(run({ op: "add", value: "-5%" }, "100")).toBe("95");
    expect(run({ op: "add", value: "+2.5%" }, "10.00")).toBe("10.25");
    expect(run({ op: "add", value: -1 }, "0.50")).toBe("-0.50");
    expect(run({ op: "round", decimals: 0 }, "2.5")).toBe("3");
    expect(run({ op: "round", decimals: 0 }, "-2.5")).toBe("-3"); // half away from zero, both signs
    expect(run({ op: "round", decimals: 0 }, "-0.4")).toBe("0"); // never "-0"
    expect(run({ op: "add", value: 0 }, "5.00")).toBe("5.00");
    expect(numberFix({ op: "add", value: 0 }).check("5.00")).toEqual({ status: "standard" });
  });

  it("flags anything that isn't a clean number", () => {
    const f = numberFix({ op: "add", value: 1 });
    expect(f.check("$5").status).toBe("flag");
    expect(f.check("5 kg").status).toBe("flag");
    expect(f.check("1.2.3")).toEqual({ status: "flag", reason: "more than one decimal point" });
    expect(f.check("1e5").status).toBe("flag");
    expect(f.check("five").status).toBe("flag");
  });

  it("settings fail plainly when wrong", () => {
    expect(() => numberFix({})).toThrow(/op: one of add, multiply, round/);
    expect(() => numberFix({ op: "add" })).toThrow(/needs value/);
    expect(() => numberFix({ op: "round" })).toThrow(/needs decimals/);
    expect(() => numberFix({ op: "multiply", value: "10%" })).toThrow(/only goes with op add/);
    expect(() => numberFix({ op: "add", value: 1e-7 })).toThrow(/plain number/);
    expect(() => numberFix({ op: "add", value: 1, decimals: 1.5 })).toThrow(/whole number/);
    expect(() => numberFix({ op: "add", value: 1, rate: 2 })).toThrow(/no setting called rate/);
  });
});

describe("guardrails for every general fix", () => {
  it("refuses a hands-off column, however it is spelled", () => {
    expect(() => dryRunFix(PRICES, "trim", rules, { column: "sku" })).toThrow(/hands-off/);
    expect(() => dryRunFix(PRICES, "case", rules, { column: "SKU", params: { style: "lower" } })).toThrow(/hands-off/);
  });

  it("needs a column, and the column must exist", () => {
    expect(() => dryRunFix(PRICES, "trim", rules)).toThrow(/needs column/);
    expect(() => dryRunFix(PRICES, "trim", rules, { column: "name" })).toThrow(/no column called name/);
  });

  it("report only on first run: apply without a dry run is stopped", () => {
    const file = copy();
    const a = applyFix(file, "trim", rules, { column: "product" });
    expect(a.status).toBe("stopped");
  });

  it("the contact fixes take a column too, and keep their old IDs without one", () => {
    const file = copy("id,mobile\n1,07700 900123\n2,+447700900456\n");
    const d = dryRunFix(file, "phone", {}, { column: "mobile" });
    expect(d).toMatchObject({ column: "mobile", wouldChange: 1, alreadyFine: 1 });
    expect(() => dryRunFix(file, "phone", {}, { column: "mobile", params: { x: 1 } })).toThrow(/takes no params/);
  });

  it("undo is byte for byte on a file with Windows line endings, a BOM and quoted cells", () => {
    const text = "﻿sku,product\r\nA1,\"  Hammer, claw \"\r\nA2,Saw\r\n";
    const file = copy(text);
    const d = dryRunFix(file, "trim", {}, { column: "product" });
    const a = applyFix(file, "trim", {}, { column: "product", dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("should apply");
    expect(readFileSync(a.outputPath, "utf8")).toBe("﻿sku,product\r\nA1,\"Hammer, claw\"\r\nA2,Saw\r\n");
    expect(readFileSync(undoFix(a.receiptPath).restoredPath, "utf8")).toBe(text);
  });
});
