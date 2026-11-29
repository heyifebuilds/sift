// Slices 4 and 5: the phone fix. Numbers come from test-data/ANSWERS.md.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { loadRules } from "./rules";
import { applyFix, dryRunFix, undoFix, type Receipt } from "./fix";
import { scanCsv, spliceText } from "./csvspans";
import type { Rules } from "./types";

const SOURCE = fileURLToPath(new URL("../../test-data/crm_companies.csv", import.meta.url));
const rules = loadRules(fileURLToPath(new URL("../../rules.companies.json", import.meta.url)));
const ORIGINAL = readFileSync(SOURCE);

// Every test works on a copy in a temp folder, so the repo's test data is
// never touched and output files do not pile up next to it.
const dirs: string[] = [];
function freshCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "sift-fix-"));
  dirs.push(dir);
  const path = join(dir, "crm_companies.csv");
  copyFileSync(SOURCE, path);
  return path;
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("slice 4: phone fix dry run", () => {
  let file: string;
  beforeEach(() => { file = freshCopy(); });

  it("260 would change, 15 flagged, 925 already fine, nothing written", () => {
    const d = dryRunFix(file, "phone", rules);
    expect(d.rowsIn).toBe(1200);
    expect(d.wouldChange).toBe(260);
    expect(d.flagged).toBe(15);
    expect(d.alreadyFine).toBe(925);
    expect(d.filesWritten).toEqual([]);
    expect(readdirSync(join(file, ".."))).toEqual(["crm_companies.csv"]);
    expect(readFileSync(file).equals(ORIGINAL)).toBe(true);
  });

  it("says up front the 20% guardrail will stop it at 21.7%", () => {
    const d = dryRunFix(file, "phone", rules);
    expect(d.shareChangedPct).toBe("21.7%");
    expect(d.guardrail.limit).toBe(0.2);
    expect(d.guardrail.wouldStop).toBe(true);
    expect(d.guardrail.message).toMatch(/21\.7%.*20\.0%/);
  });

  it("explains each flag and lists flagged rows by row ID, never by value", () => {
    const d = dryRunFix(file, "phone", rules);
    expect(d.flaggedRows).toHaveLength(15);
    for (const f of d.flaggedRows) {
      expect(f.recordId).toMatch(/^CRM-\d+$/);
      expect(f.reason).toMatch(/too short to fix/);
    }
    // No real phone number from the file appears anywhere in the result.
    const text = JSON.stringify(d);
    const phones = Papa.parse<string[]>(ORIGINAL.toString("utf8")).data.slice(1).map((r) => r[6]).filter(Boolean);
    for (const phone of phones) expect(text).not.toContain(phone);
    expect(d.changePatterns.reduce((n, p) => n + p.rows, 0)).toBe(260);
    for (const p of d.changePatterns) expect(p.to).toBe("+999999999999"); // digits masked as 9
  });

  it("the same file always gives the same dry run ID", () => {
    expect(dryRunFix(file, "phone", rules).dryRunId).toBe(dryRunFix(freshCopy(), "phone", rules).dryRunId);
  });
});

describe("slice 5: guardrails", () => {
  let file: string;
  beforeEach(() => { file = freshCopy(); });

  it("first run is report only: apply without a dry run stops", () => {
    const r = applyFix(file, "phone", rules);
    expect(r.status).toBe("stopped");
    if (r.status === "stopped") expect(r.reason).toMatch(/report only/);
    expect(readdirSync(join(file, ".."))).toEqual(["crm_companies.csv"]);
  });

  it("stops at 21.7% over the 20% limit and says why", () => {
    const { dryRunId } = dryRunFix(file, "phone", rules);
    const r = applyFix(file, "phone", rules, { dryRunId });
    expect(r.status).toBe("stopped");
    if (r.status !== "stopped") return;
    expect(r.shareChangedPct).toBe("21.7%");
    expect(r.limit).toBe(0.2);
    expect(r.reason).toMatch(/21\.7% of rows, over the 20\.0% limit/);
    expect(r.reason).toMatch(/maxShareChanged/);
    expect(readdirSync(join(file, ".."))).toEqual(["crm_companies.csv"]);
  });

  it("a raised limit that is still too low also stops", () => {
    const { dryRunId } = dryRunFix(file, "phone", rules);
    const r = applyFix(file, "phone", rules, { dryRunId, maxShareChanged: 0.21 });
    expect(r.status).toBe("stopped");
  });

  it("a stale dry run ID stops: the file changed since the dry run", () => {
    const { dryRunId } = dryRunFix(file, "phone", rules);
    writeFileSync(file, readFileSync(file, "utf8").replace("Pat Nolan", "Pat Nolen"));
    const r = applyFix(file, "phone", rules, { dryRunId, maxShareChanged: 0.25 });
    expect(r.status).toBe("stopped");
    if (r.status === "stopped") expect(r.reason).toMatch(/does not match/);
  });

  it("refuses to edit a hands-off field", () => {
    const strict: Rules = { ...rules, hands_off: [...(rules.hands_off ?? []), "phone"] };
    expect(() => dryRunFix(file, "phone", strict)).toThrow(/hands-off/);
  });

  it("the rules file itself is never changed by raising the limit", () => {
    const before = readFileSync(fileURLToPath(new URL("../../rules.companies.json", import.meta.url)));
    const { dryRunId } = dryRunFix(file, "phone", rules);
    applyFix(file, "phone", rules, { dryRunId, maxShareChanged: 0.25 });
    expect(readFileSync(fileURLToPath(new URL("../../rules.companies.json", import.meta.url))).equals(before)).toBe(true);
    expect(rules.guardrails?.stop_if_share_of_rows_changed_over).toBe(0.2);
  });
});

describe("slice 5: apply, receipt, undo", () => {
  const file = freshCopy();
  const { dryRunId } = dryRunFix(file, "phone", rules);
  const r = applyFix(file, "phone", rules, { dryRunId, maxShareChanged: 0.25 });
  if (r.status !== "applied") throw new Error(`expected applied, got ${JSON.stringify(r)}`);
  const receipt: Receipt = JSON.parse(readFileSync(r.receiptPath, "utf8"));

  it("runs when the limit is raised: 1,200 in, 1,200 out, 260 changed, 15 flagged, 21.7%", () => {
    expect(r.rowsIn).toBe(1200);
    expect(r.rowsOut).toBe(1200);
    expect(r.rowsChanged).toBe(260);
    expect(r.rowsFlagged).toBe(15);
    expect(r.shareChangedPct).toBe("21.7%");
    expect(r.limitRaisedForThisJob).toBe(true);
  });

  it("never overwrites the input: it writes a new file next to it", () => {
    expect(readFileSync(file).equals(ORIGINAL)).toBe(true);
    expect(r.outputPath).not.toBe(file);
    expect(existsSync(r.outputPath)).toBe(true);
    expect(join(r.outputPath, "..")).toBe(join(file, ".."));
  });

  it("only phone cells changed; every other byte is the same", () => {
    const before = Papa.parse<string[]>(ORIGINAL.toString("utf8")).data;
    const after = Papa.parse<string[]>(readFileSync(r.outputPath, "utf8")).data;
    expect(after.length).toBe(before.length);
    let changed = 0;
    for (let i = 1; i < before.length; i++) {
      for (let c = 0; c < before[i].length; c++) {
        if (before[i][c] === after[i][c]) continue;
        expect(before[0][c]).toBe("phone");
        expect(after[i][c]).toMatch(/^\+44\d{10}$/);
        changed++;
      }
    }
    expect(changed).toBe(260);
  });

  it("saves a receipt with old and new values per row", () => {
    expect(receipt.receiptId).toBe(r.receiptId);
    expect(receipt.changes).toHaveLength(260);
    expect(receipt.flagged).toHaveLength(15);
    for (const c of receipt.changes) {
      expect(c.recordId).toMatch(/^CRM-\d+$/);
      expect(c.old).not.toBe(c.new);
      expect(c.new).toMatch(/^\+44\d{10}$/);
    }
    expect(receipt.input.rows).toBe(1200);
    expect(receipt.output.rows).toBe(1200);
  });

  it("writes a changes file ready for a CRM import: record ID, field, old and new, one row per change", () => {
    expect(r.changesPath).toMatch(/\.changes\.csv$/);
    expect(r.filesWritten).toContain(r.changesPath);
    const rows = Papa.parse<string[]>(readFileSync(r.changesPath, "utf8").trim()).data;
    expect(rows[0]).toEqual(["record_id", "field", "old", "new", "row"]);
    expect(rows.length - 1).toBe(260);
    const byId = new Map(receipt.changes.map((c) => [c.recordId, c]));
    for (const [id, field, old, now] of rows.slice(1)) {
      expect(field).toBe("phone");
      expect(byId.get(id)).toMatchObject({ old, new: now });
    }
    expect(receipt.changesFile!.path).toBe(r.changesPath);
  });

  it("undo gives back the original file, byte for byte", () => {
    const u = undoFix(r.receiptPath);
    expect(u.rowsRestored).toBe(260);
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(ORIGINAL)).toBe(true);
    expect(u.restoredPath).not.toBe(file);
  });

  it("undo refuses if the fixed file was edited after Sift wrote it", () => {
    const f2 = freshCopy();
    const d2 = dryRunFix(f2, "phone", rules);
    const a2 = applyFix(f2, "phone", rules, { dryRunId: d2.dryRunId, maxShareChanged: 0.25 });
    if (a2.status !== "applied") throw new Error("expected applied");
    writeFileSync(a2.outputPath, readFileSync(a2.outputPath, "utf8") + "\n");
    expect(() => undoFix(a2.receiptPath)).toThrow(/changed since/);
  });
});

describe("csv spans: splicing keeps every untouched byte", () => {
  it("handles quotes, embedded commas, CRLF and a missing final newline", () => {
    const text = 'a,b,c\r\n1,"x, y",3\r\n"q""q",,"z"';
    const rows = scanCsv(text);
    expect(rows.map((r) => r.map((c) => c.value))).toEqual([["a", "b", "c"], ["1", "x, y", "3"], ['q"q', "", "z"]]);
    const s = rows[1][1];
    expect(spliceText(text, [{ start: s.start, end: s.end, text: "NEW" }])).toBe('a,b,c\r\n1,NEW,3\r\n"q""q",,"z"');
  });
});
