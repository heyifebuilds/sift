// Review a change: the records before and after some work, matched by record
// ID. All data here is made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewChange } from "./change";
import { loadRules } from "./rules";
import { TOOLS } from "./tools";

const dir = mkdtempSync(join(tmpdir(), "sift-change-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (rows: string[]) => { const p = join(dir, `f${++n}.csv`); writeFileSync(p, rows.join("\n") + "\n"); return p; };

const BEFORE = file([
  "id,store,owner,status,orders",
  "S1,Leeds,ana,open,12",
  "S2,York,ben,open,3",
  "S3,Bath,ana,closed,0",
  "S4,Hull,cy,open,",
  "S5,Ely,cy,paused,7",
]);
const rulesPath = join(dir, "rules.json");
writeFileSync(rulesPath, JSON.stringify({
  row_id_field: "id",
  hands_off: ["owner"],
  definitions: { open: { where: { field: "status", op: "eq", value: "open" } } },
  row_rules: [{ name: "status allowed", must: { field: "status", op: "in", value: ["open", "closed", "paused"] } }],
}));
const rules = loadRules(rulesPath);

describe("what changed", () => {
  const AFTER = file([
    "status,id,store,owner,orders",   // columns moved: not a change
    "open,S1,Leeds,ana,13",           // value to value
    "closed,S2,York,ben,3",           // status changed
    "closed,S3,Bath,ana,",            // value to blank
    "open,S4,Hull,cy,2",              // blank to value
    "open,S6,Ayr,di,1",               // added; S5 removed
  ]);
  it("counts rows added, removed, changed and unchanged, by record ID", async () => {
    const r = await reviewChange({ before: BEFORE, after: AFTER }, rules);
    expect(r.key).toBe("id");
    expect(r.rows).toEqual({ before: 5, after: 5, added: 1, removed: 1, changed: 4, unchanged: 0, changedPct: "100.0%" });
    expect(r.fields).toEqual([
      { field: "orders", rows: 3, blankToValue: 1, valueToBlank: 1, valueToValue: 1 },
      { field: "status", rows: 1, blankToValue: 0, valueToBlank: 0, valueToValue: 1 },
    ]);
    expect(r.columns).toEqual({ added: [], removed: [] });
  });
  it("passes against the rules file alone, and says what that does not cover", async () => {
    const r = await reviewChange({ before: BEFORE, after: AFTER }, rules);
    expect(r.status).toBe("pass");
    expect(r.summary).toMatch(/allowed, not that each new value is right/);
    expect(r.warnings.join(" ")).toMatch(/No expected was given/);
    expect(r.warnings.join(" ")).toMatch(/1 record in the before file is not in the after file/);
    expect(r.filesWritten).toEqual([]);
  });
  it("never shows a cell value", async () => {
    const text = JSON.stringify(await reviewChange({ before: BEFORE, after: AFTER }, rules));
    expect(text).not.toMatch(/Leeds|York|Bath|"ana"|"ben"/);
  });
});

describe("against the rules file", () => {
  it("fails when a hands_off field changed, and names the records", async () => {
    const after = file(["id,store,owner,status,orders", "S1,Leeds,ana,open,12", "S2,York,di,open,3", "S3,Bath,di,closed,0", "S4,Hull,cy,open,", "S5,Ely,cy,paused,7"]);
    const r = await reviewChange({ before: BEFORE, after }, rules);
    expect(r.status).toBe("fail");
    expect(r.problems).toEqual([{ what: "owner changed on 2 records. The rules file lists it under hands_off: nobody may change it.", count: 2, records: { count: 2, ids: ["S2", "S3"], truncated: false } }]);
  });
  it("fails when a record met a row rule before and breaks it now, not for one already broken", async () => {
    const before = file(["id,status", "A,open", "B,archived", "C,closed"]);
    const after = file(["id,status", "A,deleted", "B,archived", "C,open", "D,gone"]);
    const r = await reviewChange({ before, after }, rules);
    expect(r.rowRules).toEqual([{ name: "status allowed", newlyBroken: 1, newlyMet: 0, brokenInAdded: 1 }]);
    expect(r.problems.map((p) => [p.what, p.records.ids])).toEqual([
      ['1 record met the rule "status allowed" before and breaks it now.', ["A"]],
      ['1 added record breaks the rule "status allowed".', ["D"]],
    ]);
  });
  it("a rule a file can't be judged on is said, not skipped silently", async () => {
    const before = file(["id,store", "A,x"]);
    const after = file(["id,store", "A,y"]);
    const r = await reviewChange({ before, after }, rules);
    expect(r.status).toBe("pass");
    expect(r.warnings.join(" ")).toMatch(/Not judged before and after.*"status allowed"/);
  });
});

describe("against what the work was meant to do", () => {
  const AFTER = file(["id,store,owner,status,orders", "S1,Leeds,ana,closed,12", "S2,York,ben,open,4", "S3,Bath,ana,open,0", "S4,Hull,cy,open,", "S5,Ely,cy,paused,7"]);
  it("passes when only the expected fields changed on the expected rows", async () => {
    const after = file(["id,store,owner,status,orders", "S1,Leeds,ana,closed,12", "S2,York,ben,closed,3", "S3,Bath,ana,closed,0", "S4,Hull,cy,open,", "S5,Ely,cy,paused,7"]);
    const r = await reviewChange({ before: BEFORE, after, expected: { fields: ["status"], where: { definition: "open" }, max_rows: 2 } }, rules);
    expect(r.status).toBe("pass");
    expect(r.summary).toMatch(/nothing changed that was not expected/);
  });
  it("fails on a field nobody asked for, a row outside the ones meant, and too many rows", async () => {
    const r = await reviewChange({ before: BEFORE, after: AFTER, expected: { fields: ["status"], where: { definition: "open" }, max_rows: 1 } }, rules);
    expect(r.status).toBe("fail");
    expect(r.problems.map((p) => [p.what.slice(0, 40), p.records.ids])).toEqual([
      ["orders changed on 1 record, and it is no", ["S2"]],
      ["1 record changed that is outside the row", ["S3"]],
      ["3 records changed; the work was meant to", ["S1", "S2", "S3"]],
    ]);
  });
  it("fails on rows added or removed unless that was meant", async () => {
    const after = file(["id,store,owner,status,orders", "S1,Leeds,ana,open,12", "S2,York,ben,open,3", "S3,Bath,ana,closed,0", "S4,Hull,cy,open,", "S9,Ayr,di,open,1"]);
    const strict = await reviewChange({ before: BEFORE, after, expected: {} }, rules);
    expect(strict.problems.map((p) => p.what)).toEqual(["1 record was added, and this work was not meant to add any.", "1 record is gone, and this work was not meant to remove any."]);
    const meant = await reviewChange({ before: BEFORE, after, expected: { rows_added: true, rows_removed: true } }, rules);
    expect(meant.status).toBe("pass");
  });
});

describe("what it refuses or withholds", () => {
  it("needs a record ID, on both files, unique", async () => {
    await expect(reviewChange({ before: BEFORE, after: BEFORE }, {})).rejects.toThrow(/needs key, or row_id_field/);
    await expect(reviewChange({ before: BEFORE, after: BEFORE, key: "ref" }, {})).rejects.toThrow(/before file has no column called "ref"/);
    const twice = file(["id,store", "A,x", "A,y"]);
    await expect(reviewChange({ before: twice, after: twice, key: "id" }, {})).rejects.toThrow(/1 record ID on more than one row/);
  });
  it("withholds record IDs that look personal unless the person agreed", async () => {
    const before = file(["email,plan", "ana@example.com,Pro", "ben@example.com,Free"]);
    const after = file(["email,plan", "ana@example.com,Team", "ben@example.com,Free"]);
    const r = await reviewChange({ before, after, key: "email", expected: { fields: [] } }, {});
    expect(r.problems[0].records).toMatchObject({ count: 1, ids: [] });
    expect(JSON.stringify(r)).not.toMatch(/ana@example/);
    const shown = await reviewChange({ before, after, key: "email", expected: { fields: [] }, allowPersonalFields: true }, {});
    expect(shown.problems[0].records.ids).toEqual(["ana@example.com"]);
  });
  it("says so when nothing changed", async () => {
    const r = await reviewChange({ before: BEFORE, after: BEFORE }, rules);
    expect(r.rows.changed).toBe(0);
    expect(r.warnings.join(" ")).toMatch(/Nothing changed between the two files/);
  });
  it("refuses an expected it doesn't understand", async () => {
    await expect(reviewChange({ before: BEFORE, after: BEFORE, expected: { only: ["status"] } as any }, rules)).rejects.toThrow(/unknown key only/);
    await expect(reviewChange({ before: BEFORE, after: BEFORE, expected: { fields: ["nope"] } }, rules)).rejects.toThrow(/"nope", which is in neither file/);
  });
});

describe("as a tool", () => {
  it("sift_review_change runs through the registry and writes nothing", async () => {
    const before = readdirSync(dir).length;
    const r = await TOOLS.find((t) => t.name === "sift_review_change")!.run({ before: BEFORE, after: BEFORE, rules: rulesPath }) as any;
    expect(r.status).toBe("pass");
    expect(readdirSync(dir).length).toBe(before);
  });
  it("a rules file with a setting that only steered fixes is refused, with what to do", () => {
    const p = join(dir, "old.json");
    writeFileSync(p, JSON.stringify({ hands_off: ["id"], guardrails: { never_delete_rows: true }, value_maps: {} }));
    expect(() => loadRules(p)).toThrow(/"value_maps", "guardrails"|"guardrails", "value_maps"/);
    expect(() => loadRules(p)).toThrow(/those settings do nothing: remove them.*0\.12\.1/);
  });
});

// The guide at /check-crm-import-landed/ quotes this run; the answer key
// (test-data/ANSWERS.md) holds the same numbers.
describe("the guide's files: a CRM export before and after an import", () => {
  it("3 records changed, phone only, and one record is gone", async () => {
    const root = join(__dirname, "..", "..");
    const r = await reviewChange({
      before: join(root, "test-data", "landed_crm_contacts.csv"),
      after: join(root, "test-data", "landed_crm_reexport.csv"),
      key: "record_id",
      expected: { fields: ["phone"] },
    }, loadRules(join(root, "rules.companies.json")));
    expect(r.rows).toMatchObject({ before: 25, after: 24, added: 0, removed: 1, changed: 3, unchanged: 21 });
    expect(r.fields).toEqual([{ field: "phone", rows: 3, blankToValue: 0, valueToBlank: 0, valueToValue: 3 }]);
    expect(r.status).toBe("fail");
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].records).toMatchObject({ ids: ["CRM-011"] });
    expect(r.summary).toBe("Fail: 3 records changed, 0 added, 1 removed. 1 problem.");
  });
});
