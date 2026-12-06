// Fix mode, slice 2: the status dry run. Numbers come from
// test-data/status-key.json, written by test-data/answer_key_status.py in
// plain Python, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules } from "./rules";
import { undoFix } from "./fix";
import { applyStatus, dryRunStatus } from "./status";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const CRM = root("test-data/crm_companies.csv");
const STATUS = root("status.sample.json");
const rules = loadRules(root("rules.companies.json"));
const key = JSON.parse(readFileSync(root("test-data/status-key.json"), "utf8"));

describe("status dry run on the fake CRM", () => {
  const before = readFileSync(CRM);
  const d = dryRunStatus(CRM, STATUS, rules);

  it("gives 1,047 rows a status, the same split as the key", () => {
    expect(d.rowsIn).toBe(1200);
    expect(d.statuses).toEqual(key.statuses);
  });

  it("597 would change, 450 are already right, 153 flagged, by reason", () => {
    expect(d.wouldChange).toBe(key.changes);
    expect(d.alreadyRight).toBe(key.unchanged);
    expect(d.flagged).toBe(153);
    expect(d.flagReasons).toEqual(key.flags);
  });

  it("every move from one status to another matches the key", () => {
    const moves = Object.fromEntries(d.moves.map((m) => [`${m.from} to ${m.to}`, m.rows]));
    expect(moves).toEqual(key.moves);
  });

  it("49.8% would change, so the 20% guardrail would stop it", () => {
    expect(d.shareChangedPct).toBe(key.share_changed);
    expect(d.guardrail.wouldStop).toBe(true);
    expect(d.guardrail.message).toMatch(/49\.8%.*20\.0%.*maxShareChanged/);
  });

  it("changes nothing and writes nothing", () => {
    expect(readFileSync(CRM).equals(before)).toBe(true);
    expect(d.filesWritten).toEqual([]);
    expect(d.dryRunId).toMatch(/^dry_[0-9a-f]{16}$/);
  });

  it("names flagged rows by row and record ID, never other values, capped at 50", () => {
    expect(d.flaggedRows.length).toBe(50);
    expect(d.flaggedRowsTruncated).toBe(true);
    expect(Object.keys(d.flaggedRows[0]).sort()).toEqual(["reason", "recordId", "row"]);
    expect(JSON.stringify(d)).not.toContain("@");
  });
});

describe("status dry run: rules and edge cases", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-status-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "crm.csv"), [
    "record_id,customer_id,status",
    "R1,C1,Paying", //    C1 ordered 10 days ago: Paying, already right
    "R2,C2,Paying", //    C2 ordered 100 days ago: Paused
    "R3,C2,Cancelled", // same customer twice: both rows get Paused
    "R4,,Trial", //       no customer ID: flagged
    "R5,C9,Trial", //     not in the source: flagged
    "R6,C3,Paying", //    C3 has an unreadable date: no rule fits, flagged
  ].join("\n") + "\n");
  writeFileSync(join(dir, "orders.csv"), [
    "id,last_order",
    "C1,2026-10-22",
    "C2,2026-07-24",
    "C3,someday",
  ].join("\n") + "\n");
  const write = (name: string, body: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(body));
    return p;
  };
  const statuses = [
    { status: "Paused", where: { field: "right.last_order", op: "older_than_days", value: 60 } },
    { status: "Paying", where: { field: "right.last_order", op: "within_days", value: 60 } },
  ];
  const good = write("status.json", {
    as_of: "2026-11-01", field: "status", key: "customer_id",
    source: { file: "orders.csv", key: "id" }, statuses,
  });
  const r = { row_id_field: "record_id", allowed_stages: ["Trial", "Paying", "Paused", "Cancelled"] };

  it("first rule wins; repeated customers get the same status; flags say why", () => {
    const d = dryRunStatus(join(dir, "crm.csv"), good, r);
    expect(d.statuses).toEqual({ Paying: 1, Paused: 2 });
    expect(d.wouldChange).toBe(2);
    expect(d.alreadyRight).toBe(1);
    expect(d.flagReasons).toEqual({ "no customer ID": 1, "no record in the source file": 1, "no rule fits": 1 });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["R4", "R5", "R6"]);
    expect(d.moves).toEqual([{ from: "Cancelled", to: "Paused", rows: 1, kind: "move" }, { from: "Paying", to: "Paused", rows: 1, kind: "move" }]);
    expect(d.warnings.join(" ")).toMatch(/1 value\(s\).*right\.last_order.*not readable dates/);
  });

  it("the dry run ID changes when the status rules change", () => {
    const a = dryRunStatus(join(dir, "crm.csv"), good, r).dryRunId;
    const other = write("status2.json", {
      as_of: "2026-11-01", field: "status", key: "customer_id",
      source: { file: "orders.csv", key: "id" }, statuses: [...statuses].reverse(),
    });
    expect(dryRunStatus(join(dir, "crm.csv"), other, r).dryRunId).not.toBe(a);
  });

  it("plain errors for rules that can't be trusted", () => {
    const run = (body: unknown, rr: object = r) => () => dryRunStatus(join(dir, "crm.csv"), write("bad.json", body), rr);
    const base = { as_of: "2026-11-01", field: "status", key: "customer_id", source: { file: "orders.csv", key: "id" } };
    expect(run({ ...base, statuses: [{ status: "Gone", where: { matched: true } }] })).toThrow(/Gone.*allowed/);
    expect(run({ ...base, statuses })( )).toBeTruthy();
    expect(run({ ...base, statuses }, { ...r, hands_off: ["status"] })).toThrow(/hands-off/);
    expect(run({ ...base, field: "state", statuses })).toThrow(/no column called state/);
    expect(run({ ...base, statuses: [] })).toThrow(/at least one/);
    expect(run({ ...base, as_of: undefined, statuses })).toThrow(/as_of/);
    expect(run({ ...base, statuses: [{ status: "Paying", where: { field: "right.nope", op: "blank" } }] })).toThrow(/nope/);
  });

  it("wrote nothing in the folder", () => {
    expect(readdirSync(dir).filter((f) => f.includes("sift-"))).toEqual([]);
  });
});

describe("status apply, receipt and undo", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-status-apply-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const crm = join(dir, "crm_companies.csv");
  writeFileSync(crm, readFileSync(CRM));
  // The rules point at the product file by a path relative to themselves.
  const sr = JSON.parse(readFileSync(STATUS, "utf8"));
  sr.source.file = root(sr.source.file);
  const statusPath = join(dir, "status.json");
  writeFileSync(statusPath, JSON.stringify(sr));
  const original = readFileSync(crm);

  it("won't apply without a dry run of this file and these rules", () => {
    const r = applyStatus(crm, statusPath, rules);
    expect(r).toMatchObject({ status: "stopped", filesWritten: [] });
    expect((r as any).reason).toMatch(/dry run first/);
  });

  it("stops at the 20% guardrail: 49.8% would change", () => {
    const d = dryRunStatus(crm, statusPath, rules);
    const r = applyStatus(crm, statusPath, rules, { dryRunId: d.dryRunId });
    expect(r.status).toBe("stopped");
    expect((r as any).reason).toMatch(/49\.8%.*20\.0%/);
  });

  it("refuses a dry run made with different rules", () => {
    const other = join(dir, "status-other.json");
    writeFileSync(other, JSON.stringify({ ...sr, statuses: [...sr.statuses].reverse() }));
    const d = dryRunStatus(crm, other, rules);
    const r = applyStatus(crm, statusPath, rules, { dryRunId: d.dryRunId, maxShareChanged: 0.6 });
    expect(r.status).toBe("stopped");
    expect((r as any).reason).toMatch(/does not match/);
  });

  let receiptPath = "";
  it("with the limit raised for this job: 597 changed, into a new file, input untouched", () => {
    const d = dryRunStatus(crm, statusPath, rules);
    const r = applyStatus(crm, statusPath, rules, { dryRunId: d.dryRunId, maxShareChanged: 0.5 });
    expect(r).toMatchObject({ status: "applied", rowsIn: 1200, rowsOut: 1200, rowsChanged: 597, rowsFlagged: 153, limitRaisedForThisJob: true });
    if (r.status !== "applied") return;
    receiptPath = r.receiptPath;
    expect(readFileSync(crm).equals(original)).toBe(true);
    // Run the dry run on the output: nothing left to change.
    const again = dryRunStatus(r.outputPath, statusPath, rules);
    expect(again).toMatchObject({ wouldChange: 0, alreadyRight: 1047, flagged: 153 });
  });

  it("the receipt names the rules it used and every old and new value", () => {
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    expect(receipt.fix).toBe("status");
    expect(receipt.column).toBe("status");
    expect(receipt.statusRules).toMatchObject({ path: statusPath, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(receipt.changes.length).toBe(597);
    expect(receipt.changes[0]).toMatchObject({ column: "status", old: expect.any(String), new: expect.any(String) });
  });

  it("undo gives the original back byte for byte", () => {
    const u = undoFix(receiptPath);
    expect(u.matchesOriginal).toBe(true);
    expect(u.rowsRestored).toBe(597);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });
});
