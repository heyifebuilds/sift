// The glossary builds from use: the hook notes the calculations queries
// name, says when one name is computed two ways, and a person approves a
// definition through Claude Code's own prompt. All data here is made up.
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./cli";
import { GLOSSARY_MARK, renderGlossary, writeGlossary } from "./glossary";
import { compareResults, dueForRecheck, noteSources, checkSources } from "./held";
import { checkHookConfig, runHook, sessionBrief, type HookConfig } from "./hook";
import { readTerms } from "./seen";
import { TOOLS } from "./tools";
import { scanReport } from "./verify";
import type { Rules } from "./types";

const root = mkdtempSync(join(tmpdir(), "sift-terms-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
const folder = () => { const d = join(root, `p${++n}`); mkdirSync(d); return d; };
const tool = (name: string) => TOOLS.find((t) => t.name === name)!;
const run = async (name: string, args: Record<string, unknown>) => await tool(name).run(args) as Record<string, any>;

const SQL = "mcp__9f8e7d6c-1111__execute_sql";
const RULES: Rules = {
  definitions: {
    paying: { where: { field: "plan", op: "in", value: ["Pro", "Team"] }, source: "Glossary: Plans", wording: "A paying store is on Pro or Team.", approved: "2026-12-01" },
  },
};
const config = (extra: Partial<HookConfig> = {}): HookConfig => ({
  definitions: "rules.json",
  terms: ".sift/terms.json",
  tools: [{ match: "mcp__.*__execute_sql", query: "sql" }],
  ...extra,
});
function project(rules: Rules = RULES): string {
  const dir = folder();
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules, null, 2));
  return dir;
}
const ran = (sql: string) => ({ hook_event_name: "PostToolUse", tool_name: SQL, tool_input: { sql }, tool_response: [{ type: "text", text: JSON.stringify([{ n: 41 }]) }] });
const said = (o: { output?: Record<string, any> }) => String(o.output?.hookSpecificOutput?.additionalContext ?? "");
const day = (d: string) => Date.parse(`${d}T10:00:00Z`);

const ONE = "select count(*) as activated_stores from stores where orders >= 3";
const TWO = "select count(*) as activated_stores from stores where orders >= 1 and plan <> 'Free'";

describe("the hook notes terms as queries name them", () => {
  it("says nothing about a term the first times it is seen, and records it", async () => {
    const dir = project();
    const o = await runHook(ran(ONE), config(), dir, day("2026-12-01"));
    expect(said(o)).not.toMatch(/activated/);
    const store = readTerms(join(dir, ".sift", "terms.json"));
    expect(Object.values(store.terms).map((t) => t.name)).toEqual(["activated_stores"]);
    expect(Object.values(store.terms)[0].versions[0].uses).toBe(1);
  });

  it("says nothing on a query that names no calculation", async () => {
    const dir = project();
    const o = await runHook(ran("select id, plan from stores limit 10"), config(), dir, day("2026-12-01"));
    expect(said(o).split("\n")).toHaveLength(1); // the saved-result line and nothing more
    expect(said(o)).not.toMatch(/approved|computed/i);
    expect(Object.keys(readTerms(join(dir, ".sift", "terms.json")).terms)).toEqual([]);
  });

  it("offers once to approve a term used the same way three times", async () => {
    const dir = project();
    await runHook(ran(ONE), config(), dir, day("2026-12-01"));
    await runHook(ran(ONE), config(), dir, day("2026-12-02"));
    const third = said(await runHook(ran(ONE), config(), dir, day("2026-12-03")));
    expect(third).toMatch(/activated_stores/);
    expect(third).toMatch(/3 times/);
    const fourth = said(await runHook(ran(ONE), config(), dir, day("2026-12-04")));
    expect(fourth).not.toMatch(/activated_stores/);
  });

  it("asks right away when a name in use is computed another way", async () => {
    const dir = project();
    await runHook(ran(ONE), config(), dir, day("2026-12-01"));
    await runHook(ran(ONE), config(), dir, day("2026-12-02"));
    const o = said(await runHook(ran(TWO), config(), dir, day("2026-12-03")));
    expect(o).toMatch(/activated_stores/);
    expect(o).toMatch(/computed another way before/);
    expect(o).toMatch(/Ask the person now/);
    expect(sessionBrief(config(), dir, day("2026-12-04"))).toMatch(/Computed two ways and not settled: activated_stores/);
  });

  it("a different date in the same calculation is not a new version", async () => {
    const dir = project();
    const q = (d: string) => `select count(*) as new_stores from stores where signed_up >= '${d}'`;
    await runHook(ran(q("2026-11-01")), config(), dir, day("2026-12-01"));
    await runHook(ran(q("2026-12-01")), config(), dir, day("2026-12-02"));
    const t = Object.values(readTerms(join(dir, ".sift", "terms.json")).terms)[0];
    expect(t.versions).toHaveLength(1);
    expect(t.versions[0].uses).toBe(2);
  });

  it("is off unless the hooks file turns terms on", async () => {
    const dir = project();
    await runHook(ran(ONE), { tools: [{ match: "mcp__.*__execute_sql", query: "sql" }] }, dir, day("2026-12-01"));
    expect(existsSync(join(dir, ".sift", "terms.json"))).toBe(false);
  });

  it("the hooks file is checked: terms and recheck_days", () => {
    expect(() => checkHookConfig({ terms: 5, tools: [] }, "x")).toThrow(/terms/);
    expect(() => checkHookConfig({ recheck_days: -1, tools: [] }, "x")).toThrow(/recheck_days/);
    expect(() => checkHookConfig({ terms: ".sift/terms.json", recheck_days: 30, tools: [] }, "x")).not.toThrow();
  });
});

describe("sift_terms", () => {
  async function seenTwice() {
    const dir = project();
    await runHook(ran(ONE), config(), dir, day("2026-12-01"));
    await runHook(ran(ONE), config(), dir, day("2026-12-02"));
    await runHook(ran(TWO), config(), dir, day("2026-12-03"));
    return { dir, terms: join(dir, ".sift", "terms.json"), rules: join(dir, "rules.json"), proposals: join(dir, "sift.proposals.json") };
  }

  it("lists what was seen and names the open ones", async () => {
    const w = await seenTwice();
    const r = await run("sift_terms", { terms: w.terms });
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0]).toMatchObject({ name: "activated_stores", status: "two versions" });
    expect(r.terms[0].versions.map((v: any) => v.uses)).toEqual([2, 1]);
    expect(r.note).toMatch(/Ask the person which is meant/);
  });

  it("records the person's answer, and the conflict is closed", async () => {
    const w = await seenTwice();
    const list = await run("sift_terms", { terms: w.terms });
    const keep = list.terms[0].versions[0].id;
    await run("sift_terms", { terms: w.terms, settle: { name: "activated_stores", keep } });
    expect((await run("sift_terms", { terms: w.terms })).terms).toEqual([]);
    const after = await run("sift_terms", { terms: w.terms, name: "activated_stores" });
    expect(after.terms[0].status).toBe("settled");
    expect(sessionBrief(config(), w.dir, day("2026-12-04"))).not.toMatch(/Computed two ways/);
    const again = said(await runHook(ran(TWO), config(), w.dir, day("2026-12-05")));
    expect(again).toMatch(/activated_stores/);
    expect(again).not.toMatch(/Ask the person now/);
  });

  it("needs the terms file, and does one thing per call", async () => {
    await expect(run("sift_terms", {})).rejects.toThrow(/Pass terms/);
    await expect(run("sift_terms", { terms: "/x/t.json", settle: { name: "a", ignore: true }, propose: { name: "a", proposals: "/x/p.json" } })).rejects.toThrow(/one thing per call/);
    await expect(run("sift_terms", { terms: "relative.json" })).rejects.toThrow(/absolute/);
  });

  it("proposes a seen term, and approving without the person's yes writes nothing", async () => {
    const w = await seenTwice();
    const keep = (await run("sift_terms", { terms: w.terms })).terms[0].versions[0].id;
    await expect(run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", proposals: w.proposals, rules: w.rules } })).rejects.toThrow(/2 versions/);
    const p = await run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", id: keep, proposals: w.proposals, rules: w.rules } });
    expect(p.proposed).toBe("definition:activated_stores");
    expect(JSON.parse(readFileSync(w.proposals, "utf8")).definitions.activated_stores.query).toBe(ONE);

    const before = readFileSync(w.rules, "utf8");
    const ask = { rules: w.rules, proposals: w.proposals, items: ["definition:activated_stores"] };
    await expect(run("sift_terms", { approve: ask })).rejects.toThrow(/Nothing was approved[\s\S]*siftdata approve/);
    expect(readFileSync(w.rules, "utf8")).toBe(before);
  });

  it("the hook puts an approval to the person, and only then does the tool write", async () => {
    const w = await seenTwice();
    const keep = (await run("sift_terms", { terms: w.terms })).terms[0].versions[0].id;
    await run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", id: keep, proposals: w.proposals, rules: w.rules } });
    const ask = { rules: w.rules, proposals: w.proposals, items: ["definition:activated_stores"] };
    const event = (mode?: string) => ({ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { approve: ask }, ...(mode ? { permission_mode: mode } : {}) });

    // A mode that doesn't stop to ask: refused, no ticket.
    for (const mode of ["bypassPermissions", "dontAsk", "auto", undefined]) {
      const o = await runHook(event(mode), { tools: [] }, w.dir);
      const d = o.output!.hookSpecificOutput as Record<string, string>;
      expect(d.permissionDecision).toBe("deny");
      expect(d.permissionDecisionReason).toMatch(/only a person may approve/);
    }
    expect(existsSync(join(w.dir, ".sift", "approvals"))).toBe(false);

    const o = await runHook(event("default"), { tools: [] }, w.dir);
    const h = o.output!.hookSpecificOutput as Record<string, string>;
    expect(h.permissionDecision).toBe("ask");
    expect(h.permissionDecisionReason).toMatch(/Sift: approve this for /);
    expect(h.permissionDecisionReason).toMatch(/NEW: /);
    expect(h.permissionDecisionReason).toMatch(/activated_stores/);
    expect(readdirSync(join(w.dir, ".sift", "approvals"))).toHaveLength(1);

    const done = await run("sift_terms", { approve: ask });
    expect(done.approved).toEqual(["definition:activated_stores"]);
    const rules = JSON.parse(readFileSync(w.rules, "utf8"));
    expect(rules.definitions.activated_stores.query).toBe(ONE);
    expect(rules.definitions.activated_stores.approved).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(readFileSync(join(w.dir, "GLOSSARY.md"), "utf8")).toMatch(/### activated_stores/);
    // One yes approves once.
    expect(readdirSync(join(w.dir, ".sift", "approvals"))).toHaveLength(0);
    await expect(run("sift_terms", { approve: ask })).rejects.toThrow();
  });

  it("under Codex, which can't ask, an approval is refused and no ticket is made", async () => {
    const w = await seenTwice();
    const keep = (await run("sift_terms", { terms: w.terms })).terms[0].versions[0].id;
    await run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", id: keep, proposals: w.proposals, rules: w.rules } });
    const ask = { rules: w.rules, proposals: w.proposals, items: ["definition:activated_stores"] };
    const before = readFileSync(w.rules, "utf8");
    // Named on the command line, or known by Codex's own turn_id field, in a mode that would ask in Claude Code.
    for (const [event, client] of [
      [{ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { approve: ask }, permission_mode: "default" }, "codex"],
      [{ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { approve: ask }, permission_mode: "default", turn_id: "t1" }, undefined],
    ] as const) {
      const o = await runHook(event, { tools: [] }, w.dir, Date.now(), client);
      const d = o.output!.hookSpecificOutput as Record<string, string>;
      expect(d.permissionDecision).toBe("deny");
      expect(d.permissionDecisionReason).toMatch(/Codex can't stop a call to ask the person[\s\S]*siftdata approve/);
    }
    expect(existsSync(join(w.dir, ".sift", "approvals"))).toBe(false);
    await expect(run("sift_terms", { approve: ask })).rejects.toThrow();
    expect(readFileSync(w.rules, "utf8")).toBe(before);
  });

  it("a yes does not carry over to a proposals file changed since it was shown", async () => {
    const w = await seenTwice();
    const list = await run("sift_terms", { terms: w.terms });
    await run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", id: list.terms[0].versions[0].id, proposals: w.proposals, rules: w.rules } });
    const ask = { rules: w.rules, proposals: w.proposals, items: ["definition:activated_stores"] };
    await runHook({ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { approve: ask }, permission_mode: "default" }, { tools: [] }, w.dir);
    const swapped = JSON.parse(readFileSync(w.proposals, "utf8"));
    swapped.definitions.activated_stores.query = TWO;
    writeFileSync(w.proposals, JSON.stringify(swapped, null, 2));
    const before = readFileSync(w.rules, "utf8");
    await expect(run("sift_terms", { approve: ask })).rejects.toThrow(/Nothing was approved/);
    expect(readFileSync(w.rules, "utf8")).toBe(before);
  });

  it("an old ticket is no good", async () => {
    const w = await seenTwice();
    const list = await run("sift_terms", { terms: w.terms });
    await run("sift_terms", { terms: w.terms, propose: { name: "activated_stores", id: list.terms[0].versions[0].id, proposals: w.proposals, rules: w.rules } });
    const ask = { rules: w.rules, proposals: w.proposals, items: ["definition:activated_stores"] };
    await runHook({ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { approve: ask }, permission_mode: "default" }, { tools: [] }, w.dir);
    const dir = join(w.dir, ".sift", "approvals");
    const old = new Date(Date.now() - 11 * 60_000);
    for (const f of readdirSync(dir)) utimesSync(join(dir, f), old, old);
    await expect(run("sift_terms", { approve: ask })).rejects.toThrow(/Nothing was approved/);
  });

  it("with one rules file set, an approval can't be pointed at another", async () => {
    const w = await seenTwice();
    process.env.SIFT_RULES_FILE = join(w.dir, "the-real-rules.json");
    try {
      await expect(run("sift_terms", { approve: { rules: w.rules, proposals: w.proposals, items: ["definition:x"] } })).rejects.toThrow(/set to one rules file/);
    } finally { delete process.env.SIFT_RULES_FILE; }
  });

  it("a call that is not an approval is not stopped by the hook", async () => {
    const o = await runHook({ hook_event_name: "PreToolUse", tool_name: "mcp__sift__sift_terms", tool_input: { terms: "/x/terms.json" }, permission_mode: "bypassPermissions" }, { tools: [] }, folder());
    expect(o).toEqual({});
  });
});

describe("sift_definitions, for a long list and for telling versions apart", () => {
  it("looks one term up by name", async () => {
    const dir = project();
    const r = await run("sift_definitions", { rules: join(dir, "rules.json"), term: "Paying" });
    expect(r.definitions.map((d: any) => d.name)).toEqual(["paying"]);
    const none = await run("sift_definitions", { rules: join(dir, "rules.json"), term: "churned" });
    expect(none.definitions).toEqual([]);
    expect(none.note).toMatch(/comes from no approved definition/);
  });

  it("keeps what a source check found, so the next session is told", async () => {
    const dir = project();
    const terms = join(dir, ".sift", "terms.json");
    const rules = join(dir, "rules.json");
    await run("sift_definitions", { rules, terms, sources: [{ definition: "paying", wording: "A paying store is on Pro, Team or Enterprise." }] });
    expect(sessionBrief(config(), dir, day("2026-12-05"))).toMatch(/Needs re-approval, because the source no longer says what was approved: paying/);
    await run("sift_definitions", { rules, terms, sources: [{ definition: "paying", wording: "A paying store is on Pro or Team." }] });
    expect(sessionBrief(config(), dir, day("2026-12-05"))).not.toMatch(/Needs re-approval/);
  });

  it("a re-read that matches resets the age", () => {
    const now = day("2027-06-01");
    expect(dueForRecheck(RULES, now, 90).old).toEqual(["paying"]);
    const notes = {};
    noteSources(notes, checkSources(RULES, [{ definition: "paying", wording: "A paying store is on Pro or Team." }]), now);
    expect(dueForRecheck(RULES, now, 90, notes).old).toEqual([]);
  });

  it("compares two saved results and says what the gap has in common", async () => {
    const dir = folder();
    const rows = (ids: number[], extra: (i: number) => string) => ["account_id,plan,region,email", ...ids.map((i) => `${i},${extra(i)}`)].join("\n") + "\n";
    const a = join(dir, "a.csv");
    const b = join(dir, "b.csv");
    // 1-20 in both, on mixed plans. 21-26 only in a, all on Trial.
    writeFileSync(a, rows([...Array(26)].map((_, i) => i + 1), (i) => `${i > 20 ? "Trial" : i % 2 ? "Pro" : "Team"},${i % 3 ? "EU" : "US"},p${i}@example.com`));
    writeFileSync(b, rows([...Array(20)].map((_, i) => i + 1), (i) => `${i % 2 ? "Pro" : "Team"},${i % 3 ? "EU" : "US"},p${i}@example.com`));
    const r = await run("sift_definitions", { results: [{ label: "the dashboard", file: a }, { label: "this query", file: b }], key: "account_id" });
    expect(r.both).toBe(20);
    expect(r.a.only).toBe(6);
    expect(r.b.only).toBe(0);
    expect(r.agree).toBe(false);
    expect(r.a.whatTheyShare).toEqual([expect.objectContaining({ column: "plan", value: "Trial" })]);
    expect(JSON.stringify(r)).not.toMatch(/example\.com/);
    const same = await compareResults({ label: "x", file: b }, { label: "y", file: b }, "account_id");
    expect(same.agree).toBe(true);
    await expect(run("sift_definitions", { results: [{ label: "x", file: a }, { label: "y", file: b }] })).rejects.toThrow(/results and key go together/);
  });
});

describe("the glossary page", () => {
  it("has what is approved, what is seen, and what needs a decision", async () => {
    const dir = project();
    await runHook(ran(ONE), config(), dir, day("2026-12-01"));
    await runHook(ran(ONE), config(), dir, day("2026-12-02"));
    await runHook(ran(TWO), config(), dir, day("2026-12-03"));
    await runHook(ran("select sum(total) as net_revenue from orders"), config(), dir, day("2026-12-03"));
    const text = renderGlossary(RULES, join(dir, "rules.json"), "2026-12-04", readTerms(join(dir, ".sift", "terms.json")));
    expect(text.startsWith(GLOSSARY_MARK)).toBe(true);
    expect(text).toMatch(/1 approved term, from `rules\.json`/);
    expect(text).toMatch(/## Needs a decision\n\n- \*\*activated_stores\*\* has been computed 2 ways/);
    expect(text).toMatch(/### paying\n\n- \*\*Means:\*\* /);
    expect(text).toMatch(/- \*\*Approved:\*\* 2026-12-01/);
    expect(text).toMatch(/## Seen in use, not approved[\s\S]*\*\*net_revenue\*\*/);
  });

  it("is written beside the rules file, and never over a page Sift did not write", () => {
    const dir = project();
    const rules = join(dir, "rules.json");
    expect(writeGlossary(rules, "2026-12-04").written).toBe(join(dir, "GLOSSARY.md"));
    writeFileSync(join(dir, "GLOSSARY.md"), "# Ours\n");
    expect(writeGlossary(rules, "2026-12-05").skipped).toMatch(/was not written by Sift/);
    expect(readFileSync(join(dir, "GLOSSARY.md"), "utf8")).toBe("# Ours\n");
  });

  it("siftdata glossary writes it", async () => {
    const dir = project();
    let out = "";
    let err = "";
    const code = await runCli(["glossary", "--rules", join(dir, "rules.json")], { write: (s: string) => { out += s; } }, { write: (s: string) => { err += s; } });
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toMatch(/Glossary: .*GLOSSARY\.md/);
    expect(await runCli(["glossary"], { write: () => {} }, { write: (s: string) => { err += s; } })).toBe(2);
    expect(err).toMatch(/glossary needs the rules file/);
  });
});

describe("a figure tagged with a term", () => {
  it("is read from a report, with or without a named figure", () => {
    const { claims } = scanReport("Paying: 1,010 [sift:r_3f9a2c81d0 term=paying]\nStale: 64 [sift:r_3f9a2c81d0#checks.active stale.count term=active stale]\nPlain: 12 [sift:r_3f9a2c81d0#where.count]\n<span data-sift=\"r_3f9a2c81d0 term=paying\">1,010</span>");
    expect(claims.map((c) => [c.value, c.figure, c.term])).toEqual([
      ["1,010", undefined, "paying"],
      ["64", "checks.active stale.count", "active stale"],
      ["12", "where.count", undefined],
      ["1,010", undefined, "paying"],
    ]);
  });
});
