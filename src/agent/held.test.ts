// The team's definitions, held: a definition can carry its approved query,
// the hook recognises that query when the agent runs it, and the agent is
// told the approved terms when a session starts. All data here is made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvedQuery, expandCondition, normaliseQuery, queryId, validateDefinitions } from "./definitions";
import { checkSources, compareVersions, judgeQuery, listDefinitions } from "./held";
import { checkHookConfig, runHook, sessionBrief, type HookConfig } from "./hook";
import { listProposals, mergeApproved, type Proposals } from "./proposalscore";
import { review } from "./review";
import { init } from "./setup";
import { TOOLS } from "./tools";
import type { Rules } from "./types";

const root = mkdtempSync(join(tmpdir(), "sift-held-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const folder = () => { const d = join(root, `p${++n}`); mkdirSync(d); return d; };

const ACTIVATED = "SELECT store_id\nFROM orders\nWHERE placed_at >= signup_at\nGROUP BY store_id\nHAVING COUNT(*) >= 3";
const RULES: Rules = {
  definitions: {
    paying: { where: { field: "plan", op: "in", value: ["Pro", "Team"] }, source: "Glossary: Plans", wording: "A paying store is on Pro or Team.", approved: "2026-12-01" },
    activated: { query: ACTIVATED, note: "Three orders after sign-up.", source: "Saved question: Activated stores", approved: "2026-12-02" },
    drafted: { query: "select 1 from drafts" },
  },
};
function project(rules: Rules = RULES): string {
  const dir = folder();
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  writeFileSync(join(dir, "stores.csv"), [
    "id,plan,orders,last_order",
    "1,Pro,5,2026-11-30", "2,Team,0,2026-06-01", "3,Free,9,2026-12-01", "4,Pro,2,2026-10-15", "5,Free,0,", "6,Team,4,2026-11-02",
  ].join("\n") + "\n");
  return dir;
}
const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe("a query's fingerprint", () => {
  it("is the same however the query is spaced, cased or commented", () => {
    const a = queryId(ACTIVATED);
    expect(queryId("select store_id from orders where placed_at >= signup_at group by store_id having count(*) >= 3;")).toBe(a);
    expect(queryId(`-- activated stores\n${ACTIVATED}  /* three orders */ ;  `)).toBe(a);
  });

  it("changes when the query does", () => {
    expect(queryId(ACTIVATED.replace(">= 3", ">= 2"))).not.toBe(queryId(ACTIVATED));
  });

  it("keeps quoted text exactly: capitals and spaces inside quotes matter", () => {
    expect(queryId("select * from t where plan = 'Pro'")).not.toBe(queryId("select * from t where plan = 'pro'"));
    expect(queryId("select * from t where name = 'A  B'")).not.toBe(queryId("select * from t where name = 'A B'"));
    expect(normaliseQuery("SELECT 'it''s -- not a comment'  FROM  T")).toBe("select 'it''s -- not a comment' from t");
  });
});

describe("a definition with a query", () => {
  it("is valid with a query and no condition, and needs one of the two", () => {
    expect(() => validateDefinitions({ activated: { query: ACTIVATED } })).not.toThrow();
    expect(() => validateDefinitions({ activated: { note: "no meaning" } })).toThrow(/needs a "where" condition .* or "query"/);
    expect(() => validateDefinitions({ activated: { query: "  -- nothing\n" } })).toThrow(/query must be the query's text/);
    expect(() => validateDefinitions({ activated: { query: ACTIVATED, source_read: "last week" } })).toThrow(/source_read must be a date/);
  });

  it("can't be counted on a file, and says what to do instead", () => {
    expect(() => expandCondition({ definition: "activated" }, RULES, "single")).toThrow(/computed by a query.*sift_definitions gives the text/);
  });

  it("only an approved one is recognised", () => {
    expect(approvedQuery(RULES, ACTIVATED.toLowerCase())).toEqual({ name: "activated", approved: "2026-12-02" });
    expect(approvedQuery(RULES, "select 1 from drafts")).toBeNull();
  });

  it("is shown in full for approval, and dated when approved", () => {
    const p: Proposals = { kind: "sift-proposals", definitions: { activated: { query: ACTIVATED, source: "Saved question" } } };
    const [item] = listProposals(p, {});
    expect(item.text).toBe(`"activated" is computed by this query: ${ACTIVATED.replace(/\s+/g, " ")}.`);
    const { rules } = mergeApproved({}, p, ["definition:activated"], "2026-12-09");
    expect(rules.definitions!.activated).toEqual({ query: ACTIVATED, source: "Saved question", approved: "2026-12-09" });
  });

  it("a proposal that changes only the query is a change; one that only respaces it is not", () => {
    const now: Rules = { definitions: { activated: { query: ACTIVATED, approved: "2026-12-02" } } };
    const changed = listProposals({ kind: "sift-proposals", definitions: { activated: { query: ACTIVATED.replace(">= 3", ">= 5") } } }, now)[0];
    expect(changed.status).toBe("changes");
    expect(changed.was).toMatch(/>= 3/);
    const respaced = listProposals({ kind: "sift-proposals", definitions: { activated: { query: ACTIVATED.replace(/\n/g, "   ") } } }, now)[0];
    expect(respaced.status).toBe("same");
  });

  it("review says why it has no count", async () => {
    const dir = project({});
    writeFileSync(join(dir, "p.json"), JSON.stringify({ kind: "sift-proposals", definitions: { activated: { query: ACTIVATED } } }));
    const r = await review(join(dir, "p.json"), join(dir, "rules.json"), join(dir, "stores.csv"));
    expect(r.items[0].count).toBeUndefined();
    expect(r.items[0].countNote).toMatch(/computed by a query, which Sift never runs/);
  });
});

describe("sift_definitions", () => {
  it("lists every definition with its source, approval and query", async () => {
    const dir = project();
    const r = await tool("sift_definitions").run({ rules: join(dir, "rules.json") }) as any;
    expect(r.definitions.map((d: any) => d.name)).toEqual(["paying", "activated", "drafted"]);
    expect(r.definitions[0]).toMatchObject({ meaning: expect.stringContaining("plan"), approved: "2026-12-01", source: "Glossary: Plans" });
    expect(r.definitions[0].id).toMatch(/^[0-9a-f]{12}$/);
    expect(r.definitions[1]).toMatchObject({ meaning: "computed by its approved query", query: ACTIVATED, queryId: queryId(ACTIVATED) });
    expect(r.definitions[2].unapproved).toBe(true);
    expect(r.note).toMatch(/unapproved has no approval date/);
  });

  it("says whether a query is an approved one, and never calls another query wrong", () => {
    expect(judgeQuery(RULES, ACTIVATED + ";")).toMatchObject({ verdict: "approved", definition: "activated", approved: "2026-12-02" });
    const other = judgeQuery(RULES, "select store_id from orders group by 1 having count(*) > 2");
    expect(other.verdict).toBe("not_approved");
    expect(other.definition).toBeUndefined();
    expect(other.note).toMatch(/not the approved query for any definition.*"activated"/);
    expect(other.note).not.toMatch(/wrong|"drafted"/);
  });

  it("counts each version of a term on one file, and the rows each pair disagrees on", async () => {
    const dir = project();
    const r = await compareVersions(join(dir, "stores.csv"), {}, [
      { label: "Glossary", where: { field: "orders", op: "gte", value: 3 } },
      { label: "Dashboard", where: { field: "last_order", op: "within_days", value: 60 } },
      { label: "Sales deck", where: { field: "orders", op: "gt", value: 2 } },
    ], "2026-12-09");
    expect(r.versions.map((v) => [v.label, v.count, v.of])).toEqual([["Glossary", 3, 6], ["Dashboard", 4, 6], ["Sales deck", 3, 6]]);
    expect(r.gaps).toEqual([
      { a: "Glossary", b: "Dashboard", onlyA: 0, onlyB: 1, both: 3 },
      { a: "Glossary", b: "Sales deck", onlyA: 0, onlyB: 0, both: 3 },
      { a: "Dashboard", b: "Sales deck", onlyA: 1, onlyB: 0, both: 3 },
    ]);
    expect(r.agree).toBe(false);
    expect(r.note).toMatch(/let them pick one/);
  });

  it("versions need two, with labels that differ", async () => {
    const dir = project();
    const one = { label: "A", where: { field: "orders", op: "gte", value: 3 } };
    await expect(compareVersions(join(dir, "stores.csv"), {}, [one])).rejects.toThrow(/two or more/);
    await expect(compareVersions(join(dir, "stores.csv"), {}, [one, one])).rejects.toThrow(/used twice/);
  });

  it("says when a source's wording changed since approval", () => {
    const r = checkSources(RULES, [
      { definition: "paying", wording: "a paying store is  on Pro or Team." },
      { definition: "activated", wording: "Three orders." },
      { definition: "churned", wording: "Gone." },
    ]);
    expect(r.map((x) => x.status)).toEqual(["same", "nothing_to_compare", "no_such_definition"]);
    const changed = checkSources(RULES, [{ definition: "paying", wording: "A paying store is on Pro, Team or Enterprise." }])[0];
    expect(changed).toMatchObject({ status: "changed", approvedWording: "A paying store is on Pro or Team." });
    expect(changed.note).toMatch(/still stands until a person changes it/);
  });

  it("asks one thing per call, and needs definitions to judge against", async () => {
    const dir = project();
    const run = tool("sift_definitions").run;
    expect(() => run({ rules: join(dir, "rules.json"), query: "select 1", sources: [{ definition: "paying", wording: "x" }] })).toThrow(/one thing per call/);
    expect(() => run({ query: "select 1" })).toThrow(/No rules file was given/);
    expect(() => run({ rules: join(dir, "rules.json"), file: join(dir, "stores.csv") })).toThrow(/file and versions go together/);
  });

  it("the list never holds a row of data", () => {
    expect(JSON.stringify(listDefinitions(RULES))).not.toMatch(/Leeds|2026-11-30/);
  });
});

describe("the hook holds the agent to them", () => {
  const SQL = "mcp__9f8e7d6c-1111__execute_sql";
  const config = (extra: Partial<HookConfig> = {}): HookConfig => ({
    definitions: "rules.json",
    tools: [{ match: "mcp__.*__execute_sql", query: "sql", query_log: ".sift/queries.jsonl" }],
    ...extra,
  });
  const ran = (sql: unknown) => ({ hook_event_name: "PostToolUse", tool_name: SQL, tool_input: { sql }, tool_response: [{ type: "text", text: JSON.stringify([{ store_id: 1 }, { store_id: 6 }]) }] });
  const context = (o: { output?: Record<string, any> }) => String(o.output?.hookSpecificOutput?.additionalContext ?? "");

  it("tells the agent the approved terms when a session starts, and nothing else", async () => {
    const dir = project();
    const o = await runHook({ hook_event_name: "SessionStart" }, config(), dir);
    expect(o.output!.hookSpecificOutput).toMatchObject({ hookEventName: "SessionStart" });
    const text = context(o);
    expect(text).toMatch(/^Approved terms, held by Sift: /);
    expect(text).toMatch(/paying/);
    expect(text).toMatch(/activated/);
    expect(text).toMatch(/call sift_definitions for the approved version/);
    expect(text.split("\n")).toHaveLength(1);
    expect(text).not.toMatch(/drafted|SELECT|select/);
  });

  it("says nothing at session start unless definitions are turned on", async () => {
    const dir = project({ definitions: { drafted: { query: "select 1" } } });
    expect(await runHook({ hook_event_name: "SessionStart" }, { tools: [] }, dir)).toEqual({});
  });

  it("with definitions on and none approved, says so in one line and never names a draft", async () => {
    const dir = project({ definitions: { drafted: { query: "select 1" } } });
    const text = context(await runHook({ hook_event_name: "SessionStart" }, config(), dir));
    expect(text).toMatch(/has approved none yet/);
    expect(text).toMatch(/say the definition is your own/);
    expect(text.split("\n")).toHaveLength(1);
    expect(text).not.toMatch(/drafted|select/);
  });

  it("a long list is still named, and looked up one term at a time", () => {
    const definitions: Record<string, unknown> = {};
    for (let i = 0; i < 13; i++) definitions[`term ${i}`] = { where: { field: "plan", op: "in", value: ["Pro"] }, approved: "2026-12-02" };
    const dir = project({ definitions } as Rules);
    const text = sessionBrief(config(), dir, Date.parse("2026-12-09T10:00:00Z"));
    expect(text).toMatch(/term 0, .*term 12\. /);
    expect(text).toMatch(/sift_definitions with term/);
  });

  it("says which approved terms are due a re-check, by age", () => {
    const dir = project();
    expect(sessionBrief(config(), dir, Date.parse("2026-12-09T10:00:00Z"))).not.toMatch(/re-check/);
    const later = sessionBrief(config(), dir, Date.parse("2027-04-01T10:00:00Z"));
    expect(later).toMatch(/Due a re-check \(not looked at in 90 days or more\): /);
    expect(sessionBrief({ ...config(), recheck_days: 365 }, dir, Date.parse("2027-04-01T10:00:00Z"))).not.toMatch(/re-check/);
  });

  it("a rules file that won't load is said, not hidden", () => {
    const dir = folder();
    expect(sessionBrief(config(), dir)).toMatch(/could not read the team's definitions/);
  });

  it("recognises the approved query when the agent runs it", async () => {
    const dir = project();
    const o = await runHook(ran(ACTIVATED.replace(/\n/g, " ") + ";"), config(), dir, Date.parse("2026-12-09T10:00:00Z"));
    expect(context(o)).toMatch(/Sift: This is the approved query for "activated" \(approved 2026-12-02\)/);
    expect(context(o)).toMatch(/saved this tool's exact result/);
  });

  it("flags a query the agent wrote itself", async () => {
    const dir = project();
    const o = await runHook(ran("select store_id from orders group by 1 having count(*) >= 2"), config(), dir);
    expect(context(o)).not.toMatch(/approved/);
  });

  it("flags a query that computes an approved name another way", async () => {
    const dir = project();
    const o = await runHook(ran("select count(*) as activated from orders where total > 0"), config(), dir);
    // This approved query is a list with no named figure, so there is nothing to call wrong.
    expect(context(o)).toMatch(/can't check this query.*gives no figure that name.*Run the approved query itself/);
  });

  it("logs each query by fingerprint and definition, never its text", async () => {
    const dir = project();
    await runHook(ran(ACTIVATED), config(), dir, Date.parse("2026-12-09T10:00:00Z"));
    await runHook(ran("select secret_column from payroll"), config(), dir, Date.parse("2026-12-09T10:01:00Z"));
    const text = readFileSync(join(dir, ".sift", "queries.jsonl"), "utf8");
    const lines = text.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toEqual([
      { at: "2026-12-09T10:00:00.000Z", tool: SQL, queryId: queryId(ACTIVATED), definition: "activated" },
      { at: "2026-12-09T10:01:00.000Z", tool: SQL, queryId: queryId("select secret_column from payroll"), definition: null },
    ]);
    expect(text).not.toMatch(/payroll|secret_column|orders/);
  });

  it("says so when the query isn't where the hooks file says", async () => {
    const dir = project();
    const o = await runHook({ ...ran("x"), tool_input: { statement: ACTIVATED } }, config(), dir);
    expect(context(o)).toMatch(/could not find the query in this call \(at "sql"\)/);
  });

  it("the hooks file: query_log needs query and definitions", () => {
    expect(() => checkHookConfig({ tools: [{ match: "a", query: "sql" }] })).not.toThrow();
    expect(() => checkHookConfig({ tools: [{ match: "a", query: "sql", query_log: "q.jsonl" }] })).toThrow(/needs definitions/);
    expect(() => checkHookConfig({ definitions: "rules.json", tools: [{ match: "a", query_log: "q.jsonl" }] })).toThrow(/query_log goes with query/);
    expect(() => checkHookConfig({ definitions: "", tools: [] })).toThrow(/definitions must be the path/);
    expect(() => checkHookConfig({ definitions: "rules.json", tools: [{ match: "a", check_result_with: "r.json", history: "q.jsonl", query: "sql", query_log: "q.jsonl" }] })).toThrow(/history and query_log are different files/);
    expect(() => checkHookConfig({ definitions: "rules.json", tools: [{ match: "a", check_result_with: "r.json", history: "c.jsonl", query: "sql", query_log: "q.jsonl" }] })).not.toThrow();
  });

  it("init --hooks adds the session-start hook once, and points the hooks file at the rules", () => {
    const dir = project();
    init({ folder: dir, version: "0.0.0", hooks: true, rules: "rules.json" });
    init({ folder: dir, version: "0.0.0", hooks: true, rules: "rules.json" });
    const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8"));
    expect(settings.hooks.SessionStart).toHaveLength(1);
    expect(settings.hooks.SessionStart[0].matcher).toBeUndefined();
    expect(settings.hooks.SessionStart[0].hooks[0].command).toMatch(/siftdata@0\.0\.0 hook --config /);
    expect(JSON.parse(readFileSync(join(dir, "sift.hooks.json"), "utf8")).definitions).toBe(join(dir, "rules.json"));
  });
});
