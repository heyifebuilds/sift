// More fixes: postcode, company name casing, and marking duplicates. Numbers
// come from test-data/more-fixes-key.json, written by
// test-data/answer_key_more_fixes.py in plain Python, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { applyFix, dryRunFix, undoFix } from "./fix";
import { applyDuplicates, dryRunDuplicates } from "./dup";
import { loadRules } from "./rules";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const CRM = root("test-data/crm_companies.csv");
const rules = loadRules(root("rules.companies.json"));
const key = JSON.parse(readFileSync(root("test-data/more-fixes-key.json"), "utf8"));
const rows = (path: string) => Papa.parse<string[]>(readFileSync(path, "utf8").trim()).data;

function copyCrm() {
  const dir = mkdtempSync(join(tmpdir(), "sift-more-"));
  const file = join(dir, "crm_companies.csv");
  writeFileSync(file, readFileSync(CRM));
  return { dir, file };
}

describe("postcode fix", () => {
  const { dir, file } = copyCrm();
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const original = readFileSync(file);

  it("dry run: 140 to fix, none flagged, within the 20% guardrail, no postcodes quoted", () => {
    const d = dryRunFix(file, "postcode", rules);
    expect(d).toMatchObject({ wouldChange: key.postcode.fixable, flagged: key.postcode.flag, alreadyFine: key.postcode.standard });
    expect(d.shareChangedPct).toBe("11.7%");
    expect(d.guardrail.wouldStop).toBe(false);
    expect(JSON.stringify(d.changePatterns)).not.toMatch(/[A-Z]{1,2}\d/);
  });

  it("apply: every postcode standard afterwards, undo byte for byte", () => {
    const d = dryRunFix(file, "postcode", rules);
    const a = applyFix(file, "postcode", rules, { dryRunId: d.dryRunId });
    expect(a).toMatchObject({ status: "applied", rowsChanged: 140, rowsOut: 1200 });
    if (a.status !== "applied") return;
    expect(dryRunFix(a.outputPath, "postcode", rules)).toMatchObject({ wouldChange: 0, alreadyFine: 1200 });
    const u = undoFix(a.receiptPath);
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });
});

describe("company name casing fix", () => {
  const { dir, file } = copyCrm();
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("dry run: the 80 names in capitals, described without quoting a name", () => {
    const d = dryRunFix(file, "company_name", rules);
    expect(d.wouldChange).toBe(key.company_name.would_change);
    expect(d.flagged).toBe(0);
    expect(d.changePatterns).toEqual([{ from: "all capitals", to: "title case", rows: 80 }]);
  });

  it("apply: every one of the 80 matches the key, nothing else changes", () => {
    const d = dryRunFix(file, "company_name", rules);
    const a = applyFix(file, "company_name", rules, { dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("should apply");
    const before = rows(file);
    const after = rows(a.outputPath);
    const col = before[0].indexOf("company_name");
    let changed = 0;
    for (let i = 1; i < before.length; i++) {
      const want = key.company_name.recased[before[i][col]];
      if (want !== undefined) {
        expect(after[i][col]).toBe(want);
        changed++;
      } else {
        expect(after[i][col]).toBe(before[i][col]);
      }
    }
    expect(changed).toBe(80);
    expect(undoFix(a.receiptPath).matchesOriginal).toBe(true);
  });

  it("keeps acronyms, codes, legal endings and the rules' keep list", () => {
    const d2 = mkdtempSync(join(tmpdir(), "sift-case-"));
    const f = join(d2, "names.csv");
    writeFileSync(f, [
      "record_id,company_name",
      "R1,HSBC UK PLC",
      "R2,SMITH-JONES & SONS LTD",
      "R3,O'NEILL OF THE NORTH",
      "R4,A1 FLORISTS",
      'R5,"  KIRKBY  GREENGROCER "',
      "R6,Already Fine Ltd",
      "R7,ACME UK LIMITED",
    ].join("\n") + "\n");
    const r = { row_id_field: "record_id", keep_capitals: ["UK"], formats: { company_name: "title case" } };
    const dr = dryRunFix(f, "company_name", r);
    const a = applyFix(f, "company_name", r, { dryRunId: dr.dryRunId, maxShareChanged: 1 });
    if (a.status !== "applied") throw new Error("should apply");
    expect(rows(a.outputPath).slice(1).map((x) => x[1])).toEqual([
      "HSBC UK PLC", "Smith-Jones & Sons Ltd", "O'Neill of the North", "A1 Florists",
      "  Kirkby  Greengrocer ", "Already Fine Ltd", "Acme UK Limited",
    ]);
    expect(a.rowsChanged).toBe(5); // R1 and R6 were already right
    rmSync(d2, { recursive: true, force: true });
  });

  it("refuses a hands-off field", () => {
    expect(() => dryRunFix(CRM, "company_name", { ...rules, hands_off: ["company_name"] })).toThrow(/hands-off/);
  });
});

describe("mark duplicates", () => {
  const { dir, file } = copyCrm();
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const original = readFileSync(file);

  it("dry run: 37 rows marked, each pointing at the first copy, nothing written", () => {
    const d = dryRunDuplicates(file, rules);
    expect(d).toMatchObject({ wouldMark: key.duplicates.marked, firstCopies: key.duplicates.first_copies, column: "sift_duplicate_of" });
    expect(d.shareChangedPct).toBe("3.1%");
    expect(d.matchOn).toEqual(["email"]);
    expect(d.filesWritten).toEqual([]);
    expect(JSON.stringify(d)).not.toContain("@");
  });

  it("apply: a new last column, filled on the 37 duplicates only, every other cell untouched", () => {
    const d = dryRunDuplicates(file, rules);
    const a = applyDuplicates(file, rules, { dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("should apply");
    expect(a).toMatchObject({ rowsIn: 1200, rowsOut: 1200, rowsChanged: 37 });
    const before = rows(file);
    const after = rows(a.outputPath);
    expect(after[0]).toEqual([...before[0], "sift_duplicate_of"]);
    const id = before[0].indexOf("record_id");
    for (let i = 1; i < before.length; i++) {
      expect(after[i].slice(0, -1)).toEqual(before[i]);
      expect(after[i][after[i].length - 1]).toBe(key.duplicates.pairs[before[i][id]] ?? "");
    }
    const changes = rows(a.changesPath);
    expect(changes.length - 1).toBe(37);
    expect(changes[1]).toEqual([key.duplicates.first[0][0], "sift_duplicate_of", "", key.duplicates.first[0][1], String(before.findIndex((r) => r[id] === key.duplicates.first[0][0]))]);
    const u = undoFix(a.receiptPath);
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });

  it("refuses when the column is already there, or there's no record ID to point at", () => {
    const d = dryRunDuplicates(file, rules);
    const a = applyDuplicates(file, rules, { dryRunId: d.dryRunId });
    if (a.status !== "applied") throw new Error("setup");
    expect(() => dryRunDuplicates(a.outputPath, rules)).toThrow(/already has a sift_duplicate_of column/);
    expect(() => dryRunDuplicates(file, { ...rules, row_id_field: undefined })).toThrow(/row_id_field/);
  });
});
