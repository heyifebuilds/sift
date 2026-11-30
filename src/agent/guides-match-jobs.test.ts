// Six guides beyond customer lists, each two files joined with sift_match.
// The numbers were worked out by hand with Python's csv, datetime and decimal
// modules before Sift ran, and are not adjusted. Both engines.
import { describe, expect, it } from "vitest";
import { duckMatch } from "./duck";
import { matchFiles, type MatchCheck, type MatchResult } from "./match";
import { at } from "./answerkey.testutil";

type Norm = Array<"trim" | "lowercase">;

async function both(
  left: [string, string], right: [string, string], asOf: string, checks: MatchCheck[], normaliseKeys?: Norm,
): Promise<MatchResult> {
  const l = { file: at(left[0]), key: left[1] };
  const r = { file: at(right[0]), key: right[1] };
  const mem = matchFiles({ left: l, right: r, asOf, checks, ...(normaliseKeys ? { normaliseKeys } : {}) });
  const duck = await duckMatch({
    left: { source: { type: "file", path: l.file }, key: l.key },
    right: { source: { type: "file", path: r.file }, key: r.key },
    asOf, checks, normaliseKeys,
  });
  for (const k of ["matched", "leftOnly", "rightOnly"] as const) expect(duck[k]).toBe(mem[k]);
  expect(duck.checks.map((c) => [c.count, c.customers, c.sum])).toEqual(mem.checks.map((c) => [c.count, c.customers, c.sum]));
  return mem;
}

describe("stock not sold in 90 days (stock_on_hand.csv to stock_sales.csv)", () => {
  const checks: MatchCheck[] = [
    {
      name: "in stock, no sale in 90 days", rows: "left", sum: "left.stock_value",
      where: { all: [{ field: "left.qty_on_hand", op: "gt", value: 0 }, { not: { field: "right.sold_on", op: "within_days", value: 90 } }] },
    },
    { name: "never sold", rows: "left", sum: "left.stock_value", where: { matched: false } },
  ];
  it("6 products, 1,427.00 of stock, one value blank; 3 never sold, 275.00", async () => {
    const m = await both(["stock_on_hand.csv", "sku"], ["stock_sales.csv", "sku"], "2026-11-30", checks);
    expect(m).toMatchObject({ matched: 9, leftOnly: 3, rightOnly: 1 });
    expect(m.right.keysOnSeveralRows).toBe(3);
    expect(m.checks[0]).toMatchObject({ count: 6, customers: 6, sum: { total: 1427, values: 5, skipped: 1 } });
    expect(m.checks[1]).toMatchObject({ count: 3, sum: { total: 275, values: 2, skipped: 1 } });
  });
});

describe("licences nobody uses (software_seats.csv to app_logins.csv)", () => {
  const checks: MatchCheck[] = [
    { name: "no login in 60 days", rows: "left", sum: "left.monthly_cost", where: { not: { field: "right.logged_in_on", op: "within_days", value: 60 } } },
    { name: "never logged in", rows: "left", sum: "left.monthly_cost", where: { matched: false } },
  ];
  it("trimmed and lowercased: 6 seats, 96.00 a month, one cost blank; 3 never logged in, 42.00", async () => {
    const m = await both(["software_seats.csv", "seat_email"], ["app_logins.csv", "user_email"], "2026-11-30", checks, ["trim", "lowercase"]);
    expect(m).toMatchObject({ matched: 9, leftOnly: 3, rightOnly: 1 });
    expect(m.checks[0]).toMatchObject({ count: 6, sum: { total: 96, values: 5, skipped: 1 } });
    expect(m.checks[1]).toMatchObject({ count: 3, sum: { total: 42, values: 2, skipped: 1 } });
  });
  it("compared exactly, Jon.Mock@Example.com misses: 7 seats, 108.00", async () => {
    const m = await both(["software_seats.csv", "seat_email"], ["app_logins.csv", "user_email"], "2026-11-30", checks);
    expect(m).toMatchObject({ matched: 8, leftOnly: 4, rightOnly: 2 });
    expect(m.checks[0]).toMatchObject({ count: 7, sum: { total: 108 } });
    expect(m.checks[1]).toMatchObject({ count: 4, sum: { total: 54 } });
  });
});

describe("signed up but didn't turn up (workshop_registrations.csv to workshop_checkins.csv)", () => {
  const booked = { field: "left.status", op: "eq" as const, value: "booked" };
  const checks: MatchCheck[] = [
    { name: "no-shows", rows: "left", where: { all: [booked, { matched: false }] } },
    { name: "turned up", rows: "left", where: { all: [booked, { matched: true }] } },
    { name: "walk-ins", rows: "right", where: { matched: false } },
    { name: "cancelled but came", rows: "left", where: { all: [{ field: "left.status", op: "eq", value: "cancelled" }, { matched: true }] } },
  ];
  it("trimmed and lowercased: 4 no-shows on 5 rows, 7 of 11 came, 2 walk-ins, 1 cancelled but came", async () => {
    const m = await both(["workshop_registrations.csv", "email"], ["workshop_checkins.csv", "email"], "2026-11-30", checks, ["trim", "lowercase"]);
    expect(m).toMatchObject({ matched: 8, leftOnly: 5, rightOnly: 2 });
    expect(m.checks[0]).toMatchObject({ count: 5, customers: 4 });
    expect(m.checks[1]).toMatchObject({ count: 7, customers: 7 });
    expect(m.checks[2]).toMatchObject({ count: 2, customers: 2 });
    expect(m.checks[3].count).toBe(1);
  });
  it("compared exactly, Cat's check-in misses: 5 no-shows, 3 walk-ins", async () => {
    const m = await both(["workshop_registrations.csv", "email"], ["workshop_checkins.csv", "email"], "2026-11-30", checks);
    expect(m.checks[0]).toMatchObject({ count: 6, customers: 5 });
    expect(m.checks[2].count).toBe(3);
  });
});

describe("staff missing from timesheets (payroll_staff.csv to timesheets_november.csv)", () => {
  const active = { field: "left.status", op: "eq" as const, value: "active" };
  const checks: MatchCheck[] = [
    { name: "active, no timesheet at all", rows: "left", sum: "left.monthly_pay", where: { all: [active, { matched: false }] } },
    {
      name: "active, none for the last week", rows: "left", sum: "left.monthly_pay",
      where: { all: [active, { not: { field: "right.week_ending", op: "within_days", value: 6 } }] },
    },
    { name: "timesheets for someone not on payroll", rows: "right", where: { matched: false } },
  ];
  it("3 active staff with no timesheet (4,650.00 pay, one blank), 5 missing the last week (8,550.00), 1 stranger", async () => {
    const m = await both(["payroll_staff.csv", "employee_id"], ["timesheets_november.csv", "employee_id"], "2026-11-30", checks);
    expect(m).toMatchObject({ matched: 8, leftOnly: 4, rightOnly: 1 });
    expect(m.checks[0]).toMatchObject({ count: 3, sum: { total: 4650, values: 2, skipped: 1 } });
    expect(m.checks[1]).toMatchObject({ count: 5, sum: { total: 8550, values: 4, skipped: 1 } });
    expect(m.checks[2].count).toBe(1);
  });
});

describe("donors who gave last year but not this year (donations_export.csv to itself)", () => {
  // asOf is the last day of this year, so within 364 days is exactly 2026 and
  // more than 364 but within 729 days is exactly 2025.
  const lastYear = { all: [
    { field: "left.gift_date", op: "older_than_days" as const, value: 364 },
    { field: "left.gift_date", op: "within_days" as const, value: 729 },
  ] };
  const checks: MatchCheck[] = [
    { name: "gave last year", rows: "left", sum: "left.amount", where: lastYear },
    {
      name: "gave last year, not this year", rows: "left", sum: "left.amount",
      where: { all: [lastYear, { not: { field: "right.gift_date", op: "within_days", value: 364 } }] },
    },
  ];
  it("9 donors gave in 2025; 6 of them gave nothing in 2026, 725.00 across 9 gifts, one amount blank", async () => {
    const m = await both(["donations_export.csv", "donor_id"], ["donations_export.csv", "donor_id"], "2026-12-31", checks);
    expect(m).toMatchObject({ matched: 12, leftOnly: 0, rightOnly: 0 });
    expect(m.checks[0]).toMatchObject({ count: 12, customers: 9, sum: { total: 1085, values: 11, skipped: 1 } });
    expect(m.checks[1]).toMatchObject({ count: 9, customers: 6, sum: { total: 725, values: 8, skipped: 1 } });
  });
});

describe("wholesale customers whose orders dropped off (wholesale_accounts.csv to wholesale_orders.csv)", () => {
  const trade = { field: "left.account_type", op: "eq" as const, value: "trade" };
  const checks: MatchCheck[] = [
    {
      name: "ordered before, nothing in 60 days", rows: "left", sum: "left.total_spent",
      where: { all: [trade, { matched: true }, { not: { field: "right.order_date", op: "within_days", value: 60 } }] },
    },
    { name: "trade, never ordered", rows: "left", where: { all: [trade, { matched: false }] } },
  ];
  it("5 trade accounts dropped off, 11,815.75 spent before, one total blank; 1 never ordered", async () => {
    const m = await both(["wholesale_accounts.csv", "account_id"], ["wholesale_orders.csv", "account_id"], "2026-11-30", checks);
    expect(m).toMatchObject({ matched: 11, leftOnly: 1, rightOnly: 1 });
    expect(m.checks[0]).toMatchObject({ count: 5, sum: { total: 11815.75, values: 4, skipped: 1 } });
    expect(m.checks[1].count).toBe(1);
  });
});
