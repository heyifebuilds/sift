// 0.5.1: where files go, receipts without values, clearing up, one version.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { at } from "./answerkey.testutil";
import { cleanFolder, SIFT_FILE } from "./clean";
import { runCli } from "./cli";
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
  mkdirSync(outDir);
  const file = join(inDir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), file);
  return { inDir, outDir, file };
}

describe("an output folder", () => {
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

describe("siftdata clean", () => {
  const { outDir } = job();
  for (const name of ["list.sift-ready-0123abcd.csv", "list.sift-held-0123abcd.csv", "list.sift-sample-89abcdef.csv"]) writeFileSync(join(outDir, name), "id\n1\n");
  writeFileSync(join(outDir, "my notes.csv"), "mine\n");
  writeFileSync(join(outDir, "list.sift-notes.csv"), "not a Sift name\n");
  mkdirSync(join(outDir, "inner"));
  writeFileSync(join(outDir, "inner", "x.sift-ready-0123abcd.csv"), "id\n1\n");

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
    expect(existsSync(join(outDir, "inner", "x.sift-ready-0123abcd.csv"))).toBe(true);
    expect(await run(["clean", join(outDir, "missing")])).toBe(2);
  });
});

describe("one version everywhere", () => {
  const version = JSON.parse(readFileSync(root("packages/siftdata/package.json"), "utf8")).version;
  it("the server says the package version", () => {
    expect(SERVER_INFO.version).toBe(version);
  });
  it("every install snippet is pinned to it, and none is left unpinned", () => {
    // Every guide page too: two new pages once kept an old version.
    const pages = readdirSync(root("public"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `public/${d.name}/index.html`).filter((f) => existsSync(root(f)));
    const files = ["README.md", "docs/agents.md", "public/docs.md", "public/llms.txt", "packages/siftdata/README.md", "src/agent/tools.ts", ...pages];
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
