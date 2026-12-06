// Fix mode, slice 5: the changes-only file for a CRM import, and the check
// that the changes landed, against a fresh export from the tool.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { checkLanded } from "./landed";
import { loadRules } from "./rules";
import { applyStatus, dryRunStatus } from "./status";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const rules = loadRules(root("rules.companies.json"));

describe("changes-only file and landed check", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-landed-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const crm = join(dir, "crm_companies.csv");
  writeFileSync(crm, readFileSync(root("test-data/crm_companies.csv")));
  const sr = JSON.parse(readFileSync(root("status.sample.json"), "utf8"));
  sr.source.file = root(sr.source.file);
  const statusPath = join(dir, "status.json");
  writeFileSync(statusPath, JSON.stringify(sr));
  const d = dryRunStatus(crm, statusPath, rules);
  const a = applyStatus(crm, statusPath, rules, { dryRunId: d.dryRunId, maxShareChanged: 0.5 });
  if (a.status !== "applied") throw new Error("setup: apply should have run");
  const receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));

  it("the apply also writes a changes-only file: one row per change, record ID first", () => {
    expect(a.filesWritten).toContain(a.changesPath);
    const rows = Papa.parse<string[]>(readFileSync(a.changesPath, "utf8").trim()).data;
    expect(rows[0]).toEqual(["record_id", "field", "old", "new", "row"]);
    expect(rows.length - 1).toBe(597);
    const first = receipt.changes[0];
    expect(rows[1]).toEqual([first.recordId, "status", first.old, first.new, String(first.row)]);
    expect(receipt.recordIdColumn).toBe("record_id");
    expect(receipt.changesFile.path).toBe(a.changesPath);
  });

  it("against the fixed file: all 597 landed", () => {
    const r = checkLanded(a.receiptPath, a.outputPath);
    expect(r).toMatchObject({ checked: 597, landed: 597, stillOld: 0, changedSince: 0, notFound: 0, allLanded: true, filesWritten: [] });
  });

  it("against the original: none landed, all 597 still show the old value", () => {
    const r = checkLanded(a.receiptPath, crm);
    expect(r).toMatchObject({ landed: 0, stillOld: 597, allLanded: false });
  });

  it("a real re-export: rows reordered, columns moved, one change undone, one record gone", () => {
    const rows = Papa.parse<string[]>(readFileSync(a.outputPath, "utf8").trim()).data;
    const header = rows[0];
    const body = rows.slice(1).reverse();
    const idCol = header.indexOf("record_id");
    const statusCol = header.indexOf("status");
    const [undone, gone] = [receipt.changes[0], receipt.changes[1]];
    for (const r of body) if (r[idCol] === undone.recordId) r[statusCol] = undone.old;
    const kept = body.filter((r) => r[idCol] !== gone.recordId);
    // Move the status column to the front.
    const move = (r: string[]) => [r[statusCol], ...r.filter((_, i) => i !== statusCol)];
    const exportPath = join(dir, "crm_reexport.csv");
    writeFileSync(exportPath, Papa.unparse([move(header), ...kept.map(move)]) + "\n");

    const r = checkLanded(a.receiptPath, exportPath);
    expect(r).toMatchObject({ checked: 597, landed: 595, stillOld: 1, changedSince: 0, notFound: 1, allLanded: false });
    expect(r.notLanded).toEqual([
      { row: undone.row, recordId: undone.recordId, reason: "still shows the old value" },
      { row: gone.row, recordId: gone.recordId, reason: "record not in the export" },
    ]);
    expect(JSON.stringify(r)).not.toContain("@");
  });

  it("needs record IDs to find each record in a re-export", () => {
    const noIds = { ...rules, row_id_field: undefined };
    const crm2 = join(dir, "crm2.csv");
    writeFileSync(crm2, readFileSync(root("test-data/crm_companies.csv")));
    const d2 = dryRunStatus(crm2, statusPath, noIds);
    const a2 = applyStatus(crm2, statusPath, noIds, { dryRunId: d2.dryRunId, maxShareChanged: 0.5 });
    if (a2.status !== "applied") throw new Error("setup");
    expect(() => checkLanded(a2.receiptPath, a2.outputPath)).toThrow(/record ID/);
  });
});
