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
    expect(sumFigures(s.micros, s.values, s.decimals)).toEqual({ total: 0.5, average: 0.125 });
  });
  it("money columns still average to two decimals, half up, negatives away from zero", () => {
    const s = new ExactSum();
    ["10", "10", "0.01"].forEach((v) => s.add(v));
    expect(sumFigures(s.micros, s.values, s.decimals)).toEqual({ total: 20.01, average: 6.67 });
    const n = new ExactSum();
    ["-0.125", "-0.124"].forEach((v) => n.add(v));
    expect(sumFigures(n.micros, n.values, n.decimals)).toEqual({ total: -0.249, average: -0.125 });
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
