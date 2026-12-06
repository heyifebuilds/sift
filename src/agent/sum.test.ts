// Slice 7: sum and average on a match check. Numbers come from
// test-data/ANSWERS.md ("Sum and average") and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules } from "./rules";
import { matchFiles } from "./match";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const CRM = at("crm_companies.csv");
const PRODUCT = at("product_accounts.csv");
const rules = loadRules(fileURLToPath(new URL("../../rules.companies.json", import.meta.url)));

describe("sum and average: product total_value across the CRM join", () => {
  const sum = "right.total_value";
  const m = matchFiles({
    left: { file: CRM, key: "customer_id" },
    right: { file: PRODUCT, key: "account_id" },
    checks: [
      { name: "every product row", rows: "right", sum, where: { field: "right.account_id", op: "not_blank" } },
      { name: "ordered", rows: "right", sum, where: { field: "right.order_count", op: "gt", value: 0 } },
      { name: "not in the CRM", rows: "right", sum, where: { matched: false } },
      {
        name: "Cancelled, ordered in 90 days", rows: "right", sum,
        where: { all: [
          { field: "left.status", op: "eq", value: "Cancelled" },
          { field: "right.last_order_date", op: "within_days", value: 90 },
        ] },
      },
      { name: "never ordered", rows: "right", sum, where: { field: "right.order_count", op: "eq", value: 0 } },
    ],
  }, rules);
  const check = (name: string) => m.checks.find((c) => c.name === name)!;

  it("every product row: 1,150, sum 5,702,327.58, average 4,958.55", () => {
    expect(check("every product row").count).toBe(1150);
    expect(check("every product row").sum).toEqual({
      field: "right.total_value", total: 5702327.58, average: 4958.55, values: 1150, skipped: 0,
    });
  });

  it("ordered at least once: 860, same sum, average 6,630.61", () => {
    expect(check("ordered").count).toBe(860);
    expect(check("ordered").sum?.total).toBe(5702327.58);
    expect(check("ordered").sum?.average).toBe(6630.61);
  });

  it("not in the CRM: 140, sum 723,259.49, average 5,166.14", () => {
    expect(check("not in the CRM").count).toBe(140);
    expect(check("not in the CRM").sum?.total).toBe(723259.49);
    expect(check("not in the CRM").sum?.average).toBe(5166.14);
  });

  it("Cancelled in the CRM but ordered in 90 days: 39, sum 247,532.91, average 6,347.00", () => {
    expect(check("Cancelled, ordered in 90 days").count).toBe(39);
    expect(check("Cancelled, ordered in 90 days").sum?.total).toBe(247532.91);
    expect(check("Cancelled, ordered in 90 days").sum?.average).toBe(6347);
  });

  it("never ordered: 290, sum 0, average 0", () => {
    expect(check("never ordered").sum).toMatchObject({ total: 0, average: 0, values: 290, skipped: 0 });
  });

  it("a check without sum is unchanged", () => {
    const plain = matchFiles({
      left: { file: CRM, key: "customer_id" },
      right: { file: PRODUCT, key: "account_id" },
      checks: [{ name: "x", rows: "right", where: { matched: false } }],
    });
    expect(plain.checks[0].count).toBe(140);
    expect(plain.checks[0].sum).toBeUndefined();
  });

  it("never returns rows or IDs", () => {
    expect(JSON.stringify(m)).not.toContain("CUS-");
  });
});

describe("sum and average: messy values", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-sum-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const left = join(dir, "left.csv");
  const right = join(dir, "right.csv");
  writeFileSync(left, "id\na\nb\nc\nd\ne\nf\n");
  writeFileSync(right, 'id,value\na,\nb,n/a\nc,"1,200.50"\nd,"£1,200.50"\ne,-12.5\nf,abc\n');

  it("skips blanks and non-numbers, never counting them as 0", () => {
    const m = matchFiles({
      left: { file: left, key: "id" },
      right: { file: right, key: "id" },
      checks: [{ name: "all", rows: "right", sum: "right.value", where: { matched: true } }],
    });
    expect(m.checks[0].count).toBe(6);
    expect(m.checks[0].sum).toEqual({ field: "right.value", total: 2388.5, average: 796.17, values: 3, skipped: 3 });
    expect(m.checks[0].warnings.join(" ")).toMatch(/3 value\(s\).*right\.value/);
  });

  it("no numbers to add: sum 0, average empty", () => {
    const m = matchFiles({
      left: { file: left, key: "id" },
      right: { file: right, key: "id" },
      checks: [{ name: "none", rows: "right", sum: "right.value", where: { matched: false } }],
    });
    expect(m.checks[0].sum).toEqual({ field: "right.value", total: 0, average: null, values: 0, skipped: 0 });
  });

  it("refuses a sum on the other side, so a repeated key can't be added twice", () => {
    expect(() => matchFiles({
      left: { file: left, key: "id" },
      right: { file: right, key: "id" },
      checks: [{ name: "x", rows: "left", sum: "right.value", where: { matched: true } }],
    })).toThrow(/side being counted/);
  });

  it("names a missing or badly written column", () => {
    const run = (sum: string) => () => matchFiles({
      left: { file: left, key: "id" },
      right: { file: right, key: "id" },
      checks: [{ name: "x", rows: "right", sum, where: { matched: true } }],
    });
    expect(run("right.amount")).toThrow(/amount/);
    expect(run("value")).toThrow(/right\.<column>/);
  });
});
