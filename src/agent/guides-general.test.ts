// Guides: the safety model (dry run, receipt, undo, landed check) on the
// phone fix, and lapsed memberships on test-data/club_memberships.csv.
// Membership numbers were worked out by hand and with Python's csv, datetime
// and decimal modules, not with Sift's code. Phone numbers come from
// test-data/ANSWERS.md. None are adjusted to make a test pass.
import { afterAll, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { countFile, type CountRequest } from "./count";
import { duckCount } from "./duck";
import { loadRules } from "./rules";
import { at } from "./answerkey.testutil";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

// --- Lapsed memberships ----------------------------------------------------

const MEMBERS = at("club_memberships.csv");
const memberRules = loadRules(at("rules.memberships.json"));
const LAPSED = { all: [
  { field: "end_date", op: "within_days" as const, value: 30 },
  { field: "renewed_on", op: "blank" as const },
] };

async function bothCount(request: CountRequest) {
  const mem = countFile(MEMBERS, memberRules, request).where!;
  const duck = (await duckCount({ type: "file", path: MEMBERS }, memberRules, request)).where!;
  expect(duck).toEqual(mem);
  return mem;
}

describe("lapsed memberships, as of 2026-11-01", () => {
  it("13 of 24 memberships ended in the last 30 days", async () => {
    const w = await bothCount({ where: { field: "end_date", op: "within_days", value: 30 } });
    expect(w).toMatchObject({ count: 13, of: 24, asOf: "2026-11-01" });
  });

  it("8 ended in the last 30 days with no renewal, fees 860.00 over 7, one fee blank", async () => {
    const w = await bothCount({ where: LAPSED, sum: "annual_fee" });
    expect(w).toMatchObject({ count: 8, of: 24, sharePct: "33.3%", sum: { total: 860, average: 122.86, values: 7, skipped: 1 } });
    expect(w.warnings.some((x) => x.startsWith("end_date: 1 value(s) are not readable dates"))).toBe(true);
  });

  it("3 more ended over 30 days ago and never renewed", async () => {
    const w = await bothCount({ where: { all: [
      { field: "end_date", op: "older_than_days", value: 30 },
      { field: "renewed_on", op: "blank" },
    ] } });
    expect(w.count).toBe(3);
  });

  it("looking ahead: 4 end in the next 30 days, 3 not yet renewed, fees 450.00; 2026-12-01 counts, 2026-12-02 doesn't", async () => {
    const all = await bothCount({ where: { field: "end_date", op: "due_within_days", value: 30 } });
    expect(all.count).toBe(4);
    const w = await bothCount({ where: { all: [
      { field: "end_date", op: "due_within_days", value: 30 },
      { field: "renewed_on", op: "blank" },
    ] }, sum: "annual_fee" });
    expect(w).toMatchObject({ count: 3, sum: { total: 450, values: 3, skipped: 0 } });
  });
});
