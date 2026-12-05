// Health measures, slice 2: the definitions file and the first four measures.
// Numbers come from test-data/measures-key.json, written by
// test-data/answer_key_measures.py in plain Python, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDefinitions, measure } from "./measures";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const key = JSON.parse(readFileSync(root("test-data/measures-key.json"), "utf8"));

describe("health measures on the fake company: the first four", () => {
  const m = measure(loadDefinitions(root("measures.sample.json")));

  it("34 complete months, January 2024 to October 2026", () => {
    expect(m.asOf).toBe("2026-11-01");
    expect(m.months.map((x) => x.month)).toEqual(key.months.map((x: any) => x.month));
    expect(m.months.length).toBe(34);
  });

  it("every month matches the key: new customers, active share, revenue, orders per active", () => {
    for (const k of key.months) {
      const got = m.months.find((x) => x.month === k.month)!;
      expect({
        month: got.month,
        new_customers: got.newCustomers,
        onboarded: got.onboarded,
        active: got.active,
        active_share: got.activeSharePct,
        revenue: got.revenue.toFixed(2),
        orders: got.orders,
        orders_per_active: got.ordersPerActive === null ? null : got.ordersPerActive.toFixed(2),
      }).toEqual({
        month: k.month,
        new_customers: k.new_customers,
        onboarded: k.onboarded,
        active: k.active,
        active_share: k.active_share,
        revenue: k.revenue,
        orders: k.orders,
        orders_per_active: k.orders_per_active,
      });
    }
  });

  it("every month matches the key: activation rate and time to activation", () => {
    for (const k of key.months) {
      const got = m.months.find((x) => x.month === k.month)!;
      expect({
        month: got.month,
        activated: got.activated,
        activation_rate: got.activationRatePct,
        time_to_activation: got.timeToActivation === null ? null : got.timeToActivation.toFixed(1),
      }).toEqual({
        month: k.month,
        activated: k.activated ?? null,
        activation_rate: k.activation_rate ?? null,
        time_to_activation: k.time_to_activation ?? null,
      });
    }
  });

  it("every month matches the key: repeat rate and win-back rate", () => {
    for (const k of key.months) {
      const got = m.months.find((x) => x.month === k.month)!;
      expect({
        month: got.month,
        repeated: got.repeated,
        repeat_rate: got.repeatRatePct,
        dormant: got.dormant,
        won_back: got.wonBack,
        win_back_rate: got.winBackRatePct,
      }).toEqual({
        month: k.month,
        repeated: k.repeated ?? null,
        repeat_rate: k.repeat_rate ?? null,
        dormant: k.dormant,
        won_back: k.won_back,
        win_back_rate: k.win_back_rate,
      });
    }
  });

  it("repeat and win-back in ANSWERS.md: September 44.4% and 8.4%, October repeat not yet", () => {
    const at = (month: string) => m.months.find((x) => x.month === month)!;
    expect(at("2026-09")).toMatchObject({ repeated: 166, repeatRatePct: "44.4%", dormant: 251, wonBack: 21, winBackRatePct: "8.4%" });
    expect(at("2026-10")).toMatchObject({ repeated: null, repeatRate: null, repeatRatePct: null, dormant: 263, wonBack: 17, winBackRatePct: "6.5%" });
    expect(at("2024-01")).toMatchObject({ dormant: 0, wonBack: 0, winBackRate: null, winBackRatePct: null });
  });

  it("activation in ANSWERS.md: September 74.1% in 4.0 days, October not yet", () => {
    const at = (month: string) => m.months.find((x) => x.month === month)!;
    expect(at("2026-09")).toMatchObject({ activated: 20, activationRatePct: "74.1%", timeToActivation: 4 });
    expect(at("2026-10")).toMatchObject({ activated: null, activationRate: null, activationRatePct: null, timeToActivation: null });
    expect(at("2025-06")).toMatchObject({ activated: 2, activationRatePct: "6.5%", timeToActivation: 6 });
  });

  it("the months in ANSWERS.md", () => {
    const at = (month: string) => m.months.find((x) => x.month === month)!;
    expect(at("2026-09")).toMatchObject({ newCustomers: 27, active: 374, onboarded: 1133, activeSharePct: "33.0%", orders: 2775 });
    expect(at("2026-09").revenue).toBe(594996.52);
    expect(at("2026-10")).toMatchObject({ newCustomers: 17, active: 222, onboarded: 1150, activeSharePct: "19.3%", ordersPerActive: 8.18 });
  });

  it("revenue across every month adds back to the account file's total", () => {
    const pence = m.months.reduce((a, x) => a + Math.round(x.revenue * 100), 0);
    expect(pence).toBe(570232758);
    expect(m.months.reduce((a, x) => a + x.orders, 0)).toBe(26241);
  });

  it("nothing skipped on clean data, and never rows; account IDs only where the summary disagrees", () => {
    expect(m.skipped).toMatchObject({ ordersUnknownAccount: 0, ordersBadDate: 0, ordersBadValue: 0, accountsNoSignup: 0 });
    expect(m.warnings).toHaveLength(1);
    expect(m.warnings[0]).toMatch(/^12 account\(s\): order_count in the accounts file disagrees with the orders file/);
    const { summaryCheck, ...rest } = m;
    expect(JSON.stringify(rest)).not.toContain("CUS-");
    expect(JSON.stringify(m)).not.toContain("ORD-");
    expect(summaryCheck).toMatchObject({ accountsCompared: 1150, disagree: { order_count: 12, total_value: 0, first_order_date: 0, last_order_date: 0 } });
    expect(summaryCheck!.accounts).toMatchObject({ total: 12, more: 0 });
  });

  it("totals over the whole run, as in ANSWERS.md", () => {
    expect(m.totals).toEqual({ orders: 26241, accountsWithOrders: 860, revenue: 5702327.58 });
  });

  it("echoes the definitions it used, so a number can be traced to its rules", () => {
    expect(m.definitions).toMatchObject({ as_of: "2026-11-01", activation_window_days: 30, dormant_after_days: 60 });
  });
});

describe("health measures: messy exports", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-measures-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "accounts.csv"), [
    "id,signed_up",
    "a,2026-01-05",
    "b,2026-01-20",
    "b,2026-01-20", // the same account twice
    "c,", // no sign-up date
    "d,10/02/2026", // day first: 10 February
  ].join("\n") + "\n");
  writeFileSync(join(dir, "orders.csv"), [
    "acct,when,amount",
    "a,2026-01-10,100.00",
    'a,2026-01-15,"£50.50"',
    "b,2026-02-03,20",
    "x,2026-01-12,999", // not in the accounts file
    "a,not a date,10",
    "b,2026-02-04,n/a",
    "d,2026-03-05,30", // after as_of
  ].join("\n") + "\n");
  const defsPath = join(dir, "measures.json");
  writeFileSync(defsPath, JSON.stringify({
    as_of: "2026-03-01",
    accounts: { file: "accounts.csv", id: "id", signup_date: "signed_up" },
    orders: { file: "orders.csv", account_id: "acct", date: "when", value: "amount" },
  }));
  const m = measure(loadDefinitions(defsPath));

  it("counts January and February, and nothing past as_of", () => {
    expect(m.months.map((x) => x.month)).toEqual(["2026-01", "2026-02"]);
    expect(m.months[0]).toMatchObject({
      newCustomers: 2, onboarded: 2, active: 1, activeSharePct: "50.0%", revenue: 150.5, orders: 2, ordersPerActive: 2,
    });
    expect(m.months[1]).toMatchObject({
      newCustomers: 1, onboarded: 3, active: 1, activeSharePct: "33.3%", revenue: 20, orders: 1, ordersPerActive: 1,
    });
  });

  it("says what it left out, and why, without inventing anything", () => {
    expect(m.skipped).toEqual({
      accountsRepeated: 1, accountsNoSignup: 1,
      ordersUnknownAccount: 1, ordersUnknownAccountValue: 999,
      ordersBadDate: 1, ordersBadValue: 1, ordersOnOrAfterAsOf: 1,
      firstOrderBeforeSignup: 0,
    });
    const w = m.warnings.join(" ");
    expect(w).toMatch(/1 order.*999\.00.*not in the accounts file/);
    expect(w).toMatch(/1 account.*more than once/);
    expect(w).toMatch(/1 account.*no readable sign-up date/);
  });

  it("plain errors for a bad definitions file", () => {
    const bad = (defs: unknown) => {
      const p = join(dir, "bad.json");
      writeFileSync(p, JSON.stringify(defs));
      return () => measure(loadDefinitions(p));
    };
    expect(bad({ accounts: { file: "accounts.csv", id: "id", signup_date: "signed_up" } })).toThrow(/as_of/);
    expect(bad({ as_of: "1 March", accounts: {}, orders: {} })).toThrow(/as_of/);
    expect(bad({
      as_of: "2026-03-01",
      accounts: { file: "accounts.csv", id: "id", signup_date: "joined" },
      orders: { file: "orders.csv", account_id: "acct", date: "when", value: "amount" },
    })).toThrow(/no column called joined/);
    expect(bad({ as_of: "2026-03-01", accounts: { file: "accounts.csv", id: "id" }, orders: {} })).toThrow(/signup_date/);
  });
});

describe("health measures: activation edge cases", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-activation-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "accounts.csv"), [
    "id,signed_up",
    "p,2026-01-05", // first order 3 days later: activated
    "q,2026-01-10", // first order 41 days later: too late
    "r,2026-01-20", // first order before sign-up: not activated, flagged
    "s,2026-01-25", // only order has no readable value, but its date still counts: 3 days
    "t,2026-02-15", // 5 days
  ].join("\n") + "\n");
  writeFileSync(join(dir, "orders.csv"), [
    "acct,when,amount",
    "p,2026-01-08,10",
    "p,2026-03-01,10",
    "q,2026-02-20,10",
    "r,2026-01-15,10",
    "r,2026-02-01,10",
    "s,2026-01-28,n/a",
    "t,2026-02-20,10",
  ].join("\n") + "\n");
  const defsPath = join(dir, "measures.json");
  writeFileSync(defsPath, JSON.stringify({
    as_of: "2026-04-01",
    accounts: { file: "accounts.csv", id: "id", signup_date: "signed_up" },
    orders: { file: "orders.csv", account_id: "acct", date: "when", value: "amount" },
    activation_window_days: 30,
  }));
  const m = measure(loadDefinitions(defsPath));
  const at = (month: string) => m.months.find((x) => x.month === month)!;

  it("January: 2 of 4 activated, median 3.0 days", () => {
    expect(at("2026-01")).toMatchObject({
      newCustomers: 4, activated: 2, activationRate: 0.5, activationRatePct: "50.0%", timeToActivation: 3,
    });
  });

  it("February: 1 of 1, 5.0 days. March: its window hasn't closed", () => {
    expect(at("2026-02")).toMatchObject({ activated: 1, activationRatePct: "100.0%", timeToActivation: 5 });
    expect(at("2026-03")).toMatchObject({ newCustomers: 0, activated: null, activationRatePct: null });
  });

  it("flags a first order before sign-up instead of hiding it", () => {
    expect(m.skipped.firstOrderBeforeSignup).toBe(1);
    expect(m.warnings.join(" ")).toMatch(/1 account.*first order before.*sign-up/);
  });
});

describe("health measures: repeat and win-back edge cases", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-winback-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "accounts.csv"), "id,signed_up\nu,2025-12-01\nv,2025-12-01\nw,2025-12-01\nx,2025-12-01\n");
  // April starts 2026-04-01; 60 days before is 2026-01-31.
  writeFileSync(join(dir, "orders.csv"), [
    "acct,when,amount",
    "u,2026-01-31,10", // exactly 60 days before April: still recent, so not dormant
    "u,2026-04-10,10",
    "v,2026-01-30,10", // 61 days before: dormant, then orders in April: won back
    "v,2026-04-05,10",
    "w,2026-01-15,10", // dormant, doesn't come back
    "x,2026-04-20,10", // never ordered before April: new, not won back
  ].join("\n") + "\n");
  const defsPath = join(dir, "measures.json");
  writeFileSync(defsPath, JSON.stringify({
    as_of: "2026-05-01",
    accounts: { file: "accounts.csv", id: "id", signup_date: "signed_up" },
    orders: { file: "orders.csv", account_id: "acct", date: "when", value: "amount" },
    dormant_after_days: 60,
  }));
  const m = measure(loadDefinitions(defsPath));
  const at = (month: string) => m.months.find((x) => x.month === month)!;

  it("April: 2 dormant, 1 won back; the 60-day boundary counts as recent", () => {
    expect(at("2026-04")).toMatchObject({ dormant: 2, wonBack: 1, winBackRate: 0.5, winBackRatePct: "50.0%" });
  });

  it("repeat: none of January's 3 ordered in February; March had nobody; April's next month isn't over", () => {
    expect(at("2026-01")).toMatchObject({ active: 3, repeated: 0, repeatRatePct: "0.0%" });
    expect(at("2026-03")).toMatchObject({ active: 0, repeated: 0, repeatRate: null, repeatRatePct: null });
    expect(at("2026-04")).toMatchObject({ repeated: null, repeatRatePct: null });
  });
});
