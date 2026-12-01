// Sums are exact: no value is rounded to pence before it is added.
// prices_sub_penny.csv, worked out with Python's decimal module:
//   all rows: 9 numbers, 1 blank, total 1213.264, average 134.8071... -> 134.807
//   region N: 5 numbers, total 1213.259 (0.125 + 0.125 + 0.004 + 12.5 + 1200.505), average 242.6518 -> 242.652
//   region S: 4 numbers, 1 blank, total 0.005 (0.125 + 0.125 + 0.004 - 0.249), average 0.00125 -> 0.001
// Rounding each value to pence first gave 1213.27 / 0.52-style errors. Both engines.
import { describe, expect, it } from "vitest";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { ExactSum, matchFiles, sumFigures } from "./match";
import { at } from "./answerkey.testutil";

const FILE = at("prices_sub_penny.csv");

async function both(where: any) {
  const req = { ...(where ? { where } : {}), sum: "unit_price" };
  const mem = countFile(FILE, {}, req).where!;
  const duck = (await duckCount({ type: "file", path: FILE }, {}, req)).where!;
  expect(duck.sum).toEqual(mem.sum);
  return mem.sum!;
}

describe("exact sums", () => {
  it("adds every row exactly", async () => {
    expect(await both(null)).toMatchObject({ total: 1213.264, average: 134.807, values: 9, skipped: 1 });
  });
  it("region N: sub-penny prices and a £1,200.505", async () => {
    expect(await both({ field: "region", op: "eq", value: "N" })).toMatchObject({ total: 1213.259, average: 242.652, values: 5 });
  });
  it("region S: a negative value, a blank left out", async () => {
    expect(await both({ field: "region", op: "eq", value: "S" })).toMatchObject({ total: 0.005, average: 0.001, values: 4, skipped: 1 });
  });
  it("four 0.125s are 0.5, not 0.52", () => {
    const s = new ExactSum();
    for (let i = 0; i < 4; i++) s.add("0.125");
    expect(sumFigures(s.units, s.values, s.decimals)).toEqual({ total: 0.5, average: 0.125 });
  });
  it("money columns still average to two decimals, half up, negatives away from zero", () => {
    const s = new ExactSum();
    ["10", "10", "0.01"].forEach((v) => s.add(v));
    expect(sumFigures(s.units, s.values, s.decimals)).toEqual({ total: 20.01, average: 6.67 });
    const n = new ExactSum();
    ["-0.125", "-0.124"].forEach((v) => n.add(v));
    expect(sumFigures(n.units, n.values, n.decimals)).toEqual({ total: -0.249, average: -0.125 });
  });
  it("sums across a join are exact too", async () => {
    const checks = [{ name: "all", rows: "left" as const, where: { matched: true }, sum: "left.unit_price" }];
    const mem = matchFiles({ left: { file: FILE, key: "sku" }, right: { file: FILE, key: "sku" }, checks });
    const duck = await duckMatch({
      left: { source: { type: "file", path: FILE }, key: "sku" },
      right: { source: { type: "file", path: FILE }, key: "sku" },
      checks,
    });
    expect(mem.checks[0].sum).toMatchObject({ total: 1213.264, average: 134.807, values: 9, skipped: 1 });
    expect(duck.checks[0].sum).toEqual(mem.checks[0].sum);
  });
});

describe("exact sums past six decimals and past a JSON number", () => {
  // Worked out with Python decimal:
  //   0.12345678 + 0.00000001 + 1.5 = 1.62345679
  //   0.0000004 x 3 = 0.0000012
  //   98765432101.234567 + 0.000001 - 0.000002 = 98765432101.234566 (17 digits)
  //   4503599627370495.5 + 1 = 4503599627370496.5 (17 digits, past 2^53)
  const cases: Array<[string, string, number, string | undefined]> = [
    ["v\n0.12345678\n0.00000001\n1.5\n", "1.62345679", 1.62345679, undefined],
    ["v\n0.0000004\n0.0000004\n0.0000004\n", "0.0000012", 0.0000012, undefined],
    ["v\n98765432101.234567\n0.000001\n-0.000002\n", "98765432101.234566", 98765432101.234566, "98765432101.234566"],
    ["v\n4503599627370495.5\n1\n", "4503599627370496.5", 4503599627370496.5, "4503599627370496.5"],
  ];
  it.each(cases)("%#: total %s on both engines", async (csv, _dec, total, exact) => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const p = join(mkdtempSync(join(tmpdir(), "sift-sum-")), "s.csv");
    writeFileSync(p, csv);
    const req = { sum: "v" };
    const mem = countFile(p, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: p }, {}, req)).where!;
    expect(duck.sum).toEqual(mem.sum);
    expect(duck.warnings).toEqual(mem.warnings);
    expect(mem.sum!.total).toBe(total);
    expect(mem.sum!.totalExact).toBe(exact);
    if (exact) expect(mem.warnings.some((w) => w.includes("totalExact"))).toBe(true);
  });
});
