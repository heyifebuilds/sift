// The Sift verify GitHub Action (actions/verify): its script builds the right
// command, expands the reports, and fails the job on a failed figure. The
// command itself is stubbed here; verify's CI options are tested in
// src/agent/ledger.test.ts, and the action was run end to end on a build.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ACTION = join(root, "actions/verify");

/** A stand-in for siftdata: logs its arguments, passes reports named good*. */
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "sift-action-"));
  const stub = join(dir, "stub.mjs");
  writeFileSync(stub, `import { appendFileSync } from "node:fs";
const [, , cmd, report, ...rest] = process.argv;
appendFileSync(${JSON.stringify(join(dir, "calls.log"))}, JSON.stringify([cmd, report, ...rest]) + "\\n");
if (report.includes("broken")) { console.log("Sift could not verify: no ledger"); process.exit(2); }
const good = report.split("/").pop().startsWith("good");
console.log(good ? "Result: Pass: all 1 figure match what Sift recorded." : "Result: Fail: 1 of 1 figure did not pass.");
process.exit(good ? 0 : 1);
`);
  mkdirSync(join(dir, "reports", "q4"), { recursive: true });
  for (const f of ["reports/good.md", "reports/q4/good-2.md", "reports/bad.md"]) writeFileSync(join(dir, f), "x");
  const run = (env: Record<string, string>) => {
    const r = spawnSync("bash", [join(ACTION, "verify.sh")], {
      cwd: dir, encoding: "utf8",
      env: { PATH: process.env.PATH!, SIFT_ACTION_PATH: ACTION, SIFT_CMD: `node ${stub}`, SIFT_LEDGER_FILE: "ledger.jsonl",
        GITHUB_STEP_SUMMARY: join(dir, "summary.md"), GITHUB_OUTPUT: join(dir, "out.txt"), ...env },
    });
    let calls: string[][] = [];
    try { calls = readFileSync(join(dir, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { calls = []; }
    return { code: r.status, stdout: r.stdout, calls, output: (() => { try { return readFileSync(join(dir, "out.txt"), "utf8"); } catch { return ""; } })() };
  };
  return { dir, run };
}

describe("the Sift verify action", () => {
  it("passes when every report passes, with the CI options on by default", () => {
    const w = workspace();
    const r = w.run({ SIFT_REPORTS: "reports/good.md", SIFT_RULES: "rules.json" });
    expect(r.code).toBe(0);
    expect(r.output).toContain("result=pass");
    expect(r.calls).toEqual([["verify", "reports/good.md", "--ledger", "ledger.jsonl", "--rules", "rules.json", "--no-data", "--require-figures"]]);
  });
  it("expands globs, checks every report, and fails the job when one fails", () => {
    const w = workspace();
    const r = w.run({ SIFT_REPORTS: "reports/**/good*.md\n  reports/bad.md  \n" });
    expect(r.calls.map((c) => c[1])).toEqual(["reports/good.md", "reports/q4/good-2.md", "reports/bad.md"]);
    expect(r.code).toBe(1);
    expect(r.output).toContain("result=fail");
    expect(r.stdout).toMatch(/::error file=reports\/bad\.md::Sift verify failed/);
  });
  it("data-here, require-figures false, as-of and version change the command", () => {
    const w = workspace();
    const r = w.run({ SIFT_REPORTS: "reports/good.md", SIFT_DATA_HERE: "true", SIFT_REQUIRE_FIGURES: "false", SIFT_AS_OF: "2026-12-01" });
    expect(r.calls[0]).toEqual(["verify", "reports/good.md", "--ledger", "ledger.jsonl", "--as-of", "2026-12-01"]);
  });
  it("a report that matches nothing, or Sift not running, is exit 2, not a pass", () => {
    const w = workspace();
    expect(w.run({ SIFT_REPORTS: "reports/missing-*.md" }).code).toBe(2);
    expect(w.run({ SIFT_REPORTS: "" }).code).toBe(2);
    writeFileSync(join(w.dir, "reports", "broken.md"), "x");
    expect(w.run({ SIFT_REPORTS: "reports/broken.md" }).code).toBe(2);
  });
  it("a report name is never run as a command", () => {
    const w = workspace();
    const r = w.run({ SIFT_REPORTS: "reports/good.md; touch pwned\n$(touch pwned2)" });
    expect(r.code).toBe(2);
    expect(spawnSync("ls", [w.dir], { encoding: "utf8" }).stdout).not.toMatch(/pwned/);
  });
  it("a report name can't start a workflow command of its own", () => {
    const w = workspace();
    writeFileSync(join(w.dir, "reports", "a\n::warning::injected.md"), "x");
    const r = w.run({ SIFT_REPORTS: "reports/a*" });
    expect(r.stdout.split("\n").some((l) => l.startsWith("::warning::"))).toBe(false);
    expect(r.stdout).toMatch(/%0A::warning::injected/);
  });
  it("output with no result line, as when npx can't fetch Sift, is could not run", () => {
    const w = workspace();
    const r = w.run({ SIFT_REPORTS: "reports/good.md", SIFT_CMD: "false" });
    expect(r.code).toBe(2);
  });
  it("action.yml passes every input to the script, and pins setup-node by commit", () => {
    const yml = readFileSync(join(ACTION, "action.yml"), "utf8");
    const inputs = [...yml.split("outputs:")[0].matchAll(/^  ([a-z-]+):\n/gm)].map((m) => m[1]);
    expect(inputs).toEqual(["reports", "ledger", "rules", "as-of", "data-here", "require-figures", "version"]);
    for (const i of inputs) expect(yml).toContain(`\${{ inputs.${i} }}`);
    expect(yml).toMatch(/actions\/setup-node@[0-9a-f]{40}/);
    expect(yml).not.toMatch(/run:.*\$\{\{ inputs\./);
  });
  it("every page names one action tag, and it is not older than the package", () => {
    const version = JSON.parse(readFileSync(join(root, "packages/siftdata/package.json"), "utf8")).version as string;
    const n = (v: string) => v.split(".").reduce((a, x) => a * 1000 + Number(x), 0);
    const tags = new Set<string>();
    for (const f of ["actions/verify/README.md", "examples/github/verify-reports.yml", "public/docs.md", "docs/agents.md"]) {
      for (const m of readFileSync(join(root, f), "utf8").matchAll(/sift\/actions\/verify@v(\d+\.\d+\.\d+)/g)) tags.add(m[1]);
    }
    expect(tags.size).toBe(1);
    // The action needs verify's CI options, new in 0.15.0. At a release, the
    // tag must name that release or a later one: update it by hand.
    const [tag] = [...tags];
    expect(n(tag)).toBeGreaterThanOrEqual(Math.max(n(version), n("0.15.0")));
  });
});
