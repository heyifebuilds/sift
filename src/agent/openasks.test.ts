// The open asks from the audit runs. Numbers come from test-data/open-asks-key.json,
// written by test-data/answer_key_open_asks.py in plain Python, and from the
// earlier keys it builds on. They are not adjusted to fit.
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { at } from "./answerkey.testutil";
import { duckMatch, duckProfile } from "./duck";
import { matchFiles, type MatchCheck } from "./match";
import { handleMessage } from "./mcp";
import { profileFile } from "./profile";
import { loadRules } from "./rules";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const key = JSON.parse(readFileSync(root("test-data/open-asks-key.json"), "utf8"));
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
