// Row rules: a team's own rules, written once in the rules file, checked by
// sift_check. Numbers come from test-data/row-rules-key.json, written by
// test-data/answer_key_row_rules.py in plain Python, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSource } from "./check";
import { runCli } from "./cli";
import { loadRules } from "./rules";
import type { Rules } from "./types";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const DEALS = root("test-data/deals_pipeline.csv");
const RULES_PATH = root("test-data/rules.deals.json");
const rules = loadRules(RULES_PATH);
const key = JSON.parse(readFileSync(root("test-data/row-rules-key.json"), "utf8"));
const tmp = mkdtempSync(join(tmpdir(), "sift-rowrules-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Check = Awaited<ReturnType<typeof checkSource>>;
const byName = (r: Check) => Object.fromEntries(r.limits.map((l) => [l.name, l]));

function expectAnswerKey(r: Check) {
  expect(r.rows).toBe(key.rows);
  const l = byName(r);
  for (const [name, count] of Object.entries(key.breaks)) expect([name, l[`rule.${name}`].count]).toEqual([name, count]);
  // 8 won deals with no close date: no limit given, so none are allowed.
  expect(l["rule.won deals have a close date"]).toMatchObject({ max: 0, pass: false });
  // 27 of 500 is 5.4%, over the 5% limit.
  expect(l["rule.value above zero"]).toMatchObject({ share: 0.054, pass: false });
  expect(l["rule.renewal comes after start"]).toMatchObject({ share: 0.01, pass: true, note: "Only won deals have a renewal date." });
  expect(l["rule.open deals started in the last year"]).toMatchObject({ pass: true });
  expect(r.status).toBe("fail");
  expect(r.failed).toEqual(["rule.won deals have a close date", "rule.value above zero"]);
}

describe("row rules against the answer key", () => {
  it("the memory engine counts every rule's breaks", async () => {
    expectAnswerKey(await checkSource({ file: DEALS, engine: "memory" }, rules));
  });
  it("the DuckDB engine gives the same counts and the same warnings", async () => {
    const mem = await checkSource({ file: DEALS, engine: "memory" }, rules);
    const duck = await checkSource({ file: DEALS, engine: "duckdb" }, rules);
    expect(duck.engine).toBe("duckdb");
    expectAnswerKey(duck);
    expect(duck.warnings).toEqual(mem.warnings);
  });
  it("says what it could not read, under the rule that read it", async () => {
    const r = await checkSource({ file: DEALS }, rules);
    const has = (rule: string, text: string) => r.warnings.some((w) => w.startsWith(`rule.${rule}: `) && w.includes(text));
    // Stage values like "won" or "Won " are not Won, and the person should know.
    expect(has("won deals have a close date", `stage: ${key.near_won} value(s) match "Won" only when case or spaces are ignored`)).toBe(true);
    expect(has("value above zero", `value: ${key.unreadable_values} value(s) are not numbers`)).toBe(true);
    expect(has("open deals started in the last year", `start_date: ${key.unreadable_start_dates} value(s) are not readable dates`)).toBe(true);
  });
  it("records each rule's count in the history, and says what moved", async () => {
    const history = join(tmp, "runs.jsonl");
    await checkSource({ file: DEALS, history }, rules);
    const tighter: Rules = { ...rules, row_rules: rules.row_rules!.map((r) => r.name === "value above zero" ? { ...r, must: { field: "value", op: "gt", value: 100 } } : r) };
    const second = await checkSource({ file: DEALS, history }, tighter);
    const line = JSON.parse(readFileSync(history, "utf8").trim().split("\n")[0]);
    expect(line.counts["rule.value above zero"]).toBe(key.breaks["value above zero"]);
    const moved = second.sincePrevious!.changes.find((c) => c.name === "rule.value above zero")!;
    expect(moved.before).toBe(key.breaks["value above zero"]);
    expect(moved.after).toBeGreaterThan(moved.before);
  });
  it("the command line prints each rule and exits 1 on a fail", async () => {
    let out = "";
    const code = await runCli(["check", DEALS, "--rules", RULES_PATH], { write: (s: string) => (out += s) }, { write: () => true });
    expect(code).toBe(1);
    expect(out).toContain("FAIL  rule.won deals have a close date");
    expect(out).toContain("pass  rule.renewal comes after start");
    expect(out).toContain("Note: rule.value above zero: value:");
  });
  it("a file that meets every rule passes", async () => {
    const f = join(tmp, "clean_deals.csv");
    writeFileSync(f, "deal_id,stage,value,start_date,close_date,renewal_date\nD1,Won,500,2026-01-10,2026-02-01,2027-01-10\nD2,New,200,2026-09-01,,\n");
    const r = await checkSource({ file: f }, rules);
    expect(r.status).toBe("pass");
    expect(r.warnings).toEqual([]);
  });
});

describe("row rules fail loudly when written wrong", () => {
  const write = (name: string, body: unknown) => {
    const p = join(tmp, name);
    writeFileSync(p, JSON.stringify(body));
    return p;
  };
  const rule = (must: unknown, name = "r") => ({ name, must });

  it("a column the file doesn't have names the rule", async () => {
    const bad: Rules = { row_rules: [rule({ field: "amount", op: "gt", value: 0 }, "amount positive")] as any };
    await expect(checkSource({ file: DEALS }, bad)).rejects.toThrow("row_rules[0] (amount positive).must.field: the file has no column called amount.");
  });
  it("a date rule needs as_of, never the clock", async () => {
    const bad: Rules = { row_rules: [rule({ field: "start_date", op: "within_days", value: 30 }, "recent")] as any };
    await expect(checkSource({ file: DEALS }, bad)).rejects.toThrow('Row rule "recent" tests dates, so the rules file needs as_of');
  });
  it("two rules with one name", () => {
    expect(() => loadRules(write("dup.json", { row_rules: [rule({ field: "stage", op: "not_blank" }), rule({ field: "value", op: "not_blank" })] })))
      .toThrow('rules.row_rules[1].name: two rules are called "r".');
  });
  it("a limit for a rule that isn't there", () => {
    expect(() => loadRules(write("nolimit.json", { row_rules: [rule({ field: "stage", op: "not_blank" })], limits: { row_rules: { rr: 0.1 } } })))
      .toThrow('rules.limits.row_rules names "rr", but no rule in row_rules has that name.');
  });
  it("a limit outside 0 to 1", () => {
    expect(() => loadRules(write("share.json", { row_rules: [rule({ field: "stage", op: "not_blank" })], limits: { row_rules: { r: 5 } } })))
      .toThrow("rules.limits.row_rules.r must be a share from 0 to 1");
  });
  it("a rule with no must, or a misspelt key", () => {
    expect(() => loadRules(write("nomust.json", { row_rules: [{ name: "r" }] }))).toThrow('rules.row_rules[0] needs a "must" condition');
    expect(() => loadRules(write("typo.json", { row_rules: [{ name: "r", must: { field: "stage", op: "not_blank" }, mustnt: {} }] })))
      .toThrow("rules.row_rules[0] has an unknown key mustnt.");
  });
  it("a condition with no op says it needs one", async () => {
    const bad: Rules = { row_rules: [rule({ days_between: ["start_date", "renewal_date"], value: 0 }, "gap")] as any };
    await expect(checkSource({ file: DEALS }, bad)).rejects.toThrow("needs an op for days_between: eq, gt, gte, lt or lte.");
  });
  it("a check with neither limits nor row rules says so", async () => {
    await expect(checkSource({ file: DEALS }, {})).rejects.toThrow("no limits and no row rules");
  });
});
