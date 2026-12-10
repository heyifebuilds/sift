import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sha256Hex } from "../lib/sha256";
import { normaliseQuery, type Definition } from "./definitions";
import type { Rules } from "./types";

// Terms seen in use. A team's glossary builds up from its real work: when a
// query names a calculation (`count(*) AS activated_accounts`), the hook
// records the name and how it was computed, in a file on this machine. The
// next time the name is computed another way, the agent is told to ask the
// person which is meant.
//
// Sift has no model inside, so it can't tell what is a business term. It can
// tell, exactly, when one name has been given two calculations. It reads the
// calculation and its filters and sets aside what doesn't change the meaning
// of a term: the other columns, grouping, ordering, and date literals.
//
// The file holds names, query text and times. Never a row or a result value.

// ---- Reading the names out of a query ------------------------------------

type Tok = { t: string; depth: number; quoted?: true };

/** Split a normalised query into tokens, each with its bracket depth. */
function tokens(q: string): Tok[] {
  const out: Tok[] = [];
  let depth = 0;
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    if (c === " ") { i++; continue; }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < q.length) {
        if (q[j] === c) { if (q[j + 1] === c) { j += 2; continue; } break; }
        j++;
      }
      out.push({ t: q.slice(i, j + 1), depth, quoted: true });
      i = j + 1;
    } else if (c === "(") { out.push({ t: c, depth }); depth++; i++; }
    else if (c === ")") { depth = Math.max(0, depth - 1); out.push({ t: c, depth }); i++; }
    else if (/[a-z0-9_$.]/.test(c)) {
      let j = i + 1;
      while (j < q.length && /[a-z0-9_$.]/.test(q[j])) j++;
      out.push({ t: q.slice(i, j), depth });
      i = j;
    } else {
      // Operators: keep two-character ones whole.
      const two = q.slice(i, i + 2);
      const op = ["<=", ">=", "<>", "!=", "::", "||"].includes(two) ? two : c;
      out.push({ t: op, depth });
      i += op.length;
    }
  }
  return out;
}

const DATE = /^'\d{4}-\d{2}-\d{2}(?:[ t][\d:.+z-]*)?'$/i;
/** Tokens back to text. A date literal becomes a placeholder: this month's
 * run and last month's are the same calculation. */
const textOf = (ts: Tok[]) => ts.map((x) => (x.quoted && DATE.test(x.t) ? "'<date>'" : x.t)).join(" ");

const CLAUSE_END = new Set(["where", "group", "order", "having", "limit", "qualify", "union", "intersect", "except", "window", "offset", "fetch"]);
const HAVING_END = new Set(["order", "limit", "qualify", "union", "intersect", "except", "window", "offset", "fetch"]);
const FILTER_END = new Set(["having", "group", "order", "limit", "qualify", "union", "intersect", "except", "window", "offset", "fetch"]);

/** Names nobody means as a business term. */
const GENERIC = new Set([
  "n", "c", "x", "y", "v", "cnt", "count", "counts", "num", "number", "total", "totals", "sum", "avg", "average", "min", "max",
  "value", "val", "amount", "rows", "row_count", "rn", "row_num", "row_number", "rank", "id", "key", "name", "label", "type",
  "date", "day", "week", "month", "quarter", "year", "dt", "ts", "period", "bucket", "grp", "group", "result", "results", "pct", "percent", "share", "flag",
]);

export type Calc = {
  /** The name as written. */
  name: string;
  /** The name with case and punctuation set aside: "Activation rate" and activation_rate are one term. */
  key: string;
  /** A fingerprint of the calculation, the tables it reads and its filters. */
  id: string;
  /** The calculation as written, e.g. count ( distinct account_id ). */
  calc: string;
  /** The tables and filters it was computed over, in plain text. */
  over: string;
};

export const termKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const unquote = (t: string) => (/^["`].*["`]$/.test(t) ? t.slice(1, -1).replace(/""/g, '"') : t);
const simpleRef = (ts: Tok[]) => ts.length === 1 && (ts[0].quoted || /^[a-z0-9_$.]+$/.test(ts[0].t));

/**
 * The named calculations in a query: every `<expression> AS <name>` in a
 * SELECT list, at any depth. A plain rename (`status AS stage`) is not a
 * calculation and is left out, as are throwaway names like n or total.
 */
export function namedCalculations(query: string): Calc[] {
  const ts = tokens(normaliseQuery(query));
  // Named subqueries: `name as ( ... )` after WITH. A calculation over one
  // includes what the subquery does.
  const ctes = new Map<string, Tok[]>();
  for (let i = 0; i + 2 < ts.length; i++) {
    if (!ts[i].quoted && /^[a-z_][a-z0-9_$]*$/.test(ts[i].t) && ts[i + 1].t === "as" && ts[i + 2].t === "(" && (i === 0 || ["with", ",", "recursive"].includes(ts[i - 1].t))) {
      const d = ts[i + 2].depth;
      let j = i + 3;
      while (j < ts.length && !(ts[j].t === ")" && ts[j].depth === d)) j++;
      ctes.set(ts[i].t, ts.slice(i + 3, j));
    }
  }
  const bodyOf = (from: Tok[], seen: Set<string>): string => {
    const parts: string[] = [];
    for (const x of from) {
      if (!x.quoted && ctes.has(x.t) && !seen.has(x.t)) {
        seen.add(x.t);
        const body = ctes.get(x.t)!;
        parts.push(`${x.t}: ${textOf(body)}`, bodyOf(body, seen));
      }
    }
    return parts.filter(Boolean).join(" ; ");
  };

  const out: Calc[] = [];
  for (let s = 0; s < ts.length; s++) {
    if (ts[s].t !== "select" || ts[s].quoted) continue;
    const d = ts[s].depth;
    // This SELECT runs to the bracket that closes it, or the end.
    let end = s + 1;
    while (end < ts.length && !(ts[end].depth < d || (ts[end].t === ")" && ts[end].depth === d - 1))) end++;
    const at = (words: Set<string> | string, from: number) => {
      for (let i = from; i < end; i++) if (ts[i].depth === d && !ts[i].quoted && (typeof words === "string" ? ts[i].t === words : words.has(ts[i].t))) return i;
      return end;
    };
    const fromAt = at("from", s + 1);
    const list = ts.slice(s + 1, fromAt);
    const fromEnd = at(CLAUSE_END, fromAt + 1);
    const from = fromAt < end ? ts.slice(fromAt + 1, fromEnd) : [];
    const whereAt = at("where", fromAt);
    const where = whereAt < end ? ts.slice(whereAt + 1, at(FILTER_END, whereAt + 1)) : [];
    // HAVING is a filter too.
    const havingAt = at("having", fromAt);
    const having = havingAt < end ? ts.slice(havingAt + 1, at(HAVING_END, havingAt + 1)) : [];
    const filters = [textOf(where), having.length ? `having ${textOf(having)}` : ""].filter(Boolean).join(" ");
    const over = [textOf(from), filters && `where ${filters}`, bodyOf(from, new Set())].filter(Boolean).join(" | ");

    let start = 0;
    for (let i = 0; i <= list.length; i++) {
      if (i < list.length && !(list[i].t === "," && list[i].depth === d)) continue;
      const item = list.slice(start, i);
      start = i + 1;
      const asAt = item.map((x, k) => (x.t === "as" && x.depth === d && !x.quoted ? k : -1)).filter((k) => k !== -1).pop();
      if (asAt === undefined || asAt !== item.length - 2) continue;
      const name = unquote(item[item.length - 1].t);
      const expr = item.slice(0, asAt).filter((x, k) => !(k === 0 && (x.t === "distinct" || x.t === "all")));
      const key = termKey(name);
      if (key === "" || key.length > 64 || GENERIC.has(key) || expr.length === 0 || simpleRef(expr)) continue;
      const calc = textOf(expr);
      out.push({ name, key, calc: calc.slice(0, 2000), over: over.slice(0, 4000), id: sha256Hex(`${calc}\n${over}`).slice(0, 12) });
      if (out.length >= 40) return out;
    }
  }
  return out;
}

// ---- The file ---------------------------------------------------------------

export type SeenVersion = {
  id: string;
  calc: string;
  over: string;
  /** The whole query it was last seen in, so it can be proposed as written. */
  query: string;
  first: string;
  last: string;
  uses: number;
  /** Where it was used: tool names and titles, the latest few. */
  where: string[];
};

export type SeenTerm = {
  name: string;
  versions: SeenVersion[];
  /** The version the person said is the one. */
  settled?: string;
  /** The person said this name is not a term. Sift stays quiet about it. */
  ignored?: true;
  /** Sift has offered this term for approval once. */
  offered?: true;
};

export type TermStore = {
  kind: "sift-terms";
  terms: Record<string, SeenTerm>;
  /** The latest run of each approved query: when, and how many rows came back. */
  runs?: Record<string, { at: string; rows?: number }>;
  /** Approved definitions whose source no longer says what was approved. */
  changed?: Record<string, { at: string; wording: string }>;
  /** The day each definition's source was last read and found unchanged. */
  reread?: Record<string, string>;
};

const empty = (): TermStore => ({ kind: "sift-terms", terms: {} });

export function readTerms(path: string): TermStore {
  if (!existsSync(path)) return empty();
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error(`${path} is not valid JSON. It is Sift's record of terms seen in use; fix it or delete it to start again.`); }
  const p = parsed as TermStore;
  if (typeof p !== "object" || p === null || p.kind !== "sift-terms" || typeof p.terms !== "object" || p.terms === null) {
    throw new Error(`${path} is not a Sift terms file. It must hold "kind": "sift-terms".`);
  }
  return p;
}

/** Write the whole file at once, so a reader never sees half of it. */
export function writeTerms(path: string, store: TermStore): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (existsSync(path) && !statSync(path).isFile()) throw new Error(`${path} is not a file.`);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

/** Two hooks can run at once. Hold a lock folder while one reads, changes and
 * writes the file. A lock left by a crash is taken over after five seconds. */
export function withTerms<T>(path: string, change: (store: TermStore) => T): T {
  const lock = `${path}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const until = Date.now() + 2000;
  for (;;) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) { rmdirSync(lock); continue; } } catch { continue; }
      if (Date.now() > until) throw new Error(`${path} is in use by another Sift run.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    const store = readTerms(path);
    const result = change(store);
    writeTerms(path, store);
    return result;
  } finally {
    try { rmdirSync(lock); } catch { /* gone already */ }
  }
}

// ---- Noticing ---------------------------------------------------------------

/** A version counts as in use once it has been seen twice. A name used once
 * and then another way is not yet a term anyone relies on. */
const ESTABLISHED = 2;
/** After this many uses the same way, offer it for approval, once. */
const OFFER_AT = 3;

const day = (iso: string) => iso.slice(0, 10);
const show = (v: SeenVersion) => `${v.calc}${v.over ? ` over ${v.over}` : ""}`.slice(0, 600);

export type Noticed = {
  /** What to tell the agent. Empty when there is nothing to say. */
  notes: string[];
  /** How this query stands against the approved definitions it names. */
  approvedAs: string[];
};

type Approved = { name: string; key: string; calcs: Calc[]; hasQuery: boolean };

function approvedTerms(rules: Rules | undefined): Approved[] {
  return Object.entries((rules?.definitions ?? {}) as Record<string, Definition>)
    .filter(([, d]) => d.approved !== undefined)
    .map(([name, d]) => ({ name, key: termKey(name), hasQuery: d.query !== undefined, calcs: d.query ? namedCalculations(d.query).filter((c) => c.key === termKey(name)) : [] }));
}

/**
 * Record the named calculations in one query and say what the agent needs to
 * hear. Most queries change the file and say nothing.
 *
 * `exactFor` is the approved definition this exact query is for, if any: the
 * caller has already matched the text.
 */
export function notice(store: TermStore, query: string, ctx: { tool: string; title?: string; now: number; rules?: Rules; exactFor?: string }): Noticed {
  const at = new Date(ctx.now).toISOString();
  const notes: string[] = [];
  const approvedAs: string[] = [];
  const approved = approvedTerms(ctx.rules);
  const usedIn = ctx.title ? `"${ctx.title.slice(0, 80)}"` : ctx.tool;
  const calcs = namedCalculations(query);
  // A titled query, such as a dashboard question, is a named calculation too:
  // the title names what the whole query computes.
  if (ctx.title && termKey(ctx.title) && !GENERIC.has(termKey(ctx.title)) && termKey(ctx.title).length <= 64) {
    const whole = textOf(tokens(normaliseQuery(query)));
    if (!calcs.some((c) => c.key === termKey(ctx.title!))) {
      calcs.push({ name: ctx.title, key: termKey(ctx.title), calc: "the whole query", over: whole.slice(0, 4000), id: sha256Hex(`title\n${whole}`).slice(0, 12) });
    }
  }

  for (const c of calcs) {
    // A name a person has approved is held to the approved version.
    const a = approved.find((x) => x.key === c.key);
    if (a) {
      if (ctx.exactFor === a.name) continue; // the caller says so already
      if (a.calcs.some((x) => x.id === c.id)) {
        approvedAs.push(a.name);
        notes.push(`This computes "${a.name}" the same way as its approved query (grouping, dates or other columns differ). A figure from it can be called ${a.name}.`);
      } else {
        notes.push(a.hasQuery
          ? `This query computes something it calls "${c.name}", but not the way the approved definition of "${a.name}" does. Use the approved query (sift_definitions gives it), or give this figure another name and tell the person it is not the approved "${a.name}".`
          : `This query computes something it calls "${c.name}". "${a.name}" has an approved definition, a condition on a file, and this is not it. Tell the person the figure does not come from the approved definition.`);
      }
      continue;
    }

    const term = (store.terms[c.key] ??= { name: c.name, versions: [] });
    if (term.ignored) continue;
    const known = term.versions.find((v) => v.id === c.id);
    const others = term.versions.filter((v) => v.id !== c.id);
    if (known) {
      known.uses++;
      known.last = at;
      known.query = query.slice(0, 20_000);
      known.where = [usedIn, ...known.where.filter((w) => w !== usedIn)].slice(0, 5);
    } else {
      term.versions.push({ id: c.id, calc: c.calc, over: c.over, query: query.slice(0, 20_000), first: at, last: at, uses: 1, where: [usedIn] });
    }

    if (term.settled && term.settled !== c.id) {
      const kept = term.versions.find((v) => v.id === term.settled);
      if (kept) notes.push(`The person settled what "${term.name}" means: ${show(kept)}. This query computes "${c.name}" another way. Use the settled version, or ask the person now whether the meaning has changed.`);
      continue;
    }
    // A new way of computing a name that is already in use: ask, once.
    const inUse = others.filter((v) => v.uses >= ESTABLISHED).sort((x, y) => (x.last < y.last ? 1 : -1))[0];
    if (!known && inUse) {
      notes.push([
        `"${term.name}" has been computed another way before.`,
        `Before (${inUse.uses} times, last on ${day(inUse.last)}, in ${inUse.where.join(", ")}): ${show(inUse)}.`,
        `Now: ${show({ ...inUse, calc: c.calc, over: c.over })}.`,
        `Ask the person now, before you report this figure: is this a new definition of "${term.name}", a different term that needs its own name, or a mistake? Then record the answer with sift_terms (settle).`,
      ].join("\n"));
      continue;
    }
    const current = known ?? term.versions[term.versions.length - 1];
    if (!term.offered && !term.settled && others.length === 0 && current.uses === OFFER_AT) {
      term.offered = true;
      notes.push(`"${term.name}" has now been computed the same way ${OFFER_AT} times: ${show(current)}. When you finish this task, offer once to make it an approved definition (sift_terms with propose). If the person says it is not one of their terms, record that with sift_terms (settle, ignore).`);
    }
  }

  // The same calculation under two names.
  for (const c of calcs) {
    if (approved.some((x) => x.key === c.key) || store.terms[c.key]?.ignored) continue;
    const twin = Object.entries(store.terms).find(([k, t]) => k !== c.key && !t.ignored && t.versions.some((v) => v.id === c.id && v.uses >= ESTABLISHED));
    const mine = store.terms[c.key]?.versions.find((v) => v.id === c.id);
    if (twin && mine && mine.uses === 1) notes.push(`"${c.name}" is computed exactly as "${twin[1].name}" has been. If they are one term, use one name.`);
  }
  return { notes, approvedAs };
}

// ---- What the person decided -----------------------------------------------

export type Settle = { name: string; keep?: string; ignore?: boolean; rename?: { id: string; to: string } };

/** Record a person's answer about a term. */
export function settle(store: TermStore, s: Settle): string {
  const key = termKey(s.name ?? "");
  const term = store.terms[key];
  if (!term) throw new Error(`No term called "${s.name}" has been seen. Seen: ${Object.values(store.terms).map((t) => `"${t.name}"`).join(", ") || "none"}.`);
  const asked = [s.keep !== undefined, s.ignore === true, s.rename !== undefined].filter(Boolean).length;
  if (asked !== 1) throw new Error("settle takes one of keep (a version's id), ignore: true, or rename: {id, to}.");
  const ids = term.versions.map((v) => v.id).join(", ");
  if (s.ignore) {
    term.ignored = true;
    return `"${term.name}" is marked as not a term. Sift will say nothing more about it.`;
  }
  if (s.keep !== undefined) {
    if (!term.versions.some((v) => v.id === s.keep)) throw new Error(`"${term.name}" has no version ${s.keep}. It has: ${ids}.`);
    term.settled = s.keep;
    return `"${term.name}" is settled as version ${s.keep}. Sift will say so when it is computed another way. To make it an approved definition, propose it.`;
  }
  const r = s.rename!;
  const i = term.versions.findIndex((v) => v.id === r.id);
  if (i === -1) throw new Error(`"${term.name}" has no version ${r.id}. It has: ${ids}.`);
  const to = termKey(r.to ?? "");
  if (to === "" || to === key) throw new Error("rename.to must be another name.");
  const [moved] = term.versions.splice(i, 1);
  const target = (store.terms[to] ??= { name: r.to, versions: [] });
  if (!target.versions.some((v) => v.id === moved.id)) target.versions.push(moved);
  if (term.settled === moved.id) delete term.settled;
  if (term.versions.length === 0) delete store.terms[key];
  return `That version is now recorded as "${target.name}". Use that name for it from now on.`;
}

export type TermLine = {
  name: string;
  status: "in use" | "two versions" | "settled" | "not a term";
  versions: Array<{ id: string; calc: string; over: string; uses: number; first: string; last: string; where: string[]; settled?: true }>;
};

export function listTerms(store: TermStore): TermLine[] {
  return Object.values(store.terms).map((t) => ({
    name: t.name,
    status: t.ignored ? "not a term" as const : t.settled ? "settled" as const : t.versions.filter((v) => v.uses >= ESTABLISHED).length > 1 || (t.versions.length > 1 && t.versions.some((v) => v.uses >= ESTABLISHED)) ? "two versions" as const : "in use" as const,
    versions: t.versions.map((v) => ({ id: v.id, calc: v.calc, over: v.over, uses: v.uses, first: day(v.first), last: day(v.last), where: v.where, ...(t.settled === v.id ? { settled: true as const } : {}) })),
  }));
}

/** The names of terms that have two versions in use and no answer yet. */
export function openConflicts(store: TermStore): string[] {
  return listTerms(store).filter((t) => t.status === "two versions").map((t) => t.name);
}

/** A seen term as a definition ready to propose: the query it was last seen
 * in, word for word. The person approves it like any other proposal. */
export function asProposal(store: TermStore, name: string, id?: string): { name: string; definition: Definition } {
  const term = store.terms[termKey(name)];
  if (!term) throw new Error(`No term called "${name}" has been seen.`);
  const pick = id ?? term.settled ?? (term.versions.length === 1 ? term.versions[0].id : undefined);
  if (!pick) throw new Error(`"${term.name}" has ${term.versions.length} versions (${term.versions.map((v) => v.id).join(", ")}). Ask the person which one, then pass its id.`);
  const v = term.versions.find((x) => x.id === pick);
  if (!v) throw new Error(`"${term.name}" has no version ${pick}.`);
  return {
    name: term.name,
    definition: {
      query: v.query,
      note: `Computed as ${v.calc}. Seen in use ${v.uses} time${v.uses === 1 ? "" : "s"}, first on ${day(v.first)}.`,
      source: `Seen in use: ${v.where.join(", ")}`,
    },
  };
}
