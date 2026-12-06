// Named definitions and proposed rules. The counts on the answer-key files
// are the ones in test-data/ANSWERS.md (534 Paying, 353 Paying but inactive,
// 64 Paying with no recent order): a definition must give the number the
// written-out condition gives, on both engines.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleMessage } from "./mcp";
import { loadRules } from "./rules";
import { conditionId, expandCondition } from "./definitions";
import { describeCondition, describeSetting } from "./describe";
import { approveProposals, listProposals, loadProposals } from "./proposals";
import { checkSource } from "./check";
import { at, RULES_PATH } from "./answerkey.testutil";

const dir = mkdtempSync(join(tmpdir(), "sift-defs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const CRM = at("crm_companies.csv");
const PRODUCT = at("product_accounts.csv");
const base = JSON.parse(readFileSync(RULES_PATH, "utf8"));

const PAYING = { field: "status", op: "eq", value: "Paying" };
const INACTIVE = { field: "last_activity_date", op: "older_than_days", value: 90 };
const STALE = { any: [{ field: "last_order_date", op: "blank" }, { field: "last_order_date", op: "older_than_days", value: 90 }] };

function rulesFile(name: string, extra: Record<string, unknown>): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify({ ...base, ...extra }, null, 2));
  return p;
}
const RULES = rulesFile("rules.json", {
  definitions: {
    paying: { where: PAYING, note: "Status is Paying" },
    inactive: { where: INACTIVE },
    "paying but inactive": { where: { all: [{ definition: "paying" }, { definition: "inactive" }] } },
    stale: { where: STALE },
  },
});

let nextId = 1;
async function call(name: string, args: Record<string, unknown>) {
  const reply = await handleMessage({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }) as {
    result: { content: Array<{ text: string }>; structuredContent?: Record<string, any>; isError: boolean };
  };
  return reply.result;
}
async function ok(name: string, args: Record<string, unknown>) {
  const r = await call(name, args);
  expect(r.isError, r.content[0].text).toBe(false);
  return r.structuredContent!;
}
async function refused(name: string, args: Record<string, unknown>) {
  const r = await call(name, args);
  expect(r.isError).toBe(true);
  return r.content[0].text;
}
/** The same count on both engines, which must agree. */
async function countBoth(args: Record<string, unknown>) {
  const mem = await ok("sift_count", { ...args, engine: "memory" });
  const duck = await ok("sift_count", { ...args, engine: "duckdb" });
  expect(duck.where).toEqual(mem.where);
  return mem.where;
}

describe("a count asked for by name", () => {
  it("gives the number the written-out condition gives: 534 Paying", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, where: { definition: "paying" } });
    expect(w.count).toBe(534);
    expect(w.of).toBe(1200);
    const plain = await countBoth({ file: CRM, rules: RULES_PATH, where: PAYING });
    expect(plain.count).toBe(534);
  });

  it("says which definition it used, with a fingerprint of what it meant", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, where: { definition: "paying" } });
    expect(w.condition).toEqual({ definition: "paying" });
    expect(w.basis).toEqual({ definitions: [{ name: "paying", id: conditionId(PAYING) }], writtenForThisCall: false });
  });

  it("a definition can use other definitions: 353 Paying but inactive", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, where: { definition: "paying but inactive" } });
    expect(w.count).toBe(353);
    expect(w.basis.writtenForThisCall).toBe(false);
    expect(w.basis.definitions[0].id).toBe(conditionId({ all: [PAYING, INACTIVE] }));
  });

  it("a definition mixed with a written condition says so", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, where: { all: [{ definition: "paying" }, INACTIVE] } });
    expect(w.count).toBe(353);
    expect(w.basis.definitions.map((d: any) => d.name)).toEqual(["paying"]);
    expect(w.basis.writtenForThisCall).toBe(true);
    expect(w.basis.note).toMatch(/written for this call/);
  });

  it("a condition written out, when the rules file has definitions, is flagged", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, where: PAYING });
    expect(w.count).toBe(534);
    expect(w.basis.definitions).toEqual([]);
    expect(w.basis.writtenForThisCall).toBe(true);
    expect(w.basis.note).toMatch(/paying, inactive, paying but inactive, stale/);
  });

  it("a rules file with no definitions gives the result it always did", async () => {
    const w = await countBoth({ file: CRM, rules: RULES_PATH, where: PAYING });
    expect(w.basis).toBeUndefined();
    expect(w.condition).toEqual(PAYING);
  });

  it("the same meaning has the same fingerprint however it is typed", () => {
    expect(conditionId({ op: "eq", value: "Paying", field: "status" })).toBe(conditionId(PAYING));
    expect(conditionId({ ...PAYING, value: "paying" })).not.toBe(conditionId(PAYING));
  });
});

describe("the profile lists the definitions there are", () => {
  it("by name, with the note or the condition in plain English", async () => {
    const p = await ok("sift_profile", { file: CRM, rules: RULES });
    expect(p.definitions).toEqual([
      { name: "paying", means: "Status is Paying" },
      { name: "inactive", means: "last_activity_date is more than 90 days ago" },
      { name: "paying but inactive", means: 'meets "paying" and meets "inactive"' },
      { name: "stale", means: "last_order_date is blank or last_order_date is more than 90 days ago" },
    ]);
    expect((await ok("sift_profile", { file: CRM, rules: RULES_PATH })).definitions).toBeUndefined();
  });
});

describe("a name Sift can't use is refused, never counted as zero", () => {
  it("an unknown name lists the ones there are", async () => {
    const msg = await refused("sift_count", { file: CRM, rules: RULES, where: { definition: "payng" } });
    expect(msg).toMatch(/no definition called "payng"/);
    expect(msg).toMatch(/"paying", "inactive"/);
  });

  it("a name with no rules file, or a rules file with none", async () => {
    expect(await refused("sift_count", { file: CRM, where: { definition: "paying" } })).toMatch(/no rules file was given/);
    expect(await refused("sift_count", { file: CRM, rules: RULES_PATH, where: { definition: "paying" } })).toMatch(/has no definitions/);
  });

  it("a definition with something else beside it", async () => {
    expect(await refused("sift_count", { file: CRM, rules: RULES, where: { definition: "paying", op: "eq" } })).toMatch(/by name alone/);
    expect(await refused("sift_count", { file: CRM, rules: RULES, where: { definition: "paying", on: "left" } })).toMatch(/only goes with a definition across two files/);
  });

  it("a column the definition names that the file doesn't have", async () => {
    const only = join(dir, "only-defs.json");
    writeFileSync(only, JSON.stringify({ definitions: { paying: { where: PAYING } } }));
    expect(await refused("sift_count", { file: PRODUCT, rules: only, where: { definition: "paying" } })).toMatch(/no column called status/);
  });
});

describe("the rules file is checked as it loads", () => {
  const bad = (definitions: unknown) => () => loadRules(rulesFile(`bad-${nextId++}.json`, { definitions }));
  it("a definition that leads back to itself", () => {
    expect(bad({ a: { where: { definition: "b" } }, b: { where: { not: { definition: "a" } } } })).toThrow(/never ends/);
    expect(bad({ a: { where: { definition: "a" } } })).toThrow(/a uses a/);
  });
  it("a definition that uses one that isn't there", () => {
    expect(bad({ a: { where: { all: [PAYING, { definition: "gone" }] } } })).toThrow(/"gone", which is not in the file/);
  });
  it("a definition with no where, or a key Sift doesn't know", () => {
    expect(bad({ a: { note: "x" } })).toThrow(/needs a "where"/);
    expect(bad({ a: { where: PAYING, must: PAYING } })).toThrow(/unknown key must/);
    expect(bad([PAYING])).toThrow(/must map each name/);
    expect(bad({ " a": { where: PAYING } })).toThrow(/no space at either end/);
  });
});

describe("names every object already has", () => {
  it("can't be definitions, and are not found in a file that never wrote them", async () => {
    for (const name of ["__proto__", "constructor", "toString"]) {
      const text = `{"definitions": {${JSON.stringify(name)}: {"where": {"field": "status", "op": "blank"}}}}`;
      const path = rulesFile(`reserved-${nextId++}.json`, {});
      writeFileSync(path, text);
      expect(() => loadRules(path)).toThrow(/can't be called/);
      expect(await refused("sift_count", { file: CRM, rules: RULES_PATH, where: { definition: name } })).toMatch(/no definition called|has no definitions/);
    }
    expect(({} as Record<string, unknown>).where).toBeUndefined();
  });
});

describe("definitions across a join", () => {
  const match = (where: unknown, engine: string) => ok("sift_match", {
    left: { file: CRM, key: "customer_id" }, right: { file: PRODUCT, key: "account_id" }, rules: RULES, engine,
    checks: [{ name: "paying, stale", rows: "left", where }],
  });
  const WHERE = { all: [{ definition: "paying", on: "left" }, { definition: "stale", on: "right" }] };

  it("64 Paying with no order in 90 days or ever, by name, on both engines", async () => {
    for (const engine of ["memory", "duckdb"]) {
      const m = await match(WHERE, engine);
      expect(m.checks[0].count).toBe(64);
      expect(m.checks[0].basis.definitions.map((d: any) => d.name)).toEqual(["paying", "stale"]);
      expect(m.checks[0].basis.writtenForThisCall).toBe(false);
    }
  });

  it("a definition across a join must say which file", async () => {
    const msg = await refused("sift_match", {
      left: { file: CRM, key: "customer_id" }, right: { file: PRODUCT, key: "account_id" }, rules: RULES,
      checks: [{ name: "x", rows: "left", where: { definition: "paying" } }],
    });
    expect(msg).toMatch(/needs "on": "left" or "right"/);
  });
});

describe("definitions in rules and fixes", () => {
  it("a row rule written with a definition counts what the written-out rule counts", async () => {
    const named = loadRules(rulesFile("rr-named.json", {
      definitions: { paying: { where: PAYING } },
      row_rules: [{ name: "paying is not inactive", must: { not: { all: [{ definition: "paying" }, INACTIVE] } } }],
      limits: {},
    }));
    const plain = loadRules(rulesFile("rr-plain.json", {
      row_rules: [{ name: "paying is not inactive", must: { not: { all: [PAYING, INACTIVE] } } }],
      limits: {},
    }));
    for (const engine of ["memory", "duckdb"] as const) {
      const a = await checkSource({ file: CRM, engine }, named);
      const b = await checkSource({ file: CRM, engine }, plain);
      expect(a.limits).toEqual(b.limits);
      expect(a.limits[0].count).toBe(353);
    }
  });

  it("set_if on a definition changes the rows the definition counts", async () => {
    const r = await ok("sift_fix_dry_run", {
      file: CRM, fix: "set_if", column: "owner", rules: RULES,
      params: { value: "Review", where: { definition: "paying but inactive" } },
    });
    expect(r.details.conditionMet).toBe(353);
  });
});

describe("proposed definitions", () => {
  const proposalsFile = (name: string, body: Record<string, unknown>) => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify({ kind: "sift-proposals", ...body }, null, 2));
    return p;
  };
  const PROPOSALS = proposalsFile("proposals.json", {
    definitions: {
      cancelled: { where: { field: "status", op: "eq", value: "Cancelled" }, note: "Status is Cancelled", source: "the team glossary" },
      "paying, recent activity": { where: { all: [{ definition: "paying" }, { not: INACTIVE }] } },
    },
    row_rules: [{ name: "has an owner", must: { field: "owner", op: "not_blank" } }],
    settings: { key_fields: ["customer_id", "email"], hands_off: ["record_id"] },
  });

  it("a proposed definition can be tried, and the result is marked unapproved", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, proposals: PROPOSALS, where: { proposed: "cancelled" } });
    const plain = await countBoth({ file: CRM, rules: RULES_PATH, where: { field: "status", op: "eq", value: "Cancelled" } });
    expect(w.count).toBe(plain.count);
    expect(w.basis.definitions).toEqual([{ name: "cancelled", id: conditionId({ field: "status", op: "eq", value: "Cancelled" }), unapproved: true }]);
    expect(w.basis.note).toMatch(/nobody has approved yet/);
  });

  it("a proposal may build on an approved definition", async () => {
    const w = await countBoth({ file: CRM, rules: RULES, proposals: PROPOSALS, where: { proposed: "paying, recent activity" } });
    expect(w.count).toBe(534 - 353);
  });

  it("a proposal is never read as an approved definition", async () => {
    expect(await refused("sift_count", { file: CRM, rules: RULES, proposals: PROPOSALS, where: { definition: "cancelled" } })).toMatch(/no definition called "cancelled"/);
    expect(await refused("sift_count", { file: CRM, rules: RULES, where: { proposed: "cancelled" } })).toMatch(/needs proposals/);
    expect(await refused("sift_count", { file: CRM, rules: RULES, proposals: PROPOSALS })).toMatch(/proposals goes with where/);
  });

  it("a file that is not a proposals file is refused", () => {
    expect(() => loadProposals(RULES)).toThrow(/not a Sift proposals file/);
    expect(() => loadProposals(proposalsFile("p-bad1.json", { limits: {} }))).toThrow(/unknown key limits/);
    expect(() => loadProposals(proposalsFile("p-bad2.json", { settings: { mappings: {} } }))).toThrow(/not a setting a proposal can carry/);
    expect(() => loadProposals(proposalsFile("p-bad3.json", { definitions: { x: { where: { definition: "nope" } } } }))).toThrow(/"nope"/);
  });

  it("each proposal reads as plain English, compared with the rules file", () => {
    const rules = loadRules(RULES);
    const items = listProposals(loadProposals(PROPOSALS, Object.keys(rules.definitions!)), rules);
    expect(items.map((i) => [i.ref, i.status])).toEqual([
      ["definition:cancelled", "new"],
      ["definition:paying, recent activity", "new"],
      ["rule:has an owner", "new"],
      ["setting:key_fields", "changes"],
      ["setting:hands_off", "changes"],
    ]);
    expect(items[0].text).toBe('"cancelled" means: status is "Cancelled".');
    expect(items[0].source).toBe("the team glossary");
    expect(items[1].text).toBe('"paying, recent activity" means: meets "paying" and not (last_activity_date is more than 90 days ago).');
    expect(items[2].text).toBe("Every row must have: owner is filled in.");
    expect(items[3].text).toBe("Must not be blank: customer_id, email.");
    expect(items[3].was).toBe("Must not be blank: customer_id, owner, status, email.");
  });

  it("approving moves a proposal into the rules file and out of the proposals file", () => {
    const rulesPath = rulesFile("approve-rules.json", { definitions: { paying: { where: PAYING } } });
    const props = proposalsFile("approve-props.json", JSON.parse(readFileSync(PROPOSALS, "utf8")));
    const r = approveProposals(rulesPath, props, ["definition:cancelled", "rule:has an owner", "setting:hands_off"], "2026-12-05");
    expect(r.approved).toEqual(["definition:cancelled", "rule:has an owner", "setting:hands_off"]);
    expect(r.remaining).toBe(2);
    const rules = loadRules(rulesPath);
    expect(rules.definitions!.cancelled).toEqual({ where: { field: "status", op: "eq", value: "Cancelled" }, note: "Status is Cancelled", source: "the team glossary", approved: "2026-12-05" });
    expect(rules.row_rules).toEqual([{ name: "has an owner", must: { field: "owner", op: "not_blank" } }]);
    expect(rules.hands_off).toEqual(["record_id"]);
    expect(rules.key_fields).toEqual(base.key_fields); // not approved, so unchanged
    const left = JSON.parse(readFileSync(props, "utf8"));
    expect(Object.keys(left.definitions)).toEqual(["paying, recent activity"]);
    expect(left.row_rules).toBeUndefined();
    expect(left.settings).toEqual({ key_fields: ["customer_id", "email"] });
  });

  it("an approval that would break the rules file writes nothing", () => {
    const rulesPath = rulesFile("approve-broken.json", {});
    const props = proposalsFile("approve-broken-props.json", { definitions: { "paying, recent activity": { where: { definition: "paying" } } } });
    const before = [readFileSync(rulesPath, "utf8"), readFileSync(props, "utf8")];
    // "paying" is not in this rules file, so the proposal has nothing to build on.
    expect(() => approveProposals(rulesPath, props, ["definition:paying, recent activity"], "2026-12-05")).toThrow(/"paying"/);
    expect([readFileSync(rulesPath, "utf8"), readFileSync(props, "utf8")]).toEqual(before);
    expect(() => approveProposals(RULES, PROPOSALS, ["definition:nope"], "2026-12-05")).toThrow(/has no definition:nope/);
  });
});

describe("conditions in plain English", () => {
  it("each kind of test", () => {
    const say = describeCondition;
    expect(say({ field: "stage", op: "in", value: ["Won", "Lost"] })).toBe('stage is one of "Won", "Lost"');
    expect(say({ field: "value", op: "gt", value: 0 })).toBe("value is more than 0");
    expect(say({ field: "close_date", op: "blank" })).toBe("close_date is blank");
    expect(say({ field: "last_order_date", op: "within_days", value: 90 })).toBe("last_order_date is in the last 90 days");
    expect(say({ field: "renewal", op: "due_within_days", value: 1 })).toBe("renewal is in the next 1 day");
    expect(say({ days_between: ["signup_date", "first_order_date"], op: "lte", value: 30 })).toBe("first_order_date is at most 30 days after signup_date");
    expect(say({ any: [{ field: "a", op: "blank" }, { all: [{ field: "b", op: "eq", value: 1 }, { field: "c", op: "neq", value: "x" }] }] }))
      .toBe('a is blank or (b is 1 and c is not "x")');
    expect(say({ definition: "stale", on: "right" })).toBe('meets "stale" in the right file');
    expect(say({ field: "left.status", op: "eq", value: "Paying" })).toBe('status (left file) is "Paying"');
  });
  it("settings", () => {
    expect(describeSetting("duplicates", { match_on: ["email"], normalise: ["trim", "lowercase"] })).toBe("Two rows are duplicates when they share email, after trim and lowercase.");
    expect(describeSetting("guardrails", { stop_if_share_of_rows_changed_over: 0.2 })).toBe("A fix stops if it would change more than 20% of rows.");
    expect(describeSetting("limits", { duplicates: 0.01, missing: { email: 0.02 } })).toBe("A check fails over these limits: duplicates at most 1%; email blank at most 2%.");
  });
  it("expanding leaves a condition with no definitions exactly as it was", () => {
    const e = expandCondition(PAYING, {}, "single");
    expect(e.condition).toEqual(PAYING);
    expect(e.basis).toEqual({ definitions: [], writtenForThisCall: true });
  });
});
