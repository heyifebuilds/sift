// Invoices against payments: the numbers in test-data/ANSWERS.md, worked out
// with Python's csv and decimal modules, not adjusted. Both engines.
import { describe, expect, it } from "vitest";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { matchFiles, type MatchCheck, type MatchRequest } from "./match";
import { at } from "./answerkey.testutil";

const INVOICES = at("invoices.csv");
const PAYMENTS = at("payments.csv");

const CHECKS: MatchCheck[] = [
  { name: "no payment", rows: "left", where: { matched: false }, sum: "left.amount" },
  {
    name: "overdue, no payment", rows: "left",
    where: { all: [{ matched: false }, { field: "left.due_date", op: "older_than_days", value: 0 }] },
    sum: "left.amount",
  },
  { name: "open but paid", rows: "left", where: { all: [{ field: "left.status", op: "eq", value: "open" }, { matched: true }] } },
];

const request = (normalise: boolean): MatchRequest => ({
  left: { file: INVOICES, key: "invoice_no" },
  right: { file: PAYMENTS, key: "invoice_no" },
  asOf: "2026-11-01",
  checks: CHECKS,
  ...(normalise ? { normaliseKeys: ["trim", "lowercase"] as Array<"trim" | "lowercase"> } : {}),
});

async function both(normalise: boolean) {
  const mem = matchFiles(request(normalise));
  const r = request(normalise);
  const duck = await duckMatch({
    left: { source: { type: "file", path: INVOICES }, key: "invoice_no" },
    right: { source: { type: "file", path: PAYMENTS }, key: "invoice_no" },
    asOf: r.asOf, checks: r.checks, normaliseKeys: r.normaliseKeys,
  });
  for (const k of ["matched", "leftOnly", "rightOnly"] as const) expect(duck[k]).toBe(mem[k]);
  expect(duck.checks.map((c) => [c.count, c.sum])).toEqual(mem.checks.map((c) => [c.count, c.sum]));
  return mem;
}

describe("invoices matched to payments", () => {
  it("compared exactly: 6 paid, 6 with no payment, 2 payments for no invoice", async () => {
    const m = await both(false);
    expect(m).toMatchObject({ matched: 6, leftOnly: 6, rightOnly: 2 });
    expect(m.right.keysOnSeveralRows).toBe(1); // INV-2002 paid in two parts
  });

  it("6 invoices with no payment, 4,623.75 of them, one amount blank", async () => {
    const m = await both(false);
    expect(m.checks[0]).toMatchObject({ count: 6, sum: { total: 4623.75, values: 5, skipped: 1 } });
  });

  it("3 overdue with no payment, 1,435.75", async () => {
    const m = await both(false);
    expect(m.checks[1]).toMatchObject({ count: 3, sum: { total: 1435.75 } });
  });

  it("1 invoice still open though a payment exists (part paid)", async () => {
    const m = await both(false);
    expect(m.checks[2].count).toBe(1);
  });

  it("trimmed and lowercased, inv-2005 matches too: 5 with no payment, 2 overdue", async () => {
    const m = await both(true);
    expect(m.matched).toBe(7);
    expect(m.checks[0].count).toBe(5);
    expect(m.checks[1]).toMatchObject({ count: 2, sum: { total: 795.75 } });
  });
});

describe("invoices on their own", () => {
  it("7 open, 6,123.75, average 1,020.63 rounded half up, one amount blank", async () => {
    const req = { where: { field: "status", op: "eq" as const, value: "open" }, sum: "amount" };
    const mem = countFile(INVOICES, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: INVOICES }, {}, req)).where!;
    expect(duck).toEqual(mem);
    expect(mem).toMatchObject({ count: 7, of: 12, sum: { total: 6123.75, average: 1020.63, values: 6, skipped: 1 } });
  });
});
