// Guides: the safety model (dry run, receipt, undo, landed check) on the
// phone fix, and lapsed memberships on test-data/club_memberships.csv.
// Membership numbers were worked out by hand and with Python's csv, datetime
// and decimal modules, not with Sift's code. Phone numbers come from
// test-data/ANSWERS.md. None are adjusted to make a test pass.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Papa from "papaparse";
import { countFile, type CountRequest } from "./count";
import { duckCount } from "./duck";
import { applyFix, dryRunFix, undoFix, type Receipt } from "./fix";
import { checkLanded } from "./landed";
import { loadRules } from "./rules";
import { at, RULES_PATH } from "./answerkey.testutil";

const dirs: string[] = [];
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "sift-guides-general-")); dirs.push(d); return d; };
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

  it("set_if marks the 8 in follow_up; the changes file lists their IDs; undo is exact", () => {
    const out = tempDir();
    const spec = { column: "follow_up", params: { value: "Lapsed", where: LAPSED } };
    const d = dryRunFix(MEMBERS, "set_if", memberRules, spec);
    expect(d).toMatchObject({ rowsIn: 24, wouldChange: 8, flagged: 0, shareChangedPct: "33.3%", details: { conditionMet: 8, unreadableDates: 1 } });
    expect(d.guardrail).toMatchObject({ limit: 0.5, wouldStop: false });
    const a = applyFix(MEMBERS, "set_if", memberRules, { ...spec, dryRunId: d.dryRunId, outputDir: out });
    if (a.status !== "applied") throw new Error("apply should have run");
    expect(a).toMatchObject({ rowsIn: 24, rowsOut: 24, rowsChanged: 8 });
    const rows = Papa.parse<string[]>(readFileSync(a.changesPath, "utf8").trim()).data;
    expect(rows.slice(1).map((r) => r[0])).toEqual(["M-1001", "M-1003", "M-1005", "M-1007", "M-1011", "M-1012", "M-1015", "M-1019"]);
    expect(undoFix(a.receiptPath).matchesOriginal).toBe(true);
  });
});

// --- The safety model, on the phone fix -----------------------------------

describe("dry run, receipt, undo and landed check on the phone fix", () => {
  const rules = loadRules(RULES_PATH);
  const dir = tempDir();
  const crm = join(dir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), crm);

  it("the dry run: 260 would change, 15 flagged, 21.7%, the 20% limit would stop it", () => {
    const d = dryRunFix(crm, "phone", rules);
    expect(d).toMatchObject({ rowsIn: 1200, wouldChange: 260, flagged: 15, alreadyFine: 925, shareChangedPct: "21.7%", filesWritten: [] });
    expect(d.guardrail.wouldStop).toBe(true);
  });

  it("apply stops without the dry run ID, and stops at the limit with it", () => {
    expect(applyFix(crm, "phone", rules).status).toBe("stopped");
    const d = dryRunFix(crm, "phone", rules);
    expect(applyFix(crm, "phone", rules, { dryRunId: d.dryRunId }).status).toBe("stopped");
  });

  it("a hands-off column is refused", () => {
    expect(() => dryRunFix(crm, "trim", rules, { column: "customer_id" })).toThrow(/hands-off/);
  });

  it("raised for this job: applied, 1,200 rows in and out, receipt, changes file, landed, exact undo", () => {
    const d = dryRunFix(crm, "phone", rules);
    const a = applyFix(crm, "phone", rules, { dryRunId: d.dryRunId, maxShareChanged: 0.25, outputDir: join(dir) });
    if (a.status !== "applied") throw new Error("apply should have run");
    expect(a).toMatchObject({ rowsIn: 1200, rowsOut: 1200, rowsChanged: 260, rowsFlagged: 15, limitUsed: 0.25, limitRaisedForThisJob: true });
    const receipt: Receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));
    expect(receipt.changes).toHaveLength(260);
    expect(receipt.guardrails).toContain("report_only_on_first_run: dry run ID matched");
    const changes = Papa.parse<string[]>(readFileSync(a.changesPath, "utf8").trim()).data;
    expect(changes[0]).toEqual(["record_id", "field", "old", "new", "row"]);
    expect(changes.length - 1).toBe(260);
    expect(checkLanded(a.receiptPath, a.outputPath)).toMatchObject({ checked: 260, landed: 260, allLanded: true });
    expect(checkLanded(a.receiptPath, crm)).toMatchObject({ landed: 0, stillOld: 260, allLanded: false });
    expect(undoFix(a.receiptPath)).toMatchObject({ rowsRestored: 260, matchesOriginal: true });
  });

  it("a masked receipt keeps no values: the landed check works, undo refuses", () => {
    const out = tempDir();
    const d = dryRunFix(crm, "phone", rules);
    const a = applyFix(crm, "phone", rules, { dryRunId: d.dryRunId, maxShareChanged: 0.25, outputDir: out, maskReceipt: true });
    if (a.status !== "applied") throw new Error("apply should have run");
    const receipt: Receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));
    expect(receipt.changes.every((c) => c.old === "" && c.new === "" && c.oldHash && c.newHash)).toBe(true);
    expect(checkLanded(a.receiptPath, a.outputPath)).toMatchObject({ landed: 260, allLanded: true });
    expect(() => undoFix(a.receiptPath)).toThrow(/masked/);
  });
});
