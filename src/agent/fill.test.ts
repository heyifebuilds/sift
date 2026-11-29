// Fix mode, slice 4: fill blank IDs from a match on another field. Numbers
// come from test-data/fill-id-key.json, written by
// test-data/answer_key_fill_id.py in plain Python, and are not adjusted.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { undoFix } from "./fix";
import { applyFill, dryRunFill } from "./fill";
import { loadRules } from "./rules";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));
const CRM = root("test-data/crm_companies.csv");
const FILL = root("fill.sample.json");
const rules = loadRules(root("rules.companies.json"));
const key = JSON.parse(readFileSync(root("test-data/fill-id-key.json"), "utf8"));

describe("fill_id dry run on the fake CRM", () => {
  const d = dryRunFill(CRM, FILL, rules);

  it("fills 70, leaves 1,088 that already have an ID, flags 42 by reason", () => {
    expect(d.wouldFill).toBe(key.would_fill);
    expect(d.alreadyFilled).toBe(key.already_have_id);
    expect(d.flagged).toBe(key.flagged);
    expect(d.flagReasons).toEqual(key.flags);
    expect(d.shareChangedPct).toBe(key.share_changed);
    expect(d.guardrail.wouldStop).toBe(false);
  });

  it("without trimming and lowercasing, nothing matches", () => {
    const dir = mkdtempSync(join(tmpdir(), "sift-fill-exact-"));
    const p = join(dir, "fill.json");
    const spec = JSON.parse(readFileSync(FILL, "utf8"));
    writeFileSync(p, JSON.stringify({ ...spec, normalise: [], source: { ...spec.source, file: root(spec.source.file) } }));
    expect(dryRunFill(CRM, p, rules).wouldFill).toBe(key.fills_without_normalising);
    rmSync(dir, { recursive: true, force: true });
  });

  it("never hands back emails or IDs", () => {
    const json = JSON.stringify(d);
    expect(json).not.toContain("@");
    expect(json).not.toContain("CUS-");
  });
});

describe("fill_id apply and undo", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-fill-apply-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const crm = join(dir, "crm_companies.csv");
  writeFileSync(crm, readFileSync(CRM));
  const spec = JSON.parse(readFileSync(FILL, "utf8"));
  const fillPath = join(dir, "fill.json");
  writeFileSync(fillPath, JSON.stringify({ ...spec, source: { ...spec.source, file: root(spec.source.file) } }));
  const original = readFileSync(crm);
  let receiptPath = "";

  it("fills 70 blank IDs in a new file, within the 20% guardrail, input untouched", () => {
    const d = dryRunFill(crm, fillPath, rules);
    const r = applyFill(crm, fillPath, rules, { dryRunId: d.dryRunId });
    expect(r).toMatchObject({ status: "applied", rowsIn: 1200, rowsOut: 1200, rowsChanged: 70, rowsFlagged: 42 });
    if (r.status !== "applied") return;
    receiptPath = r.receiptPath;
    expect(readFileSync(crm).equals(original)).toBe(true);
    const again = dryRunFill(r.outputPath, fillPath, rules);
    expect(again).toMatchObject({ wouldFill: 0, alreadyFilled: 1158, flagged: 42 });
  });

  it("the receipt shows each fill went from blank to an ID", () => {
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    expect(receipt.fix).toBe("fill_id");
    expect(receipt.changes.length).toBe(70);
    expect(receipt.changes.every((c: any) => c.old === "" && /^CUS-\d{5}$/.test(c.new))).toBe(true);
    expect(receipt.guardrails.join(" ")).toMatch(/fill_blanks_only/);
  });

  it("undo gives the original back byte for byte", () => {
    const u = undoFix(receiptPath);
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(original)).toBe(true);
  });
});

describe("fill_id: edge cases", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-fill-edge-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // The ID column is last, so a blank ID is an empty last cell.
  writeFileSync(join(dir, "crm.csv"), [
    "record_id,email,customer_id",
    "R1,a@x.example,", //          matches one ID: fill
    "R2,a@x.example,Z9", //        already has an ID: never touched, even though a@ points elsewhere
    "R3,,", //                     nothing to match on
    "R4,b@x.example,", //          two IDs: ambiguous
    "R5,c@x.example,", //          its ID is R2's: flag
    'R6,"d@x.example",', //       quoted email: fill
  ].join("\n") + "\n");
  writeFileSync(join(dir, "users.csv"), [
    "email,account",
    "A@X.example ,X1",
    "b@x.example,X2",
    "b@x.example,X3",
    "c@x.example,Z9",
    "d@x.example,X4",
  ].join("\n") + "\n");
  const spec = (extra: object = {}) => {
    const p = join(dir, `fill-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(p, JSON.stringify({
      field: "customer_id", match_on: "email",
      source: { file: "users.csv", match_on: "email", account: undefined, value: "account" },
      normalise: ["trim", "lowercase"], ...extra,
    }));
    return p;
  };
  const r = { row_id_field: "record_id", hands_off: ["record_id", "customer_id"] };

  it("fills only blanks, flags the rest by reason and record ID", () => {
    const d = dryRunFill(join(dir, "crm.csv"), spec(), r);
    expect(d.wouldFill).toBe(2);
    expect(d.alreadyFilled).toBe(1);
    expect(d.flagReasons).toEqual({
      "matches more than one ID": 1, "nothing to match on": 1, "that ID is already on another record": 1,
    });
    expect(d.flaggedRows.map((f) => f.recordId)).toEqual(["R3", "R4", "R5"]);
  });

  it("applies with only those two cells changed, even though the field is hands-off", () => {
    const d = dryRunFill(join(dir, "crm.csv"), spec(), r);
    const a = applyFill(join(dir, "crm.csv"), spec(), r, { dryRunId: d.dryRunId });
    expect(a.status).toBe("applied");
    if (a.status !== "applied") return;
    expect(readFileSync(a.outputPath, "utf8")).toBe([
      "record_id,email,customer_id",
      "R1,a@x.example,X1",
      "R2,a@x.example,Z9",
      "R3,,",
      "R4,b@x.example,",
      "R5,c@x.example,",
      'R6,"d@x.example",X4',
    ].join("\n") + "\n");
  });

  it("plain errors", () => {
    const run = (extra: object) => () => dryRunFill(join(dir, "crm.csv"), spec(extra), r);
    expect(run({ field: "cust" })).toThrow(/no column called cust/);
    expect(run({ match_on: "mail" })).toThrow(/no column called mail/);
    expect(run({ source: { file: "users.csv", match_on: "email", value: "acct" } })).toThrow(/no column called acct/);
    expect(run({ normalise: ["upper"] })).toThrow(/trim.*lowercase/);
    expect(run({ field: "email" })).toThrow(/can't be the field it matches on/);
  });
});
