// Guides beyond customer lists: a bank export into a statement import layout,
// a supplier's products into a shop's product CSV layout, expense categories
// tidied with a lookup table, big refunds and orders marked for review, rent
// payments matched to tenants, and tenancies ending soon with no renewal.
// Every number on those pages comes from here. Expected values were worked
// out by hand (and with Python's csv and decimal modules) from the fixtures,
// row by row, before Sift was run, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { matchFiles, type MatchCheck, type MatchRequest } from "./match";
import { at } from "./answerkey.testutil";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// --- 4. Big refunds and orders marked for review -----------------------------

describe("guide: flag big refunds and orders for review", () => {
  const TXNS = at("shop_transactions_nov.csv");
  const where = {
    any: [
      { all: [{ field: "type", op: "eq", value: "refund" }, { field: "amount", op: "gte", value: 100 }] },
      { all: [{ field: "type", op: "eq", value: "order" }, { field: "amount", op: "gte", value: 1000 }] },
    ],
  };

  it("sift_count: 7 of 18 meet it, worth 5,465.00 (both engines)", async () => {
    const req = { where: where as never, sum: "amount" };
    const mem = countFile(TXNS, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: TXNS }, {}, req)).where!;
    expect(duck).toEqual(mem);
    expect(mem).toMatchObject({ count: 7, of: 18, sum: { total: 5465, values: 7, skipped: 0 } });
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
