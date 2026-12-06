// The numbers on the agent guides for control and difference, summary figures, the
// landed check, the nightly command-line check, sampling, and members with no
// recent visit. Each answer was worked out by hand or in plain Python (csv,
// decimal, fractions) before Sift ran, and is never adjusted here. See
// scratchpad answers-tools.md, merged into test-data/ANSWERS.md.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { at, RULES_PATH } from "./answerkey.testutil";
import { measureCompare, pickControl } from "./control";
import { loadDefinitions, measure } from "./measures";
import { loadRules } from "./rules";
import { applyFix, dryRunFix } from "./fix";
import { checkLanded } from "./landed";
import { runCli } from "./cli";
import { sampleAndTrace } from "./sample";
import { matchFiles, type MatchCheck, type MatchRequest } from "./match";
import { duckMatch } from "./duck";
import { fileURLToPath } from "node:url";
import { prepareImport } from "./prepare";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sift-guides-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("guide: did my email campaign work (control and difference)", () => {
  it("595 of 4,000 held out with seed difference-2026-07 and share 0.15", () => {
    const r = pickControl({ file: at("difference/lift_customers.csv"), key: "customer_id", share: 0.15, seed: "difference-2026-07", outputDir: dir });
    expect(r).toMatchObject({ eligible: 4000, heldOut: 595, messaged: 3405 });
  });

  it("the quarter from 2026-07-01: 8.7 points higher, range 4.6 to 12.6; alike before; 7 leaks", () => {
    const r = measureCompare({
      control: { file: at("difference/lift_control.csv") },
      customers: { file: at("difference/lift_customers.csv"), key: "customer_id", signupDate: "signup_date" },
      orders: { file: at("difference/lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
      sends: { file: at("difference/lift_sends.csv"), key: "customer_id", date: "sent_date" },
      start: "2026-07-01", end: "2026-10-01", outcome: "ordered",
    });
    expect(r.groups).toEqual({ messaged: 3405, control: 595 });
    expect(r.words).toBe("Messaged customers ordered at 37.7%, the control at 28.9%: 8.7 points higher (range 4.6 to 12.6), clear of zero.");
    expect(r.beforeAlike).toBe(true);
    // The 92 days before: 29.1% against 29.2%, range -4.2 to 3.7 points.
    expect(r.before).toMatchObject({ messaged: 0.2913, control: 0.2924, low: -0.0418, high: 0.0373 });
    expect(r.leaks!.controlMessaged).toBe(7);
    // extra = difference times the messaged group: 0.0874, 0.0464 and 0.1261 times 3,405.
    expect(r.extra).toEqual({ value: 298, low: 158, high: 429 });
  });

  it("revenue per customer: 75.26 against 53.06, 22.20 higher, range 13.31 to 31.09", () => {
    const r = measureCompare({
      control: { file: at("difference/lift_control.csv") },
      customers: { file: at("difference/lift_customers.csv"), key: "customer_id", signupDate: "signup_date" },
      orders: { file: at("difference/lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
      start: "2026-07-01", end: "2026-10-01", outcome: "revenue",
    });
    expect(r.words).toBe("Revenue per customer was 75.26 messaged and 53.06 held out: 22.20 higher (range 13.31 to 31.09), clear of zero.");
  });
});

describe("guide: monthly business health from an orders export", () => {
  const m = measure(loadDefinitions(root("measures.sample.json")));
  it("34 complete months; September 2026 as in the answer key", () => {
    expect(m.months.length).toBe(34);
    const sep = m.months.find((x) => x.month === "2026-09")!;
    expect({
      new: sep.newCustomers, active: sep.active, share: sep.activeSharePct, revenue: sep.revenue.toFixed(2),
      orders: sep.orders, activation: sep.activationRatePct, repeat: sep.repeatRatePct, winBack: sep.winBackRatePct,
    }).toEqual({ new: 27, active: 374, share: "33.0%", revenue: "594996.52", orders: 2775, activation: "74.1%", repeat: "44.4%", winBack: "8.4%" });
  });
  it("October 2026: activation and repeat not yet given", () => {
    const oct = m.months.find((x) => x.month === "2026-10")!;
    expect(oct.activationRatePct).toBeNull();
    expect(oct.repeatRatePct).toBeNull();
    expect(oct.winBackRatePct).toBe("6.5%");
  });
});

describe("guide: did my CRM import land (landed_crm_contacts.csv)", () => {
  const rules = loadRules(RULES_PATH);
  const file = join(dir, "landed_crm_contacts.csv");
  copyFileSync(at("landed_crm_contacts.csv"), file);

  it("phone dry run: 5 would change, 1 flagged, 19 already fine, 20% so within the limit", () => {
    const d = dryRunFix(file, "phone", rules);
    expect(d).toMatchObject({ rowsIn: 25, wouldChange: 5, flagged: 1, alreadyFine: 19 });
  });

  it("against the re-export: 2 landed, 1 still old, 1 changed since, 1 gone", () => {
    const d = dryRunFix(file, "phone", rules);
    const a = applyFix(file, "phone", rules, { dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("apply should have run");
    const r = checkLanded(a.receiptPath, at("landed_crm_reexport.csv"));
    expect(r).toMatchObject({ checked: 5, landed: 2, stillOld: 1, changedSince: 1, notFound: 1, allLanded: false });
    expect(r.notLanded.map((x) => [x.recordId, x.reason])).toEqual([
      ["CRM-007", "still shows the old value"],
      ["CRM-011", "record not in the export"],
      ["CRM-016", "shows a different value from both the old and the new"],
    ]);
    // Against the fixed file itself, every change is there.
    expect(checkLanded(a.receiptPath, a.outputPath)).toMatchObject({ landed: 5, allLanded: true });
  });
});

describe("guide: check a CSV every night from the command line", () => {
  const signups = join(dir, "signups.csv");
  const history = join(dir, "runs.jsonl");
  const run = async (args: string[]) => {
    let out = "";
    let err = "";
    const code = await runCli(args, { write: (s: string) => (out += s) }, { write: (s: string) => (err += s) });
    return { code, out, err };
  };

  it("night 1 fails (exit 1): duplicates 5%, missing email 5%, emails not standard 10%; first name 5% is exactly on its limit and passes", async () => {
    copyFileSync(at("nightly_signups_night1.csv"), signups);
    const r = await run(["check", signups, "--rules", root("rules.contacts.json"), "--history", history, "--json"]);
    expect(r.code).toBe(1);
    const j = JSON.parse(r.out);
    expect(j.rows).toBe(20);
    expect(j.limits.map((l: any) => [l.name, l.count, l.sharePct, l.pass])).toEqual([
      ["duplicates", 1, "5.0%", false],
      ["missing.email", 1, "5.0%", false],
      ["missing.first_name", 1, "5.0%", true],
      ["not_standard.email", 2, "10.0%", false],
    ]);
  });

  it("night 2 at the same path passes (exit 0), and says what moved", async () => {
    copyFileSync(at("nightly_signups_night2.csv"), signups);
    const r = await run(["check", signups, "--rules", root("rules.contacts.json"), "--history", history, "--json"]);
    expect(r.code).toBe(0);
    const j = JSON.parse(r.out);
    expect(j.limits.map((l: any) => [l.name, l.count])).toEqual([
      ["duplicates", 0], ["missing.email", 0], ["missing.first_name", 0], ["not_standard.email", 1],
    ]);
    expect(j.sincePrevious.changes).toEqual([
      { name: "duplicates", before: 1, after: 0 },
      { name: "missing.email", before: 1, after: 0 },
      { name: "missing.first_name", before: 1, after: 0 },
      { name: "not_standard.email", before: 2, after: 1 },
    ]);
    expect(readFileSync(history, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("a file that isn't there: exit 2", async () => {
    const r = await run(["check", join(dir, "missing.csv"), "--rules", root("rules.contacts.json")]);
    expect(r.code).toBe(2);
  });
});

describe("guide: pick a fair random sample of customers", () => {
  it("82 eligible on trial, 20 sampled; 135 eligible won, 10 sampled; who is missing where", async () => {
    const r = await sampleAndTrace({
      seed: "audit-2026-11",
      asOf: "2026-11-01",
      groups: [
        { name: "trial", file: at("crm_companies.csv"), key: "customer_id", size: 20,
          where: { all: [{ field: "left.status", op: "eq", value: "Trial" }, { field: "left.created_date", op: "within_days", value: 365 }] } },
        { name: "won", file: at("product_accounts.csv"), key: "account_id", size: 10,
          where: { field: "left.first_order_date", op: "within_days", value: 90 } },
      ],
      trace: [
        { label: "CRM", file: at("crm_companies.csv"), key: "customer_id", fields: ["status", "owner"] },
        { label: "product", file: at("product_accounts.csv"), key: "account_id", fields: ["first_order_date", "order_count"] },
        { label: "comms", file: at("comms_contacts.csv"), key: "customer_id", fields: ["subscribed", "journey"] },
        { label: "orders", file: at("orders.csv"), key: "account_id" },
      ],
    });
    expect(r.groups.map((g) => [g.name, g.eligible, g.sampled])).toEqual([["trial", 82, 20], ["won", 135, 10]]);
    expect(r.groups[0].ids[0]).toBe("CUS-00479");
    expect(r.summary.trial).toEqual({ CRM: { found: 20, missing: 0 }, product: { found: 19, missing: 1 }, comms: { found: 18, missing: 2 }, orders: { found: 16, missing: 4 } });
    expect(r.summary.won.comms).toEqual({ found: 9, missing: 1 });
    const first = r.records.find((x) => x.group === "trial" && x.id === "CUS-00479")!;
    expect(first.traces.CRM.values.status).toEqual(["Trial"]);
    expect(first.traces.orders.rows).toBe(21);
  });
});

describe("guide: gym members with no visit in 30 days (gym_members.csv, gym_visits.csv)", () => {
  const ACTIVE = { field: "left.status", op: "eq", value: "Active" } as const;
  const RECENT = { field: "right.visit_date", op: "within_days", value: 30 } as const;
  const CHECKS: MatchCheck[] = [
    { name: "active", rows: "left", where: ACTIVE },
    { name: "active, no visit in 30 days", rows: "left", sum: "left.monthly_fee", where: { all: [ACTIVE, { not: RECENT }] } },
    { name: "active, never visited", rows: "left", where: { all: [ACTIVE, { matched: false }] } },
  ];
  const request: MatchRequest = {
    left: { file: at("gym_members.csv"), key: "member_id" },
    right: { file: at("gym_visits.csv"), key: "member_id" },
    asOf: "2026-11-01",
    checks: CHECKS,
  };

  it("both engines: 13 members with visits, 3 with none, 1 visitor not on the list", async () => {
    const mem = matchFiles(request);
    const duck = await duckMatch({
      left: { source: { type: "file", path: at("gym_members.csv") }, key: "member_id" },
      right: { source: { type: "file", path: at("gym_visits.csv") }, key: "member_id" },
      asOf: "2026-11-01", checks: CHECKS,
    });
    expect(mem).toMatchObject({ matched: 13, leftOnly: 3, rightOnly: 1, matchRate: 0.8125 });
    for (const k of ["matched", "leftOnly", "rightOnly"] as const) expect(duck[k]).toBe(mem[k]);
    expect(duck.checks.map((c) => [c.count, c.sum?.total])).toEqual(mem.checks.map((c) => [c.count, c.sum?.total]));
  });

  it("13 Active; 7 with no visit in 30 days, 254.98 a month, 2 of them never visited", () => {
    const m = matchFiles(request);
    expect(m.checks[0].count).toBe(13);
    expect(m.checks[1]).toMatchObject({ count: 7, customers: 7, otherSideRepeats: 5, sum: { total: 254.98, average: 36.43, values: 7, skipped: 0 } });
    expect(m.checks[2].count).toBe(2);
    expect(m.checks[1].warnings.join(" ")).toMatch(/1 value\(s\) are not readable dates/);
  });

  it("the list: 7 written to a file, 9 left out (7 visited in 30 days, 3 not Active, one member both)", async () => {
    const r = await prepareImport({
      list: { file: at("gym_members.csv"), key: "member_id" },
      against: [
        { label: "visited in the last 30 days", file: at("gym_visits.csv"), key: "member_id", where: RECENT },
        { label: "not Active", file: at("gym_members.csv"), key: "member_id", where: { field: "left.status", op: "neq", value: "Active" } },
      ],
      asOf: "2026-11-01",
      write: true,
      outputDir: dir,
    });
    expect(r).toMatchObject({ rows: 16, ready: 7, held: 9 });
    expect(r.reasons).toMatchObject({ "visited in the last 30 days": 7, "not Active": 3 });
    const ids = readFileSync(r.readyPath!, "utf8").trim().split("\n").slice(1).map((l) => l.split(",")[0]);
    expect(ids).toEqual(["M-002", "M-003", "M-005", "M-009", "M-011", "M-013", "M-015"]);
  });
});
