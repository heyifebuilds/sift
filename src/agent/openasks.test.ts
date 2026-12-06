// The open asks from the audit runs. Numbers come from test-data/open-asks-key.json,
// written by test-data/answer_key_open_asks.py in plain Python, and from the
// earlier keys it builds on. They are not adjusted to fit.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import { at } from "./answerkey.testutil";
import { SIFT_FILE } from "./clean";
import { duckMatch, duckProfile } from "./duck";
import { dryRunFix } from "./fix";
import { matchFiles, type MatchCheck } from "./match";
import { handleMessage } from "./mcp";
import { profileFile } from "./profile";
import { loadRules } from "./rules";
import { dryRunStatus } from "./status";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const key = JSON.parse(readFileSync(root("test-data/open-asks-key.json"), "utf8"));
const statusKey = JSON.parse(readFileSync(root("test-data/status-key.json"), "utf8"));
const RULES = root("rules.companies.json");
const rules = loadRules(RULES);
const CRM = at("crm_companies.csv");
const dir = mkdtempSync(join(tmpdir(), "sift-asks-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let id = 1;
const call = (name: string, args: Record<string, unknown>) =>
  (handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } }) as any).result as {
    content: Array<{ text: string }>; isError: boolean; structuredContent?: any;
  };

describe("every flagged row, not only the first 50", () => {
  it("the status dry run: 50 inline, all 153 in a file when asked, counted by reason", () => {
    const d = dryRunStatus(CRM, root("status.sample.json"), rules, { flaggedFile: true, outputDir: dir });
    expect(d.flagged).toBe(key.status_flagged_total);
    expect([d.flaggedRows.length, d.flaggedRowsTruncated]).toEqual([50, true]);
    expect(d.flagReasons).toEqual(statusKey.flags);
    const rows = Papa.parse<Record<string, string>>(readFileSync(d.flaggedPath!, "utf8"), { header: true, skipEmptyLines: true }).data;
    expect(rows).toHaveLength(153);
    expect(Object.keys(rows[0])).toEqual(["row", "record_id", "reason"]);
    expect(rows.slice(0, 50).map((r) => Number(r.row))).toEqual(d.flaggedRows.map((f) => f.row));
    expect(rows.filter((r) => r.reason === "no customer ID")).toHaveLength(112);
    expect(d.filesWritten).toEqual([d.flaggedPath]);
    expect(SIFT_FILE.test(d.flaggedPath!.split("/").pop()!)).toBe(true);
  });
  it("without flaggedFile a dry run writes nothing", () => {
    const before = readdirSync(dir).length;
    const d = dryRunStatus(CRM, root("status.sample.json"), rules);
    expect([d.flaggedPath, d.filesWritten]).toEqual([null, []]);
    expect(readdirSync(dir)).toHaveLength(before);
  });
  it("a format fix counts its flags by reason too", () => {
    const d = dryRunFix(CRM, "phone", rules);
    expect(d.flagged).toBe(15);
    expect(Object.values(d.flagReasons).reduce((a, b) => a + b, 0)).toBe(15);
  });
});

describe("a fix needs a rules file with a share limit", () => {
  const f = join(dir, "crm.csv");
  copyFileSync(CRM, f);
  const noLimit = join(dir, "no-limit.json");
  writeFileSync(noLimit, JSON.stringify({ ...rules, guardrails: { report_only_on_first_run: true } }));

  for (const tool of ["sift_fix_dry_run", "sift_fix_apply"]) {
    it(`${tool} refuses with no rules file`, () => {
      const r = call(tool, { file: f, fix: "phone" });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/needs a rules file/);
    });
    it(`${tool} refuses a rules file with no share limit`, () => {
      const r = call(tool, { file: f, fix: "phone", rules: noLimit });
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/no share-of-rows limit/);
    });
  }
  it("and nothing was written", () => {
    expect(readdirSync(dir).filter((n) => n.startsWith("crm.sift-"))).toEqual([]);
  });
  it("with one, the dry run runs", () => {
    expect(call("sift_fix_dry_run", { file: f, fix: "phone", rules: RULES }).isError).toBe(false);
  });
});

describe("the status dry run tells a cleared invalid status from a real move", () => {
  const d = dryRunStatus(CRM, root("status.sample.json"), rules);
  it("rows per kind", () => {
    expect(d.moveKinds).toEqual(key.status_move_kinds);
    expect(d.moveKinds.move + d.moveKinds.cleared_invalid + d.moveKinds.filled_blank).toBe(d.wouldChange);
  });
  it("each move says its kind", () => {
    const kind = (from: string, to: string) => d.moves.find((m) => m.from === from && m.to === to)!.kind;
    expect(kind("TBC", "Trial")).toBe("cleared_invalid");
    expect(kind("paying customer", "Trial")).toBe("cleared_invalid");
    expect(kind("(blank)", "Trial")).toBe("filled_blank");
    expect(kind("Paying", "Cancelled")).toBe("move");
  });
});

describe("match: customers as well as rows, normalised keys, repeats on the other side", () => {
  const checks: MatchCheck[] = [
    { name: "ordered in 90 days", rows: "left", where: { field: "right.order_date", op: "within_days", value: 90 } },
    { name: "status Paying", rows: "left", where: { field: "left.status", op: "eq", value: "Paying" } },
  ];
  const request = (steps: Array<"trim" | "lowercase">) => ({
    left: { file: CRM, key: "customer_id" }, right: { file: at("orders.csv"), key: "account_id" },
    asOf: "2026-11-01", checks, normaliseKeys: steps,
  });
  const expectKey = (r: any, k: any) => {
    expect([r.matched, r.left.distinctKeys]).toEqual([k.matched, k.left_distinct]);
    const [ordered, paying] = r.checks;
    expect([ordered.count, ordered.customers, ordered.customersOf, ordered.otherSideRepeats]).toEqual([
      k.ordered_in_90_days.rows, k.ordered_in_90_days.customers, k.ordered_in_90_days.customers_of, k.ordered_in_90_days.other_side_repeats,
    ]);
    expect([paying.count, paying.customers, paying.otherSideRepeats]).toEqual([k.status_paying.rows, k.status_paying.customers, 0]);
    expect(ordered.warnings.join(" ")).toMatch(/575 rows meet this, for 553 customers/);
    expect(ordered.warnings.join(" ")).toMatch(/760 customer\(s\) here match more than one row in .*orders\.csv/);
    expect(paying.warnings.join(" ")).not.toMatch(/more than one row in/);
  };
  it("memory engine, exact keys", () => {
    const r = matchFiles(request([]), rules);
    expectKey(r, key.match_exact);
    expect(r.keysNormalised).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/compared exactly/);
  });
  it("memory engine, trimmed and lowercased keys, says so", () => {
    const r = matchFiles(request(["trim", "lowercase"]), rules);
    expectKey(r, key.match_trim_lowercase);
    expect(r.keysNormalised).toEqual(["trim", "lowercase"]);
    expect(r.notes.join(" ")).toMatch(/trimmed of spaces and lowercased before comparing/);
  });
  it("the DuckDB engine gives the same numbers", async () => {
    const r = await duckMatch({
      left: { source: { type: "file", path: CRM }, key: "customer_id" },
      right: { source: { type: "file", path: at("orders.csv") }, key: "account_id" },
      asOf: "2026-11-01", checks, normaliseKeys: ["trim", "lowercase"],
    }, rules);
    expectKey(r, key.match_trim_lowercase);
    expect(r.notes).toEqual(matchFiles(request(["trim", "lowercase"]), rules).notes);
  });
});

describe("profile: the most common values in a column", () => {
  const req = { topValues: 5, columns: ["status", "owner", "email"] };
  const expectValues = (v: any) => {
    expect(v.status).toEqual(key.top_values.status);
    expect(v.owner).toEqual(key.top_values.owner);
    expect([v.email.distinct, v.email.onlyOnce, v.email.top]).toEqual([key.top_values.email.distinct, key.top_values.email.onlyOnce, []]);
    expect(v.email.withheld).toMatch(/personal field/);
  };
  it("memory engine: only values on two or more rows; personal fields withheld", () => {
    expectValues(profileFile(CRM, rules, req).values);
  });
  it("the DuckDB engine gives the same", async () => {
    expectValues((await duckProfile({ type: "file", path: CRM }, rules, req)).values);
  });
  it("off unless asked for", () => {
    expect(profileFile(CRM, rules).values).toBeUndefined();
  });
  it("personal values only when allowed, and still never one-row values", () => {
    const v = profileFile(CRM, rules, { topValues: 3, columns: ["email"], allowPersonalFields: true }).values!.email;
    expect(v.withheld).toBeUndefined();
    expect(v.top.length).toBeGreaterThan(0);
    expect(v.top.every((t) => t.rows >= 2)).toBe(true);
  });
  it("a wrong column or count fails loudly", () => {
    expect(() => profileFile(CRM, rules, { topValues: 5, columns: ["statuss"] })).toThrow(/no column statuss/);
    expect(() => profileFile(CRM, rules, { topValues: 0 })).toThrow(/1 to 20/);
    expect(call("sift_profile", { file: CRM, columns: ["status"] }).isError).toBe(true);
  });
});

it("the answer key script is where the numbers came from", () => {
  expect(existsSync(root("test-data/answer_key_open_asks.py"))).toBe(true);
});
