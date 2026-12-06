// The answer-key numbers (test-data/ANSWERS.md), shared by every test that
// must reproduce them: each file format and each engine. Not a test file
// itself. Numbers here are never adjusted to make a test pass.
import { expect } from "vitest";
import { fileURLToPath } from "node:url";
import type { MatchCheck } from "./match";

export const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
export const RULES_PATH = fileURLToPath(new URL("../../rules.companies.json", import.meta.url));

const GAP: [string, string] = ["right.signup_date", "right.first_order_date"];
const STALE = { any: [{ field: "right.last_order_date", op: "blank" }, { field: "right.last_order_date", op: "older_than_days", value: 90 }] };

export const PRODUCT_CHECKS: MatchCheck[] = [
  { name: "never ordered", rows: "right", where: { field: "right.order_count", op: "eq", value: 0 } },
  { name: "never ordered, in CRM", rows: "right", where: { all: [{ field: "right.order_count", op: "eq", value: 0 }, { matched: true }] } },
  { name: "paying stale", rows: "left", where: { all: [{ field: "left.status", op: "eq", value: "Paying" }, STALE] } as any },
  { name: "cancelled but ordering", rows: "right", sum: "right.total_value", where: { all: [{ field: "left.status", op: "eq", value: "Cancelled" }, { field: "right.last_order_date", op: "within_days", value: 90 }] } },
  { name: "not in CRM", rows: "right", sum: "right.total_value", where: { matched: false } },
  { name: "old enough", rows: "right", where: { field: "right.signup_date", op: "older_than_days", value: 30 } },
  { name: "activated in 30 days", rows: "right", where: { all: [
    { field: "right.signup_date", op: "older_than_days", value: 30 },
    { days_between: GAP, op: "gte", value: 0 },
    { days_between: GAP, op: "lte", value: 30 },
  ] } },
  { name: "gap at most 30", rows: "right", where: { days_between: GAP, op: "lte", value: 30 } },
  { name: "all gaps", rows: "right", days: GAP, where: { field: "right.account_id", op: "not_blank" } },
];

export const COMMS_CHECKS: MatchCheck[] = [
  { name: "sent 30d, Cancelled", rows: "right", where: { all: [{ field: "right.last_sent_date", op: "within_days", value: 30 }, { field: "left.status", op: "eq", value: "Cancelled" }] } },
  { name: "sent 30d, unsubscribed", rows: "right", where: { all: [{ field: "right.last_sent_date", op: "within_days", value: 30 }, { field: "right.subscribed", op: "eq", value: "no" }] } },
];

export function expectProfile(p: any) {
  expect(p.rows).toBe(1200);
  expect(p.columns).toBe(10);
  expect(p.blanks).toMatchObject({ customer_id: 112, owner: 45, status: 9, email: 0, record_id: 0 });
  expect(p.untrimmed.email).toBe(10);
  expect(p.formats.phone).toMatchObject({ standard: 925, notStandard: 275, fixable: 260, flagOnly: 15, blank: 0 });
  expect(p.formats.postcode).toMatchObject({ standard: 1060, notStandard: 140 });
  expect(p.formats.company_name.notStandard).toBe(80);
}

export function expectCount(c: any) {
  expect(c.rows).toBe(1200);
  expect(c.duplicates.exact.duplicateRows).toBe(27);
  expect(c.duplicates.normalised.duplicateRows).toBe(37);
  expect(c.duplicates.normalised.distinctValues).toBe(1163);
  expect(c.missing).toEqual({ customer_id: 112, owner: 45, status: 9, email: 0 });
  expect(c.invalid.status).toMatchObject({ invalid: 9, blank: 9, valid: 1182 });
  expect(c.invalid.status.values.slice(0, 2)).toEqual([{ value: "TBC", count: 4 }, { value: "Cancelled?", count: 3 }]);
}

export function expectProductMatch(m: any) {
  const c = (n: string) => m.checks.find((x: any) => x.name === n);
  expect(m.right.rows).toBe(1150);
  expect(m.left.distinctKeys).toBe(1051);
  expect(m.left.blankKeys).toBe(112);
  expect([m.matched, m.leftOnly, m.rightOnly, m.matchRatePct]).toEqual([1010, 41, 140, "96.1%"]);
  expect(c("never ordered").count).toBe(290);
  expect(c("never ordered, in CRM").count).toBe(250);
  expect(c("paying stale").count).toBe(64);
  expect(c("cancelled but ordering").count).toBe(39);
  expect(c("cancelled but ordering").sum).toMatchObject({ total: 247532.91, average: 6347, values: 39, skipped: 0 });
  expect(c("not in CRM").count).toBe(140);
  expect(c("not in CRM").sum).toMatchObject({ total: 723259.49, average: 5166.14 });
  expect(c("old enough").count).toBe(1136);
  expect(c("activated in 30 days").count).toBe(172);
  expect(c("gap at most 30").count).toBe(184);
  expect(c("all gaps").days).toEqual({
    from: "right.signup_date", to: "right.first_order_date",
    median: 130, average: 201.9, min: 0, max: 919, values: 860, skipped: 290, negative: 0,
  });
}

export function expectCommsMatch(m: any) {
  expect(m.right.rows).toBe(975);
  expect(m.rightOnly).toBe(75);
  expect(m.checks.map((x: any) => x.count)).toEqual([23, 12]);
}
