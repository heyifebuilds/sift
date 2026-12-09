// From the agent test run of 5 Dec 2026: six agents ran the answer key
// through the MCP tools and every number came out right, but they could not
// say which rows a count meant, could not see what a fix would write without
// applying it, and the history did not connect a fixed copy to its original.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchFiles } from "./match";
import { countFile } from "./count";
import { duckCount, duckMatch } from "./duck";
import { checkSource } from "./check";
import { loadRules } from "./rules";
import { WITHHELD } from "./profile";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "sift-agentfix-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const copy = (name: string) => {
  const p = join(dir, `${Math.random().toString(36).slice(2, 8)}-${name}`);
  copyFileSync(at(name), p);
  return p;
};

describe("listKeys on sift_match", () => {
  const request = {
    left: { file: at("invoices.csv"), key: "invoice_no" },
    right: { file: at("payments.csv"), key: "invoice_no" },
    listKeys: 10,
    checks: [{ name: "paid", rows: "left" as const, where: { matched: true } }],
  };
  it("lists the keys on one side only, and each check's customers", () => {
    const m = matchFiles(request);
    expect(m.rightOnlyKeys).toEqual({ total: 2, values: ["INV-1999", "inv-2005"], more: 0 });
    expect(m.leftOnlyKeys).toMatchObject({ total: 6, more: 0 });
    expect((m.leftOnlyKeys as { values: string[] }).values).toHaveLength(6);
    expect(m.checks[0].keys).toMatchObject({ total: 6 });
  });
  it("the DuckDB engine lists the same keys", async () => {
    const m = matchFiles(request);
    const d = await duckMatch({
      ...request,
      left: { source: { type: "file", path: request.left.file }, key: "invoice_no" },
      right: { source: { type: "file", path: request.right.file }, key: "invoice_no" },
    });
    expect(d.leftOnlyKeys).toEqual(m.leftOnlyKeys);
    expect(d.rightOnlyKeys).toEqual(m.rightOnlyKeys);
    expect(d.checks[0].keys).toEqual(m.checks[0].keys);
  });
  it("caps the list and says how many more there are", () => {
    const m = matchFiles({
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("product_accounts.csv"), key: "account_id" },
      listKeys: 5,
    });
    expect(m.rightOnlyKeys).toMatchObject({ total: 140, more: 135 });
    const shown = (m.rightOnlyKeys as { values: string[] }).values;
    expect(shown).toEqual([...shown].sort());
  });
  it("withholds personal keys unless the person agreed", () => {
    const ask = {
      left: { file: at("workshop_registrations.csv"), key: "email" },
      right: { file: at("workshop_checkins.csv"), key: "email" },
      listKeys: 10,
    };
    expect(matchFiles(ask).rightOnlyKeys).toMatchObject({ withheld: WITHHELD });
    expect(matchFiles({ ...ask, allowPersonalFields: true }).rightOnlyKeys).toHaveProperty("values");
  });
  it("refuses a list size outside 1 to 100", () => {
    expect(() => matchFiles({ ...request, listKeys: 0 })).toThrow(/1 to 100/);
    expect(() => matchFiles({ ...request, listKeys: 101 })).toThrow(/1 to 100/);
  });
  it("no list unless asked", () => {
    const m = matchFiles({ ...request, listKeys: undefined });
    expect(m).not.toHaveProperty("leftOnlyKeys");
    expect(m.checks[0]).not.toHaveProperty("keys");
  });
});

describe("listKeys on sift_count", () => {
  const ask = {
    where: { field: "renewal_date", op: "due_within_days" as const, value: 30 },
    asOf: "2026-11-01", listKeys: 10, keyField: "member_id",
  };
  it("lists the IDs of the rows counted", async () => {
    const c = countFile(at("renewals_due.csv"), {}, ask);
    expect(c.where!.count).toBe(3);
    expect(c.where!.keys).toEqual({ total: 3, values: ["M-01", "M-02", "M-07"], more: 0 });
    const d = await duckCount({ type: "file", path: at("renewals_due.csv") }, {}, ask);
    expect(d.where!.keys).toEqual(c.where!.keys);
  });
  it("uses row_id_field when no keyField is given, and asks for one when there is neither", () => {
    const { keyField: _, ...noField } = ask;
    expect(countFile(at("renewals_due.csv"), { row_id_field: "member_id" }, noField).where!.keys).toMatchObject({ total: 3 });
    expect(() => countFile(at("renewals_due.csv"), {}, noField)).toThrow(/keyField/);
  });
});

describe("history across a fix", () => {
  const rules = loadRules(root("rules.contacts.json"));
  it("says why there is nothing to compare with", async () => {
    const history = join(dir, "other-history.jsonl");
    await checkSource({ file: copy("outreach_prospects.csv"), history }, rules);
    const r = await checkSource({ file: copy("outreach_prospects.csv"), history }, rules);
    expect(r.sincePrevious).toBeNull();
    expect(r.historyNote).toMatch(/No earlier run of/);
  });
});
