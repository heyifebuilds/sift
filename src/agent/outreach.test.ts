// Slice 10: an outreach list before it goes into a sending tool. Every number
// comes from test-data/ANSWERS.md, worked out in plain Python, not with Sift.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Papa from "papaparse";
import { fileURLToPath } from "node:url";
import { at } from "./answerkey.testutil";
import { checkSource } from "./check";
import { runCli } from "./cli";
import { countFile } from "./count";
import { applyFix, dryRunFix } from "./fix";
import { prepareImport, type PrepareRequest } from "./prepare";
import { profileFile } from "./profile";
import { loadRules } from "./rules";

const CONTACT_RULES = fileURLToPath(new URL("../../rules.contacts.json", import.meta.url));
const rules = loadRules(CONTACT_RULES);
const LIST = at("outreach_prospects.csv");
const dir = mkdtempSync(join(tmpdir(), "sift-outreach-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const copy = (name: string) => {
  const f = join(dir, `${Math.random().toString(36).slice(2, 8)}-${name}`);
  copyFileSync(at(name), f);
  return f;
};

const AGAINST: PrepareRequest["against"] = [
  { label: "already in the sending tool", file: at("sending_tool_existing.csv"), key: "email" },
  { label: "Cancelled in the CRM", file: at("crm_companies.csv"), key: "email", where: { field: "right.status", op: "eq", value: "Cancelled" } },
  { label: "unsubscribed", file: at("comms_contacts.csv"), key: "contact_email", where: { field: "right.subscribed", op: "eq", value: "no" } },
];

const parse = (f: string) => Papa.parse<Record<string, string>>(readFileSync(f, "utf8"), { header: true, skipEmptyLines: true }).data;

// One email-fixed copy, shared by the tests that need it.
const fixedList = (() => {
  const f = copy("outreach_prospects.csv");
  const d = dryRunFix(f, "email", rules);
  const a = applyFix(f, "email", rules, { dryRunId: d.dryRunId });
  if (a.status !== "applied") throw new Error(`expected the email fix to apply: ${a.status === "stopped" ? a.reason : ""}`);
  return a;
})();

describe("profile and count an outreach list", () => {
  it("emails in and out of standard form", () => {
    const p = profileFile(LIST, rules);
    expect([p.rows, p.columns]).toEqual([800, 7]);
    expect(p.blanks).toMatchObject({ email: 14, first_name: 11 });
    expect(p.formats.email).toMatchObject({ standard: 669, notStandard: 117, fixable: 96, flagOnly: 21, blank: 14 });
  });
  it("duplicates on email", () => {
    const c = countFile(LIST, rules);
    expect(c.duplicates!.exact.duplicateRows).toBe(18);
    expect(c.duplicates!.normalised!.duplicateRows).toBe(26);
  });
});

describe("the email fix", () => {
  it("dry run: 96 to change, 21 flagged, under the limit", () => {
    const d = dryRunFix(LIST, "email", rules);
    expect([d.wouldChange, d.flagged]).toEqual([96, 21]);
    expect(d.shareChangedPct).toBe("12.0%");
    expect(d.guardrail.wouldStop).toBe(false);
    // Change patterns describe the change, never a real address.
    expect(d.changePatterns.map((p) => `${p.from} ${p.to}`).join(" ")).not.toMatch(/\.example|[a-z]+\.[a-z]+@/);
  });
  it("writes a changes file keyed on the lead_id values", () => {
    const rows = Papa.parse<string[]>(readFileSync(fixedList.changesPath, "utf8").trim()).data;
    expect(rows[0]).toEqual(["record_id", "field", "old", "new", "row"]);
    expect(rows.length - 1).toBe(96);
    expect(rows.slice(1).every(([id, field]) => /^LEAD-\d{4}$/.test(id) && field === "email")).toBe(true);
  });
  it("the fixed copy: 765 standard, 21 left for review, 27 duplicates", () => {
    const p = profileFile(fixedList.outputPath, rules);
    expect(p.formats.email).toMatchObject({ standard: 765, notStandard: 21, fixable: 0, flagOnly: 21 });
    expect(countFile(fixedList.outputPath, rules).duplicates!.normalised!.duplicateRows).toBe(27);
  });
  it("never guesses a typo domain or a missing @", () => {
    const d = dryRunFix(LIST, "email", rules);
    const reasons = d.flaggedRows.map((r) => r.reason).join(" | ");
    expect(reasons).toMatch(/gmial\.com/);
    expect(reasons).toMatch(/no @/);
  });
});

describe("holding rows back before an import", () => {
  it("counts every reason on the original list", async () => {
    const r = await prepareImport({ list: { file: LIST, key: "email" }, against: AGAINST }, rules);
    expect(r.rows).toBe(800);
    expect(r.reasons).toEqual({
      "blank email": 14,
      "email not usable": 21,
      "already in the sending tool": 56,
      "Cancelled in the CRM": 21,
      unsubscribed: 16,
      "same email as an earlier row": 26,
    });
    expect([r.held, r.ready]).toEqual([148, 652]);
    expect(r.filesWritten).toEqual([]);
    expect(r.warnings.join(" ")).toMatch(/96 .*email fix/);
  });
  it("after the email fix", async () => {
    const r = await prepareImport({ list: { file: fixedList.outputPath, key: "email" }, against: AGAINST }, rules);
    expect(r.reasons["same email as an earlier row"]).toBe(27);
    expect([r.held, r.ready]).toEqual([149, 651]);
  });
  it("writes the split: every row in exactly one file, the input untouched", async () => {
    const f = copy("outreach_prospects.csv");
    const before = readFileSync(f);
    const r = await prepareImport({ list: { file: f, key: "email" }, against: AGAINST, write: true }, rules);
    expect(readFileSync(f).equals(before)).toBe(true);
    const ready = parse(r.readyPath!);
    const held = parse(r.heldPath!);
    expect([ready.length, held.length]).toEqual([652, 148]);
    expect(held.every((h) => h.sift_reason && h.sift_reason.length > 0)).toBe(true);
    const ids = [...ready, ...held].map((x) => x.lead_id).sort();
    expect(new Set(ids).size).toBe(800);
    expect(ids).toEqual(parse(f).map((x) => x.lead_id).sort());
    // Ready rows keep their original text exactly.
    const original = readFileSync(f, "utf8").split("\n");
    const readyLines = readFileSync(r.readyPath!, "utf8").split("\n").filter(Boolean);
    expect(readyLines[0]).toBe(original[0]);
    for (const line of readyLines.slice(1)) expect(original).toContain(line);
  });
});

describe("limits: a check that can fail", () => {
  const byName = (r: Awaited<ReturnType<typeof checkSource>>) => Object.fromEntries(r.limits.map((l) => [l.name, l]));

  it("the original list fails on duplicates and email form", async () => {
    const r = await checkSource({ file: LIST }, rules);
    expect(r.status).toBe("fail");
    const l = byName(r);
    expect([l.duplicates.share, l.duplicates.pass]).toEqual([0.0325, false]);
    expect([l["missing.email"].share, l["missing.email"].pass]).toEqual([0.0175, true]);
    expect([l["missing.first_name"].share, l["missing.first_name"].pass]).toEqual([0.0138, true]);
    expect([l["not_standard.email"].share, l["not_standard.email"].pass]).toEqual([0.1463, false]);
  });
  it("the fixed list still fails, on duplicates only", async () => {
    const l = byName(await checkSource({ file: fixedList.outputPath }, rules));
    expect([l.duplicates.share, l.duplicates.pass]).toEqual([0.0338, false]);
    expect([l["not_standard.email"].share, l["not_standard.email"].pass]).toEqual([0.0263, true]);
  });
  it("the file ready to import passes", async () => {
    const f = copy("outreach_prospects.csv");
    const fixed = applyFix(f, "email", rules, { dryRunId: dryRunFix(f, "email", rules).dryRunId });
    if (fixed.status !== "applied") throw new Error("expected applied");
    const split = await prepareImport({ list: { file: fixed.outputPath, key: "email" }, against: AGAINST, write: true }, rules);
    const r = await checkSource({ file: split.readyPath! }, rules);
    expect(r.rows).toBe(651);
    expect(r.status).toBe("pass");
    expect(byName(r)["missing.first_name"].share).toBe(0.0169);
  });
  it("the DuckDB engine gives the same check", async () => {
    const r = await checkSource({ file: LIST, engine: "duckdb" }, rules);
    expect(r.engine).toBe("duckdb");
    expect(byName(r)["not_standard.email"].count).toBe(117);
    expect(byName(r).duplicates.count).toBe(26);
  });
  it("history: says what moved since the last run of the same source", async () => {
    const history = join(dir, "history.jsonl");
    const target = join(dir, "prospects.csv");
    copyFileSync(LIST, target);
    const first = await checkSource({ file: target, history }, rules);
    expect(first.sincePrevious).toBeNull();
    copyFileSync(fixedList.outputPath, target);
    const second = await checkSource({ file: target, history }, rules);
    const moved = Object.fromEntries(second.sincePrevious!.changes.map((c) => [c.name, [c.before, c.after]]));
    expect(moved["not_standard.email"]).toEqual([117, 21]);
    expect(moved.duplicates).toEqual([26, 27]);
    expect(moved["missing.email"]).toBeUndefined();
    expect(readFileSync(history, "utf8").trim().split("\n")).toHaveLength(2);
  });
});

describe("the command line", () => {
  const run = async (argv: string[]) => {
    let out = "";
    const code = await runCli(argv, { write: (s: string) => { out += s; } });
    return { code, out };
  };
  it("exit 1 when a limit fails, with plain English", async () => {
    const r = await run(["check", LIST, "--rules", CONTACT_RULES]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL/);
    expect(r.out).toMatch(/duplicates/);
  });
  it("exit 0 when everything passes, JSON on request", async () => {
    const f = copy("outreach_prospects.csv");
    const fixed = applyFix(f, "email", rules, { dryRunId: dryRunFix(f, "email", rules).dryRunId });
    if (fixed.status !== "applied") throw new Error("expected applied");
    const split = await prepareImport({ list: { file: fixed.outputPath, key: "email" }, against: AGAINST, write: true }, rules);
    const r = await run(["check", split.readyPath!, "--rules", CONTACT_RULES, "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).status).toBe("pass");
  });
  it("exit 2 when it cannot run", async () => {
    expect((await run(["check", join(dir, "missing.csv"), "--rules", CONTACT_RULES])).code).toBe(2);
    expect((await run(["nonsense"])).code).toBe(2);
  });
});
