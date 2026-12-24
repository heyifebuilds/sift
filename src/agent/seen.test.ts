// Terms seen in use: reading names out of queries, and noticing when one
// name is computed two ways. All queries and names here are made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asProposal, listTerms, namedCalculations, notice, openConflicts, readTerms, settle, termKey, withTerms, type TermStore } from "./seen";
import type { Rules } from "./types";

const dir = mkdtempSync(join(tmpdir(), "sift-seen-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const store = (): TermStore => ({ kind: "sift-terms", terms: {} });
const T0 = Date.UTC(2026, 11, 1);
const ctx = (n = 0, extra: object = {}) => ({ tool: "mcp__wh__execute_sql", now: T0 + n * 86_400_000, ...extra });

const A = "select date_trunc('month', created_at) as month, count(distinct account_id) as activated_accounts from accounts where first_order_at is not null group by 1";
const A_BY_REGION = "SELECT region, COUNT(DISTINCT account_id) AS activated_accounts\nFROM accounts\nWHERE first_order_at IS NOT NULL -- activated\nGROUP BY region ORDER BY 2 DESC LIMIT 10";
const B = "select count(distinct account_id) as activated_accounts from accounts where status = 'paying'";
const A_PAYING = "select count(distinct a.account_id) as activated_accounts from accounts a where a.status = 'paying' and a.first_order_at is not null";

describe("reading the names out of a query", () => {
  it("finds a named calculation and skips renames and throwaway names", () => {
    const c = namedCalculations("select status as stage, count(*) as n, count(*) as total, sum(amount) / count(*) as average_order_value from orders");
    expect(c.map((x) => x.name)).toEqual(["average_order_value"]);
    expect(c[0].calc).toBe("sum ( amount ) / count ( * )");
  });
  it("gives the same fingerprint whatever the grouping, order, case, comments or other columns", () => {
    expect(namedCalculations(A)[0].id).toBe(namedCalculations(A_BY_REGION)[0].id);
  });
  it("gives the same fingerprint when only a date literal differs", () => {
    const q = (d: string) => `select count(*) as new_signups from signups where created_at >= '${d}'`;
    expect(namedCalculations(q("2026-11-01"))[0].id).toBe(namedCalculations(q("2026-12-01"))[0].id);
  });
  it("gives another fingerprint when a filter differs", () => {
    expect(namedCalculations(A)[0].id).not.toBe(namedCalculations(B)[0].id);
  });
  it("gives another fingerprint when the table differs", () => {
    expect(namedCalculations("select count(*) as live_stores from stores")[0].id).not.toBe(namedCalculations("select count(*) as live_stores from stores_archive")[0].id);
  });
  it("sees through a named subquery: a change inside it changes the fingerprint", () => {
    const q = (cond: string) => `with act as (select account_id from accounts where ${cond}) select count(*) as activated_accounts from act`;
    const one = namedCalculations(q("first_order_at is not null"));
    expect(one.map((x) => x.name)).toEqual(["activated_accounts"]);
    expect(one[0].id).not.toBe(namedCalculations(q("orders >= 2"))[0].id);
    expect(one[0].id).toBe(namedCalculations(q("first_order_at is not null"))[0].id);
  });
  it("reads a HAVING filter and a quoted name", () => {
    const c = namedCalculations('select store, count(*) as "Busy Stores" from orders group by store having count(*) > 100');
    expect(c[0].name).toBe("Busy Stores");
    expect(c[0].key).toBe("busy_stores");
    expect(c[0].over).toContain("having count ( * ) > 100");
  });
  it("finds nothing in text that is not a query, and never throws", () => {
    expect(namedCalculations("hello there")).toEqual([]);
    expect(namedCalculations("select ((( as")).toEqual([]);
    expect(namedCalculations("")).toEqual([]);
  });
  it("treats a title and a column name as one term", () => {
    expect(termKey("Activation rate")).toBe(termKey("activation_rate"));
  });
});

describe("noticing", () => {
  it("records a new name and says nothing", () => {
    const s = store();
    expect(notice(s, A, ctx()).notes).toEqual([]);
    expect(listTerms(s)[0]).toMatchObject({ name: "activated_accounts", status: "in use" });
  });
  it("says nothing when the name is used the same way again, with another grouping", () => {
    const s = store();
    notice(s, A, ctx());
    expect(notice(s, A_BY_REGION, ctx(1)).notes).toEqual([]);
    expect(s.terms.activated_accounts.versions).toHaveLength(1);
    expect(s.terms.activated_accounts.versions[0].uses).toBe(2);
  });
  it("offers it for approval once, on the third use", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1));
    const third = notice(s, A_BY_REGION, ctx(2)).notes;
    expect(third).toHaveLength(1);
    expect(third[0]).toContain("3 times");
    expect(notice(s, A, ctx(3)).notes).toEqual([]);
  });
  it("tells the agent to ask the person when a name in use is computed another way", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1, { title: "Onboarding dashboard" }));
    const n = notice(s, B, ctx(5)).notes;
    expect(n).toHaveLength(1);
    expect(n[0]).toContain("computed another way before");
    expect(n[0]).toContain("2026-12-02");
    expect(n[0]).toContain("Ask the person now");
    expect(openConflicts(s)).toEqual(["activated_accounts"]);
    // It asks once: the same second version again is quiet.
    expect(notice(s, B, ctx(6)).notes).toEqual([]);
  });
  it("says nothing about a cut of a name in use, whatever the alias or order", () => {
    const s = store();
    notice(s, "select count(distinct account_id) as activated_accounts from accounts where first_order_at is not null", ctx());
    notice(s, A, ctx(1));
    expect(notice(s, A_PAYING, ctx(2)).notes).toEqual([]);
    expect(openConflicts(s)).toEqual([]);
    expect(s.terms.activated_accounts.versions).toHaveLength(1);
  });
  it("stays quiet about a name used once and then another way", () => {
    const s = store();
    notice(s, A, ctx());
    expect(notice(s, B, ctx(1)).notes).toEqual([]);
  });
  it("holds the agent to a settled version", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1)); notice(s, B, ctx(2));
    const keep = s.terms.activated_accounts.versions[0].id;
    expect(settle(s, { name: "Activated accounts", keep })).toContain("settled");
    expect(openConflicts(s)).toEqual([]);
    expect(notice(s, A, ctx(3)).notes).toEqual([]);
    expect(notice(s, B, ctx(4)).notes[0]).toContain("settled what");
  });
  it("says nothing more about a name the person said is not a term", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1));
    settle(s, { name: "activated_accounts", ignore: true });
    expect(notice(s, B, ctx(2)).notes).toEqual([]);
    expect(listTerms(s)[0].status).toBe("not a term");
  });
  it("moves a version to its own name", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1)); notice(s, B, ctx(2));
    const second = s.terms.activated_accounts.versions[1].id;
    settle(s, { name: "activated_accounts", rename: { id: second, to: "Paying activated accounts" } });
    expect(Object.keys(s.terms).sort()).toEqual(["activated_accounts", "paying_activated_accounts"]);
    expect(openConflicts(s)).toEqual([]);
  });
  it("points out the same calculation under a second name", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, A, ctx(1));
    const n = notice(s, A.replace("as activated_accounts", "as live_accounts"), ctx(2)).notes;
    expect(n.join(" ")).toContain('computed exactly as "activated_accounts"');
  });
  it("records a titled query under its title", () => {
    const s = store();
    notice(s, "select count(*) from accounts where plan <> 'free'", ctx(0, { title: "Paying accounts" }));
    expect(listTerms(s)[0].name).toBe("Paying accounts");
  });
  it("refuses a settle that names nothing real", () => {
    const s = store();
    notice(s, A, ctx());
    expect(() => settle(s, { name: "nope", ignore: true })).toThrow(/No term called/);
    expect(() => settle(s, { name: "activated_accounts", keep: "zzz" })).toThrow(/has no version/);
    expect(() => settle(s, { name: "activated_accounts" })).toThrow(/one of/);
  });
});

describe("approved definitions", () => {
  const rules: Rules = { definitions: {
    "activated accounts": { query: A, approved: "2026-12-01" },
    paying: { where: { field: "status", op: "eq", value: "Paying" }, approved: "2026-12-01" },
    draft: { query: "select count(*) as draft from x" },
  } } as Rules;
  it("accepts the approved calculation with another grouping", () => {
    const s = store();
    const n = notice(s, A_BY_REGION, ctx(0, { rules }));
    expect(n.approvedAs).toEqual(["activated accounts"]);
    expect(n.notes[0]).toContain("same way as its approved query");
    expect(s.terms).toEqual({}); // an approved name is not also a seen one
  });
  it("warns when an approved name is computed another way", () => {
    const n = notice(store(), B, ctx(0, { rules }));
    expect(n.approvedAs).toEqual([]);
    expect(n.notes[0]).toContain("not the way the approved definition");
  });
  it("says a query is not an approved file condition", () => {
    const s = store();
    const n = notice(s, "select count(*) as paying from accounts where plan = 'pro'", ctx(0, { rules }));
    expect(n.notes[0]).toContain("a condition on a file");
    expect(n.notes[0]).toContain("can't check");
    expect(n.notes[0]).not.toMatch(/this is not it|another name/);
    // Once a day, not on every query.
    expect(notice(s, "select count(*) as paying from accounts where plan = 'pro'", ctx(0.1, { rules })).notes).toEqual([]);
    expect(notice(s, "select count(*) as paying from accounts where plan = 'pro'", ctx(1, { rules })).notes).toHaveLength(1);
  });
  it("says nothing when the caller has matched the exact approved query", () => {
    expect(notice(store(), A, ctx(0, { rules, exactFor: "activated accounts" })).notes).toEqual([]);
  });
  it("does not hold anyone to a definition nobody approved", () => {
    const s = store();
    expect(notice(s, "select count(*) + 1 as draft from y", ctx(0, { rules })).notes).toEqual([]);
    expect(Object.keys(s.terms)).toEqual(["draft"]);
  });
});

describe("the file", () => {
  it("is private, survives a round trip, and holds no result values", () => {
    const path = join(dir, "a", "terms.json");
    withTerms(path, (s) => { notice(s, A, ctx()); });
    withTerms(path, (s) => { notice(s, A, ctx(1)); });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const s = readTerms(path);
    expect(s.terms.activated_accounts.versions[0].uses).toBe(2);
    expect(asProposal(s, "activated_accounts").definition.query).toBe(A);
  });
  it("refuses a file that is not its own", () => {
    const path = join(dir, "b.json");
    withTerms(path, () => undefined);
    expect(() => readTerms(join(dir, "missing.json"))).not.toThrow();
    require("node:fs").writeFileSync(path, "{\"kind\":\"other\"}");
    expect(() => readTerms(path)).toThrow(/not a Sift terms file/);
  });
  it("asks which version when a term has two", () => {
    const s = store();
    notice(s, A, ctx()); notice(s, B, ctx(1));
    expect(() => asProposal(s, "activated_accounts")).toThrow(/Ask the person which one/);
    expect(asProposal(s, "activated_accounts", s.terms.activated_accounts.versions[1].id).definition.query).toBe(B);
  });
});
