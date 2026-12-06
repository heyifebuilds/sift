// 0.5.1: where files go, receipts without values, clearing up, one version.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { at } from "./answerkey.testutil";
import { cleanFolder, SIFT_FILE } from "./clean";
import { runCli } from "./cli";
import { applyFix, dryRunFix, undoFix, type Receipt } from "./fix";
import { checkLanded } from "./landed";
import { SERVER_INFO } from "./mcp";
import { prepareImport } from "./prepare";
import { loadRules } from "./rules";
import { sampleAndTrace } from "./sample";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const rules = loadRules(root("rules.companies.json"));
const base = mkdtempSync(join(tmpdir(), "sift-sec-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => { delete process.env.SIFT_OUTPUT_DIR; delete process.env.SIFT_MASK_RECEIPTS; });

let n = 0;
/** A fresh input folder holding a copy of the CRM file, and an empty output folder. */
function job() {
  const inDir = join(base, `in-${++n}`);
  const outDir = join(base, `out-${n}`);
  mkdirSync(inDir);
  const file = join(inDir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), file);
  return { inDir, outDir, file };
}
const apply = (file: string, opts: Record<string, unknown> = {}) => {
  const a = applyFix(file, "postcode", rules, { dryRunId: dryRunFix(file, "postcode", rules).dryRunId, ...opts });
  if (a.status !== "applied") throw new Error("expected the postcode fix to apply");
  return a;
};
const csvRows = (p: string) => Papa.parse<string[]>(readFileSync(p, "utf8").trim()).data;

describe("an output folder", () => {
  it("puts every file of a fix there, and undo too; nothing lands next to the input", () => {
    const { inDir, outDir, file } = job();
    const a = apply(file, { outputDir: outDir });
    expect(a.rowsChanged).toBe(140);
    for (const f of a.filesWritten) expect(f.startsWith(outDir + "/")).toBe(true);
    expect(readdirSync(inDir)).toEqual(["crm_companies.csv"]);
    const u = undoFix(a.receiptPath);
    expect(u.restoredPath.startsWith(outDir + "/")).toBe(true);
    expect(u.matchesOriginal).toBe(true);
  });
  it("SIFT_OUTPUT_DIR sets it for every job", () => {
    const { inDir, outDir, file } = job();
    process.env.SIFT_OUTPUT_DIR = outDir;
    const a = apply(file);
    expect(a.filesWritten.every((f) => f.startsWith(outDir + "/"))).toBe(true);
    expect(readdirSync(inDir)).toEqual(["crm_companies.csv"]);
  });
  it("refuses a relative folder", () => {
    const { file } = job();
    expect(() => apply(file, { outputDir: "out" })).toThrow(/absolute/);
  });
  it("the ready and held files of an import, and a sample's trace", async () => {
    const { outDir } = job();
    const list = join(base, `in-${n}`, "outreach.csv");
    copyFileSync(at("outreach_prospects.csv"), list);
    const p = await prepareImport({ list: { file: list, key: "email" }, against: [], write: true, outputDir: outDir }, loadRules(root("rules.contacts.json")));
    expect([p.readyPath, p.heldPath].every((f) => f!.startsWith(outDir + "/"))).toBe(true);
    const s = await sampleAndTrace({
      seed: "audit-2026-11", asOf: "2026-11-01", write: true, outputDir: outDir,
      groups: [{ name: "new", file: at("crm_companies.csv"), key: "customer_id", size: 5 }],
      trace: [{ label: "CRM", file: at("crm_companies.csv"), key: "customer_id", fields: ["status"] }],
    }, rules);
    expect(s.samplePath!.startsWith(outDir + "/")).toBe(true);
  });
});

describe("a masked receipt", () => {
  const plain = job();
  const a = apply(plain.file, { outputDir: plain.outDir });
  const plainReceipt: Receipt = JSON.parse(readFileSync(a.receiptPath, "utf8"));
  const masked = job();
  const m = apply(masked.file, { outputDir: masked.outDir, maskReceipt: true });
  const text = readFileSync(m.receiptPath, "utf8");
  const receipt: Receipt = JSON.parse(text);

  it("holds no old or new value, only salted hashes", () => {
    expect(receipt.masked?.salt).toMatch(/^[0-9a-f]{32}$/);
    expect(receipt.changes).toHaveLength(140);
    for (const c of plainReceipt.changes) {
      expect(text).not.toContain(JSON.stringify(c.old));
      expect(text).not.toContain(JSON.stringify(c.new));
    }
    expect(receipt.changes.every((c) => c.old === "" && c.new === "" && /^[0-9a-f]{64}$/.test(c.newHash!))).toBe(true);
    // The same fix otherwise: same record IDs, rows and output.
    expect(receipt.changes.map((c) => [c.recordId, c.row])).toEqual(plainReceipt.changes.map((c) => [c.recordId, c.row]));
    expect(receipt.output.sha256).toBe(plainReceipt.output.sha256);
  });
  it("the changes file keeps the new values for the import, and leaves the old ones out", () => {
    const rows = csvRows(m.changesPath);
    expect(rows[0]).toEqual(["record_id", "field", "old", "new", "row"]);
    expect(rows.slice(1).every((r) => r[2] === "")).toBe(true);
    expect(rows.slice(1).map((r) => r[3])).toEqual(csvRows(a.changesPath).slice(1).map((r) => r[3]));
  });
  it("the landed check still works", () => {
    expect(checkLanded(m.receiptPath, m.outputPath)).toMatchObject({ checked: 140, landed: 140, allLanded: true });
    expect(checkLanded(m.receiptPath, masked.file)).toMatchObject({ landed: 0, stillOld: 140 });
  });
  it("undo says it can't, and where the untouched original is", () => {
    expect(() => undoFix(m.receiptPath)).toThrow(/masked.*crm_companies\.csv/s);
  });
  it("SIFT_MASK_RECEIPTS=1 masks by default", () => {
    const { outDir, file } = job();
    process.env.SIFT_MASK_RECEIPTS = "1";
    const r: Receipt = JSON.parse(readFileSync(apply(file, { outputDir: outDir }).receiptPath, "utf8"));
    expect(r.masked).toBeDefined();
  });
});

describe("siftdata clean", () => {
  const { outDir, file } = job();
  apply(file, { outputDir: outDir });
  writeFileSync(join(outDir, "my notes.csv"), "mine\n");
  writeFileSync(join(outDir, "list.sift-notes.csv"), "not a Sift name\n");
  mkdirSync(join(outDir, "inner"));
  copyFileSync(join(outDir, readdirSync(outDir).find((f) => f.endsWith(".receipt.json"))!), join(outDir, "inner", "x.sift-postcode-0123abcd.receipt.json"));

  it("lists only the files Sift wrote, and deletes nothing without --yes", () => {
    const r = cleanFolder(outDir);
    expect(r.files.map((f) => f.name).every((f) => SIFT_FILE.test(f))).toBe(true);
    expect(r.files).toHaveLength(3);
    expect(r.deleted).toBe(false);
    expect(readdirSync(outDir)).toHaveLength(6);
  });
  it("--older-than leaves newer files", () => {
    const r = cleanFolder(outDir, { olderThanDays: 7, yes: true });
    expect([r.files.length, r.keptNewer]).toEqual([0, 3]);
    expect(readdirSync(outDir)).toHaveLength(6);
  });
  it("the command line: a list first, then --yes deletes them, and only them", async () => {
    let out = "";
    const run = (argv: string[]) => runCli(argv, { write: (s: string) => { out += s; } });
    expect(await run(["clean", outDir])).toBe(0);
    expect(out).toMatch(/--yes/);
    expect(await run(["clean", outDir, "--yes"])).toBe(0);
    expect(readdirSync(outDir).sort()).toEqual(["inner", "list.sift-notes.csv", "my notes.csv"]);
    expect(existsSync(join(outDir, "inner", "x.sift-postcode-0123abcd.receipt.json"))).toBe(true);
    expect(statSync(file).isFile()).toBe(true);
    expect(await run(["clean", join(outDir, "missing")])).toBe(2);
  });
});

describe("one version everywhere", () => {
  const version = JSON.parse(readFileSync(root("packages/siftdata/package.json"), "utf8")).version;
  it("the server says the package version", () => {
    expect(SERVER_INFO.version).toBe(version);
  });
  it("every install snippet is pinned to it, and none is left unpinned", () => {
    const files = ["README.md", "docs/agents.md", "public/docs.md", "public/docs/index.html", "public/llms.txt", "packages/siftdata/README.md", "src/agent/tools.ts"];
    let pinned = 0;
    for (const f of files) {
      const s = readFileSync(root(f), "utf8");
      for (const m of s.matchAll(/@heyife\/siftdata@(\d+\.\d+\.\d+)/g)) { expect(m[1], f).toBe(version); pinned++; }
      expect(s, f).not.toMatch(/"-y",\s*"@heyife\/siftdata"/);
      expect(s, f).not.toMatch(/npx (-y )?@heyife\/siftdata\s/);
      for (const m of s.matchAll(/Latest release: (\d+\.\d+\.\d+)/g)) expect(m[1], f).toBe(version);
      for (const m of s.matchAll(/pins a version \(`?@(\d+\.\d+\.\d+)/g)) expect(m[1], f).toBe(version);
    }
    expect(pinned).toBeGreaterThan(10);
  });
});
