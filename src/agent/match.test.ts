// Slice 3: match. Numbers come from test-data/ANSWERS.md and are not adjusted.
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadRules } from "./rules";
import { matchFiles } from "./match";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const CRM = at("crm_companies.csv");
const PRODUCT = at("product_accounts.csv");
const COMMS = at("comms_contacts.csv");
const rules = loadRules(fileURLToPath(new URL("../../rules.companies.json", import.meta.url)));

describe("match: CRM customer_id to product account_id", () => {
  const m = matchFiles({
    left: { file: CRM, key: "customer_id" },
    right: { file: PRODUCT, key: "account_id" },
    checks: [
      { name: "never ordered", rows: "right", where: { field: "right.order_count", op: "eq", value: 0 } },
      {
        name: "never ordered and in the CRM", rows: "right",
        where: { all: [{ field: "right.order_count", op: "eq", value: 0 }, { matched: true }] },
      },
      {
        name: "Paying, no order in 90 days or ever", rows: "left",
        where: {
          all: [
            { field: "left.status", op: "eq", value: "Paying" },
            { any: [
              { field: "right.last_order_date", op: "blank" },
              { field: "right.last_order_date", op: "older_than_days", value: 90 },
            ] },
          ],
        },
      },
    ],
  }, rules);
  const check = (name: string) => m.checks.find((c) => c.name === name)!;

  it("1,150 product rows and 1,051 unique CRM IDs", () => {
    expect(m.right.rows).toBe(1150);
    expect(m.left.distinctKeys).toBe(1051);
    expect(m.left.blankKeys).toBe(112);
  });

  it("1,010 in both, 41 CRM only, 140 product only", () => {
    expect(m.matched).toBe(1010);
    expect(m.leftOnly).toBe(41);
    expect(m.rightOnly).toBe(140);
  });

  it("match rate 96.1%", () => {
    expect(m.matchRatePct).toBe("96.1%");
    expect(m.matchRate).toBeCloseTo(1010 / 1051, 4);
  });

  it("290 never ordered, 250 of them in the CRM", () => {
    expect(check("never ordered").count).toBe(290);
    expect(check("never ordered and in the CRM").count).toBe(250);
  });

  it("64 Paying with no order in the last 90 days or ever", () => {
    expect(m.asOf).toBe("2026-11-01");
    expect(check("Paying, no order in 90 days or ever").count).toBe(64);
    expect(check("Paying, no order in 90 days or ever").warnings).toEqual([]);
  });
});

describe("match: CRM customer_id to comms customer_id", () => {
  const m = matchFiles({
    left: { file: CRM, key: "customer_id" },
    right: { file: COMMS, key: "customer_id" },
    checks: [
      {
        name: "sent in last 30 days, status Cancelled", rows: "right",
        where: { all: [
          { field: "right.last_sent_date", op: "within_days", value: 30 },
          { field: "left.status", op: "eq", value: "Cancelled" },
        ] },
      },
      {
        name: "sent in last 30 days, unsubscribed", rows: "right",
        where: { all: [
          { field: "right.last_sent_date", op: "within_days", value: 30 },
          { field: "right.subscribed", op: "eq", value: "no" },
        ] },
      },
    ],
  }, rules);

  it("975 comms rows, 75 comms IDs not in the CRM", () => {
    expect(m.right.rows).toBe(975);
    expect(m.rightOnly).toBe(75);
  });

  it("23 sent to in the last 30 days while Cancelled in the CRM", () => {
    expect(m.checks[0].count).toBe(23);
  });

  it("12 sent to in the last 30 days while unsubscribed", () => {
    expect(m.checks[1].count).toBe(12);
  });
});

describe("match: safety and plain errors", () => {
  it("never returns rows or emails", () => {
    const m = matchFiles({ left: { file: CRM, key: "customer_id" }, right: { file: COMMS, key: "customer_id" } });
    expect(JSON.stringify(m)).not.toContain("@");
    expect(JSON.stringify(m)).not.toContain("CUS-");
  });

  it("refuses a date condition with no as_of rather than reading the clock", () => {
    expect(() => matchFiles({
      left: { file: CRM, key: "customer_id" },
      right: { file: COMMS, key: "customer_id" },
      checks: [{ name: "x", rows: "right", where: { field: "right.last_sent_date", op: "within_days", value: 30 } }],
    })).toThrow(/asOf/);
  });

  it("names a missing column instead of counting zero", () => {
    expect(() => matchFiles({
      left: { file: CRM, key: "customer_id" },
      right: { file: COMMS, key: "customer_id" },
      checks: [{ name: "x", rows: "left", where: { field: "left.Status Name", op: "eq", value: "Cancelled" } }],
    })).toThrow(/Status Name/);
    expect(() => matchFiles({ left: { file: CRM, key: "id" }, right: { file: COMMS, key: "customer_id" } }))
      .toThrow(/no column called id/);
  });
});
