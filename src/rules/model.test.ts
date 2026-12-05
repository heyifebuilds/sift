// The rules page's logic. Its counts must equal the agent tool's on the same
// file, because a person approves a rule on the page's number and the agent
// is then held to the tool's.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { countTable } from "../agent/count";
import type { Condition } from "../agent/conditions";
import { conditionId } from "../agent/definitions";
import { loadRules } from "../agent/rules";
import type { Proposals } from "../agent/proposalscore";
import type { Rules } from "../agent/types";
import { parseFile } from "../lib/parse";
import type { Dataset } from "../lib/types";
import {
  buildRows, byColumn, bySurprise, countRows, fromSimple, isCount, isPending, nameProblem, otherSettings, proposeCondition,
  readJsonFile, readProposals, save, search, toSimple, type Count, type Loaded,
} from "./model";

const at = (name: string) => fileURLToPath(new URL(`../../test-data/${name}`, import.meta.url));
const CRM = at("crm_companies.csv");
const AS_OF = "2026-11-01";

/** The file as the browser reads it: through the site's own parseFile. */
async function browserRead(path: string): Promise<Dataset> {
  const out = await parseFile(new File([readFileSync(path)], path.split("/").pop()!));
  if (!out.ok) throw new Error(out.error);
  return out.dataset;
}

const ACTIVE: Condition = { field: "stage", op: "eq", value: "Active" };
const QUIET: Condition = { field: "last_activity_date", op: "older_than_days", value: 90 };

const RULES: Rules = {
  as_of: AS_OF,
  row_id_field: "record_id",
  allowed_stages: ["New", "Active", "Sleeping", "Lost"],
  definitions: {
    active: { where: ACTIVE, note: "Stage is Active", approved: "2026-12-01" },
    lost: { where: { field: "stage", op: "eq", value: "Lost" } },
  },
  row_rules: [{ name: "has a stage", must: { field: "stage", op: "not_blank" } }],
  value_maps: { stages: { won: "Active" } },
};

const PROPOSALS: Proposals = {
  kind: "sift-proposals",
  definitions: {
    "active and quiet": { where: { all: [{ definition: "active" }, QUIET] }, source: "the team glossary" },
    new: { where: { field: "created_date", op: "within_days", value: 30 }, note: "Created in the last 30 days" },
    lost: { where: { field: "stage", op: "in", value: ["Lost", "Churned?"] } },
    active: { where: ACTIVE },
  },
  row_rules: [{ name: "has an owner", must: { field: "owner", op: "not_blank" } }],
  settings: { key_fields: ["customer_id", "owner"], allowed_stages: ["New", "Active", "Sleeping", "Lost"] },
};

const loaded = async (over: Partial<Loaded> = {}): Promise<Loaded> => ({
  rules: structuredClone(RULES), proposals: structuredClone(PROPOSALS), data: await browserRead(CRM), asOf: AS_OF, ...over,
});
const num = (c: unknown) => (c as Count).count;

describe("the page counts what the agent tool counts", () => {
  const CONDITIONS: Condition[] = [
    ACTIVE,
    { all: [ACTIVE, QUIET] },
    { not: { field: "owner", op: "not_blank" } },
    { field: "stage", op: "in", value: ["Lost", "Churned?"] },
    { field: "created_date", op: "within_days", value: 30 },
    { any: [{ field: "stage", op: "blank" }, { field: "email", op: "blank" }] },
    { days_between: ["created_date", "last_activity_date"], op: "gt", value: 365 },
    { field: "stage", op: "neq", value: "active" },
  ];
  it("on the CRM answer-key file, condition by condition", async () => {
    const ds = await browserRead(CRM);
    for (const where of CONDITIONS) {
      const tool = (await countTable(CRM, {}, { where, asOf: AS_OF, missing: [], invalid: [], duplicates: { fields: [] } })).where!;
      const page = countRows(ds, where, AS_OF) as Count;
      expect({ where, count: page.count, of: page.of, pct: page.pct }).toEqual({ where, count: tool.count, of: tool.of, pct: tool.sharePct });
    }
  });
  it("on a file with pounds, commas and awkward dates", async () => {
    const path = at("deals_pipeline.csv");
    const ds = await browserRead(path);
    const number = ds.columns.find((c) => /value|amount/i.test(c))!;
    const where: Condition = { field: number, op: "gt", value: 1000 };
    const tool = (await countTable(path, {}, { where, missing: [], invalid: [], duplicates: { fields: [] } })).where!;
    expect(num(countRows(ds, where, null))).toBe(tool.count);
  });
  it("gives the answer-key numbers", async () => {
    const ds = await browserRead(CRM);
    expect(num(countRows(ds, ACTIVE, null))).toBe(534);
    expect(num(countRows(ds, { all: [ACTIVE, QUIET] }, AS_OF))).toBe(353);
  });
  it("says why there is no number, and never returns zero for a mistake", async () => {
    const ds = await browserRead(CRM);
    expect(countRows(ds, { field: "stagee", op: "eq", value: "Active" }, null)).toMatchObject({ why: "error", message: expect.stringMatching(/no column called stagee/) });
    expect(countRows(ds, QUIET, null)).toMatchObject({ why: "needs_date" });
  });
  it("notes values that only match when capitals are ignored", async () => {
    const ds: Dataset = { columns: ["stage"], rows: [["Active"], ["active"], [" Active"], ["Lost"]] };
    const c = countRows(ds, ACTIVE, null) as Count;
    expect(c.count).toBe(1);
    expect(c.notes).toEqual(["2 values in stage match only when capitals or spaces are ignored, so they are not counted."]);
  });
});

describe("rows: the rules file against what is proposed", () => {
  it("lists every rule once, with its status", async () => {
    const rows = buildRows(await loaded());
    expect(rows.map((r) => [r.ref, r.status])).toEqual([
      ["definition:active and quiet", "new"],
      ["definition:new", "new"],
      ["definition:lost", "changes"],
      ["definition:active", "approved"], // proposed exactly as approved: nothing to decide
      ["rule:has an owner", "new"],
      ["rule:has a stage", "approved"],
      ["setting:key_fields", "new"],
      ["setting:allowed_stages", "approved"],
      ["setting:as_of", "approved"],
      ["setting:row_id_field", "approved"],
    ]);
  });
  it("counts each side on the file", async () => {
    const rows = Object.fromEntries(buildRows(await loaded()).map((r) => [r.ref, r]));
    expect(num(rows["definition:active"].now!.count)).toBe(534);
    expect(num(rows["definition:active and quiet"].next!.count)).toBe(353);
    expect(num(rows["definition:lost"].now!.count)).toBe(165);
    expect(num(rows["definition:lost"].next!.count)).toBe(168);
    expect(rows["definition:lost"].moved).toBeCloseTo(3 / 1200);
    expect(num(rows["rule:has an owner"].next!.count)).toBe(45); // rows that break it
    expect(num(rows["rule:has a stage"].now!.count)).toBe(9);
    expect(num(rows["setting:allowed_stages"].now!.count)).toBe(9);
    expect(rows["definition:active"].approvedOn).toBe("2026-12-01");
    expect(rows["definition:active and quiet"].next!.text).toBe('meets "active" and last_activity_date is more than 90 days ago');
  });
  it("a proposal that builds on a proposed change is counted with that change", async () => {
    const l = await loaded();
    l.proposals.definitions!["not lost"] = { where: { not: { definition: "lost" } } };
    const row = buildRows(l).find((r) => r.ref === "definition:not lost")!;
    expect(num(row.next!.count)).toBe(1200 - 168);
  });
  it("without a data file or a date, says so on the row", async () => {
    const none = buildRows(await loaded({ data: null }));
    expect(none.find((r) => r.ref === "definition:new")!.next!.count).toMatchObject({ why: "no_file" });
    const noDate = buildRows(await loaded({ asOf: null }));
    expect(noDate.find((r) => r.ref === "definition:new")!.next!.count).toMatchObject({ why: "needs_date" });
    expect(isCount(noDate.find((r) => r.ref === "definition:lost")!.next!.count)).toBe(true);
  });
  it("a definition on a column the file doesn't have gets a message, not a zero", async () => {
    const l = await loaded();
    l.proposals.definitions!.big = { where: { field: "revenue", op: "gt", value: 5 } };
    expect(buildRows(l).find((r) => r.ref === "definition:big")!.next!.count).toMatchObject({ why: "error", message: expect.stringMatching(/no column called revenue/) });
  });
  it("groups by the column tested", async () => {
    const groups = byColumn(buildRows(await loaded()));
    expect(groups.map((g) => [g.group, g.rows.length])).toEqual([["stage", 3], ["created_date", 1], ["owner", 1], ["Several columns", 1], ["Settings", 4]]);
  });
  it("puts the biggest move first among what is waiting", async () => {
    const l = await loaded();
    l.proposals.definitions!.active = { where: { field: "stage", op: "in", value: ["Active", "New"] } };
    const order = bySurprise(buildRows(l).filter(isPending)).map((r) => r.ref);
    expect(order.slice(0, 2)).toEqual(["definition:active", "definition:lost"]);
    expect(order.slice(2)).toEqual(["definition:active and quiet", "definition:new", "rule:has an owner", "setting:key_fields"]);
  });
  it("finds rows by name, wording, note or source", async () => {
    const rows = buildRows(await loaded());
    expect(search(rows, "glossary").map((r) => r.name)).toEqual(["active and quiet"]);
    expect(search(rows, "CHURNED").map((r) => r.name)).toEqual(["lost"]);
    expect(search(rows, "  ").length).toBe(rows.length);
  });
  it("names the settings it has no words for, and keeps them", async () => {
    expect(otherSettings(RULES)).toEqual(["value_maps"]);
  });
});

describe("the editor", () => {
  it("round-trips the common shapes", () => {
    for (const c of [
      ACTIVE,
      { field: "value", op: "eq", value: 0 },
      { field: "owner", op: "blank" },
      { all: [ACTIVE, QUIET] },
      { any: [{ field: "stage", op: "in", value: ["Lost", "Churned?"] }, { field: "score", op: "not_in", value: [1, 2] }] },
    ]) expect(fromSimple(toSimple(c)!)).toEqual(c);
  });
  it("leaves anything more involved to be edited as written", () => {
    expect(toSimple({ not: ACTIVE })).toBeNull();
    expect(toSimple({ all: [ACTIVE, { any: [QUIET, ACTIVE] }] })).toBeNull();
    expect(toSimple({ definition: "active" })).toBeNull();
    expect(toSimple({ days_between: ["a", "b"], op: "gt", value: 3 })).toBeNull();
  });
  it("a value typed fresh is text; one that was a number stays a number", () => {
    expect(fromSimple({ join: "all", tests: [{ field: "stage", op: "eq", text: "7" }] })).toEqual({ field: "stage", op: "eq", value: "7" });
    expect(fromSimple({ join: "all", tests: [{ field: "n", op: "eq", text: "7", was: 3 }] })).toEqual({ field: "n", op: "eq", value: 7 });
  });
  it("says what is missing", () => {
    expect(() => fromSimple({ join: "all", tests: [{ field: "", op: "eq", text: "x" }] })).toThrow("Pick a column.");
    expect(() => fromSimple({ join: "all", tests: [{ field: "a", op: "gt", text: "lots" }] })).toThrow('"is more than" needs a number.');
    expect(() => fromSimple({ join: "any", tests: [ { field: "a", op: "blank", text: "" }, { field: "a", op: "in", text: " , " }] })).toThrow("Test 2: list the values");
  });
  it("an edit becomes a proposal that still needs approving", async () => {
    const l = await loaded();
    const p = proposeCondition(l, "definition:new", { field: "stage", op: "eq", value: "New" });
    const row = buildRows({ ...l, proposals: p }).find((r) => r.ref === "definition:new")!;
    expect(row.status).toBe("new");
    expect(num(row.next!.count)).toBe(306);
    expect(row.source).toBe("Edited on the rules page");
    expect(row.note).toBeUndefined(); // the agent's note described the old meaning
  });
  it("editing an approved definition proposes a change to it", async () => {
    const l = await loaded();
    const p = proposeCondition(l, "definition:active", { field: "stage", op: "in", value: ["Active", "New"] });
    const row = buildRows({ ...l, proposals: p }).find((r) => r.ref === "definition:active")!;
    expect([row.status, num(row.now!.count), num(row.next!.count)]).toEqual(["changes", 534, 840]);
  });
  it("refuses an edit that would not load", async () => {
    const l = await loaded();
    expect(() => proposeCondition(l, "definition:new", { definition: "nope" })).toThrow(/"nope"/);
    expect(() => proposeCondition(l, "definition:active", { definition: "active and quiet" })).toThrow(/never ends/);
  });
  it("checks a new name", async () => {
    const rows = buildRows(await loaded());
    expect(nameProblem("", "definition", rows)).toBe("Give it a name.");
    expect(nameProblem("active", "definition", rows)).toMatch(/already a definition/);
    expect(nameProblem("active", "rule", rows)).toBeNull();
  });
});

describe("saving", () => {
  it("moves approved into the rules file, drops rejected, leaves the rest waiting", async () => {
    const l = await loaded();
    const out = save(l, { "definition:lost": "yes", "definition:new": "no", "setting:key_fields": "yes" }, "2026-12-05");
    expect(out.approved).toEqual(["definition:lost", "setting:key_fields"]);
    expect(out.rules.definitions!.lost).toEqual({ where: { field: "stage", op: "in", value: ["Lost", "Churned?"] }, approved: "2026-12-05" });
    expect(out.rules.key_fields).toEqual(["customer_id", "owner"]);
    expect(Object.keys(out.proposals.definitions!)).toEqual(["active and quiet", "active"]);
    expect(out.proposals.settings).toEqual({ allowed_stages: ["New", "Active", "Sleeping", "Lost"] });
    expect(out.proposals.row_rules).toHaveLength(1);
    // The rest of the rules file is as it was, settings the page has no words for included.
    expect(out.rules.value_maps).toEqual(RULES.value_maps);
    expect(out.rules.definitions!.active).toEqual(RULES.definitions!.active);
    expect(JSON.parse(out.rulesText)).toEqual(out.rules);
    expect(out.rulesText.endsWith("}\n")).toBe(true);
    // Nothing passed in was changed.
    expect(l.rules).toEqual(RULES);
    expect(l.proposals).toEqual(PROPOSALS);
  });
  it("the saved rules file loads in the agent tool and counts the same", async () => {
    const l = await loaded();
    const out = save(l, { "definition:active and quiet": "yes", "definition:lost": "yes" }, "2026-12-05");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = `${mkdtempSync(`${tmpdir()}/sift-rules-page-`)}/rules.json`;
    writeFileSync(path, out.rulesText);
    const rules = loadRules(path);
    const { expandCondition } = await import("../agent/definitions");
    const x = expandCondition({ definition: "active and quiet" }, rules, "single");
    const tool = (await countTable(CRM, rules, { where: x.condition, missing: [], invalid: [], duplicates: { fields: [] } })).where!;
    expect(tool.count).toBe(353);
    expect(x.basis.definitions[0].id).toBe(conditionId({ all: [ACTIVE, QUIET] }));
  });
  it("a row rule keeps the definition it names, as written", async () => {
    const l = await loaded();
    l.proposals.row_rules!.push({ name: "live ones have an owner", must: { any: [{ not: { definition: "active" } }, { field: "owner", op: "not_blank" }] } as unknown as Condition });
    const out = save(l, { "rule:live ones have an owner": "yes" }, "2026-12-05");
    expect(JSON.stringify(out.rules.row_rules)).toContain('{"definition":"active"}');
  });
  it("approving something that leans on an unapproved definition is refused, and nothing changes", async () => {
    const l = await loaded();
    l.proposals.definitions!.keen = { where: { definition: "new" } };
    expect(() => save(l, { "definition:keen": "yes" }, "2026-12-05")).toThrow(/"new"/);
    expect(save(l, { "definition:keen": "yes", "definition:new": "yes" }, "2026-12-05").approved).toHaveLength(2);
  });
  it("ignores a decision on something that is not waiting", async () => {
    const out = save(await loaded(), { "definition:active": "no", "setting:nope": "yes" }, "2026-12-05");
    expect([out.approved, out.rejected]).toEqual([[], []]);
    expect(out.rules.definitions!.active).toBeDefined();
  });
});

describe("opening files", () => {
  it("tells a rules file from a proposals file by its contents", () => {
    expect(readJsonFile(JSON.stringify(RULES), "a.json").is).toBe("rules");
    expect(readJsonFile(JSON.stringify(PROPOSALS), "b.json").is).toBe("proposals");
    expect(readJsonFile("id,name\n1,a", "data.csv").is).toBe("not_json");
    expect(() => readJsonFile("{", "rules.json")).toThrow("rules.json is not valid JSON.");
    expect(() => readJsonFile('{"kind":"sift-result"}', "ledger.json")).toThrow(/ledger/);
  });
  it("keeps the rules as written, so a row rule's definition is not swapped out on save", () => {
    const rules = { definitions: { active: { where: ACTIVE } }, row_rules: [{ name: "r", must: { definition: "active" } }] };
    const opened = readJsonFile(JSON.stringify(rules), "rules.json");
    expect(opened.is === "rules" && opened.rules.row_rules![0].must).toEqual({ definition: "active" });
  });
  it("runs the tool's own checks on both files", () => {
    expect(() => readJsonFile('{"as_of":"tomorrow"}', "rules.json")).toThrow(/as_of/);
    expect(() => readProposals({ kind: "sift-proposals", definitions: { a: { where: { definition: "zzz" } } } }, "p.json", RULES)).toThrow(/"zzz"/);
    expect(() => readProposals({ kind: "sift-proposals", extras: 1 }, "p.json", RULES)).toThrow(/unknown key extras/);
  });
});
