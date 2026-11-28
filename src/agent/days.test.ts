// Slice 8: days between two dates. Numbers come from test-data/ANSWERS.md
// ("Days between two dates") and are not adjusted.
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
const GAP: [string, string] = ["right.signup_date", "right.first_order_date"];

describe("days between: sign-up to first order", () => {
  const m = matchFiles({
    left: { file: CRM, key: "customer_id" },
    right: { file: PRODUCT, key: "account_id" },
    checks: [
      { name: "old enough", rows: "right", where: { field: "right.signup_date", op: "older_than_days", value: 30 } },
      {
        name: "activated in 30 days", rows: "right",
        where: { all: [
          { field: "right.signup_date", op: "older_than_days", value: 30 },
          { days_between: GAP, op: "gte", value: 0 },
          { days_between: GAP, op: "lte", value: 30 },
        ] },
      },
      { name: "gap at most 30", rows: "right", where: { days_between: GAP, op: "lte", value: 30 } },
      { name: "all gaps", rows: "right", days: GAP, where: { field: "right.account_id", op: "not_blank" } },
      {
        name: "recent cohort", rows: "right", days: GAP,
        where: { all: [
          { field: "right.signup_date", op: "within_days", value: 90 },
          { field: "right.first_order_date", op: "not_blank" },
        ] },
      },
    ],
  }, rules);
  const check = (name: string) => m.checks.find((c) => c.name === name)!;

  it("1,136 signed up more than 30 days ago, 172 of them ordered within 30 days", () => {
    expect(check("old enough").count).toBe(1136);
    expect(check("activated in 30 days").count).toBe(172);
  });

  it("184 rows with a first order no more than 30 days after sign-up", () => {
    expect(check("gap at most 30").count).toBe(184);
  });

  it("860 gaps, 290 skipped, none negative; median 130.0, average 201.9, 0 to 919", () => {
    expect(check("all gaps").days).toEqual({
      from: "right.signup_date", to: "right.first_order_date",
      median: 130, average: 201.9, min: 0, max: 919, values: 860, skipped: 290, negative: 0,
    });
  });

  it("50 recent sign-ups ordered, median 5.0 days", () => {
    expect(check("recent cohort").count).toBe(50);
    expect(check("recent cohort").days?.median).toBe(5);
  });

  it("a check without days is unchanged", () => {
    expect(check("old enough").days).toBeUndefined();
  });

  it("never returns rows or IDs", () => {
    expect(JSON.stringify(m)).not.toContain("CUS-");
  });
});

describe("days between: messy dates", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-days-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const left = join(dir, "left.csv");
  const right = join(dir, "right.csv");
  writeFileSync(left, "id\na\nb\nc\nd\ne\nf\n");
  // a: 10 days. b: -5 (end before start). c: no end. d: unreadable start.
  // e: day-first 05/01/2026 to 2026-01-08 = 3. f: same day = 0.
  writeFileSync(right, [
    "id,start,end",
    "a,2026-01-01,2026-01-11",
    "b,2026-01-10,2026-01-05",
    "c,2026-01-01,",
    "d,not a date,2026-01-05",
    "e,05/01/2026,2026-01-08",
    "f,2026-02-01,2026-02-01",
  ].join("\n") + "\n");
  const run = (checks: unknown[]) => matchFiles({
    left: { file: left, key: "id" }, right: { file: right, key: "id" }, checks: checks as never,
  });

  it("measures, skips and flags: 4 gaps, 2 skipped, 1 negative, median 1.5", () => {
    const m = run([{ name: "x", rows: "right", days: ["right.start", "right.end"], where: { matched: true } }]);
    expect(m.checks[0].days).toEqual({
      from: "right.start", to: "right.end",
      median: 1.5, average: 2, min: -5, max: 10, values: 4, skipped: 2, negative: 1,
    });
    const w = m.checks[0].warnings.join(" ");
    expect(w).toMatch(/2 row\(s\).*skipped/);
    expect(w).toMatch(/1 row\(s\).*before/);
  });

  it("a condition on the gap is false when a date is blank or unreadable", () => {
    const m = run([
      { name: "at most 3", rows: "right", where: { days_between: ["right.start", "right.end"], op: "lte", value: 3 } },
      { name: "0 to 30", rows: "right", where: { all: [
        { days_between: ["right.start", "right.end"], op: "gte", value: 0 },
        { days_between: ["right.start", "right.end"], op: "lte", value: 30 },
      ] } },
    ]);
    expect(m.checks[0].count).toBe(3); // b, e, f
    expect(m.checks[1].count).toBe(3); // a, e, f
    expect(m.checks[0].warnings.join(" ")).toMatch(/right\.start: 1 value\(s\) were not readable dates/);
  });

  it("works on the other file's dates, through the join", () => {
    const m = run([{ name: "y", rows: "left", where: { days_between: ["right.start", "right.end"], op: "lte", value: 3 } }]);
    expect(m.checks[0].count).toBe(3);
  });

  it("no gaps to measure: everything empty, nothing invented", () => {
    const m = run([{ name: "none", rows: "right", days: ["right.start", "right.end"], where: { matched: false } }]);
    expect(m.checks[0].days).toEqual({
      from: "right.start", to: "right.end",
      median: null, average: null, min: null, max: null, values: 0, skipped: 0, negative: 0,
    });
  });

  it("plain errors for mistakes", () => {
    const cond = (where: unknown) => () => run([{ name: "z", rows: "right", where }]);
    expect(cond({ days_between: ["left.id", "right.end"], op: "lte", value: 3 })).toThrow(/same file/);
    expect(cond({ days_between: ["right.start"], op: "lte", value: 3 })).toThrow(/two fields/);
    expect(cond({ days_between: ["right.start", "right.finish"], op: "lte", value: 3 })).toThrow(/finish/);
    expect(cond({ days_between: ["right.start", "right.end"], op: "within_days", value: 3 })).toThrow(/eq, gt, gte, lt or lte/);
    expect(cond({ days_between: ["right.start", "right.end"], op: "lte" })).toThrow(/number/);
    expect(() => run([{ name: "z", rows: "left", days: ["right.start", "right.end"], where: { matched: true } }]))
      .toThrow(/side being counted/);
  });
});
