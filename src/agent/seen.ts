import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
// Two files. The log (.sift/terms.json) holds names, query text and times, and
// changes as queries run: keep it out of version control. The answers file
// (sift.answers.json) holds only what a person decided, and changes only when
// they do: keep it in. Neither ever holds a row or a result value.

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
const SET_WORDS = new Set(["union", "intersect", "except", "minus"]);
const CLAUSE_WORD = new Set(["from", "having", ...CLAUSE_END]);
const FILTER_END = new Set(["having", "group", "order", "limit", "qualify", "union", "intersect", "except", "window", "offset", "fetch"]);

/** Names nobody means as a business term. */
const GENERIC = new Set([
  "n", "c", "x", "y", "v", "cnt", "count", "counts", "num", "number", "total", "totals", "sum", "avg", "average", "min", "max",
  "value", "val", "amount", "rows", "row_count", "rn", "row_num", "row_number", "rank", "id", "key", "name", "label", "type",
  "date", "day", "week", "month", "quarter", "year", "dt", "ts", "period", "bucket", "grp", "group", "result", "results", "pct", "percent", "share", "flag", "col", "cols", "column", "columns",
]);
/** One letter, with or without a number: m, d, d1. An alias, never a term. */
const throwaway = (key: string) => GENERIC.has(key) || /^[a-z]\d*$/.test(key);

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
  /** What two calculations are compared on. Absent when only the exact text can be. */
  shape?: Shape;
  marks?: Marks;
  /** How deep in the query it sits: 0 for its own final figures. */
  depth?: number;
  /** The fingerprint 0.15.0 and earlier gave it, when that left something out. */
  old?: string;
};

/** A calculation with what doesn't change its meaning set aside: table
 * aliases, and the order of the filters. */
type Shape = { calc: string; from: string; filters: string[] };

/** A shape in fingerprints, kept with each logged version so that no query is
 * read again to compare it. `v` is the way of reading that made them, and
 * `k` is empty for a version that only its exact text can be compared on. */
export type Marks = { v: number; k: string; f: string[] };
/** Raise this when shapeOf or namedCalculations would give another shape. */
const READING = 1;
const short = (t: string) => sha256Hex(t).slice(0, 12);
const marksOf = (x: Shape | undefined): Marks => (x ? { v: READING, k: short(`${x.calc}\n${x.from}`), f: x.filters.map(short) } : { v: READING, k: "", f: [] });

export const termKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const unquote = (t: string) => (/^["`].*["`]$/.test(t) ? t.slice(1, -1).replace(/""/g, '"') : t);
const simpleRef = (ts: Tok[]) => ts.length === 1 && (ts[0].quoted || /^[a-z0-9_$.]+$/.test(ts[0].t));

/** Words that can follow a table and are not an alias for it, in one dialect or another. */
const NOT_ALIAS = new Set(["join", "left", "right", "inner", "full", "cross", "outer", "natural", "on", "using", "lateral", "tablesample", "sample", "as", "anti", "semi", "asof", "any", "all", "global", "final", "only", "table", "unnest", "pivot", "unpivot", "at", "before", "for", "with", "use", "force", "ignore", "partition", "positional", "paste", "straight_join", "match_recognize", "window"]);
const JOIN_START = new Set(["join", "left", "right", "inner", "full", "cross"]);

/** Split filters on the ANDs that join them. One with an OR beside those ANDs
 * stays whole. The AND of a BETWEEN, or inside CASE ... END, joins nothing. */
function conjuncts(whole: Tok[], layers = 50): Tok[][] {
  // Brackets around the whole of it change nothing.
  let ts = whole;
  while (layers > 0 && ts.length > 2 && ts[0].t === "(" && !ts[0].quoted && ts.findIndex((x, i) => i > 0 && x.t === ")" && !x.quoted && x.depth === ts[0].depth) === ts.length - 1) { ts = ts.slice(1, -1); layers--; }
  if (ts.length === 0) return [];
  const d = ts.reduce((least, x) => Math.min(least, x.depth), Infinity);
  const out: Tok[][] = [[]];
  let cases = 0;
  let between = 0;
  for (const x of ts) {
    const word = x.quoted ? "" : x.t;
    if (word === "case") cases++;
    if (word === "end" && cases) cases--;
    if (x.depth === d && !cases) {
      if (word === "or" || word === "xor" || word === "||") return [ts];
      if (word === "between") between++;
      if (word === "and") {
        if (between) between--;
        else { out.push([]); continue; }
      }
    }
    out[out.length - 1].push(x);
  }
  const parts = out.filter((c) => c.length);
  return parts.length > 1 && layers > 0 ? parts.flatMap((c) => (c[0].t === "(" && !c[0].quoted ? conjuncts(c, layers - 1) : [c])) : parts;
}

/** Words that end part of an expression, so what follows is not a name for it. */
const NOT_OPERAND = new Set(["and", "or", "not", "is", "in", "like", "ilike", "between", "over", "distinct", "all", "case", "when", "then", "else", "by", "xor", "div", "mod", "at", "interval", "from"]);
const NAME = /^[a-z_][a-z0-9_$]*$/;

/**
 * FROM with its table aliases read out, or null when any part of it is not
 * plainly "table alias, table alias, join table alias on ...". Null is the
 * safe answer: the text is then compared as it is written, and Sift would
 * rather call two versions different than wrongly the same.
 */
function readFrom(from: Tok[], everything: Tok[]): { kept: Tok[]; alias: Map<string, string>; one: boolean } | null {
  if (from.length === 0 || [...everything, ...from].some((x) => !x.quoted && x.t === "select")) return null;
  const d = from[0].depth;
  const alias = new Map<string, string>();
  const tables: Tok[] = [];
  const kept: Tok[] = [];
  const is = (i: number, w: string) => from[i]?.depth === d && !from[i].quoted && from[i].t === w;
  const starts = (i: number) => i >= from.length || is(i, ",") || (from[i].depth === d && !from[i].quoted && JOIN_START.has(from[i].t));
  const last = (t: string) => unquote(t).split(".").pop()!;
  const all = [...everything, ...from];
  let i = 0;
  for (;;) {
    const t = from[i];
    if (!t || t.depth !== d || (t.quoted ? t.t[0] === "'" : !/^[a-z_][a-z0-9_$]*(\.[a-z_][a-z0-9_$]*)*$/.test(t.t) || NOT_ALIAS.has(t.t))) return null;
    kept.push(t);
    tables.push(t);
    i++;
    let name = last(t.t);
    if (is(i, "as")) {
      if (!from[i + 1] || !NAME.test(from[i + 1].t) || NOT_ALIAS.has(from[i + 1].t)) return null;
      name = from[i + 1].t;
      i += 2;
    } else if (!starts(i) && !is(i, "on") && !is(i, "using")) {
      // A bare word after a table is its alias when the query uses it as one,
      // or it is very short. Otherwise it may be a keyword that changes the join.
      const a = from[i];
      if (a.quoted || a.depth !== d || !NAME.test(a.t) || NOT_ALIAS.has(a.t) || !(a.t.length <= 3 || all.some((x) => !x.quoted && x.t.startsWith(`${a.t}.`)))) return null;
      name = a.t;
      i++;
    } else if (!alias.has(t.t)) alias.set(t.t, t.t); // no alias: the full name works too
    if (alias.has(name) && !(name === t.t && alias.get(name) === t.t)) return null;
    alias.set(name, t.t);
    if (is(i, "on") || is(i, "using")) while (i < from.length && !starts(i)) kept.push(from[i++]);
    if (i >= from.length) break;
    if (!starts(i)) return null;
    if (is(i, ",")) { kept.push(from[i++]); continue; }
    while (i < from.length && !is(i, "join")) {
      if (!JOIN_START.has(from[i].t) && !is(i, "outer")) return null;
      // INNER JOIN is JOIN, and LEFT OUTER JOIN is LEFT JOIN.
      if (!is(i, "inner") && !is(i, "outer")) kept.push(from[i]);
      i++;
    }
    if (!is(i, "join")) return null;
    kept.push(from[i++]);
  }
  if (new Set(tables.map((t) => t.t)).size !== tables.length) return null;
  // Uses of an alias this can't follow: on its own as in count(o), quoted, or
  // the same word as a table's name.
  for (const [a, t] of alias) {
    const own = a === t || a === last(t);
    if (!own && tables.some((x) => unquote(x.t) === a || last(x.t) === a)) return null;
    if (all.some((x) => !tables.includes(x) && (x.quoted ? x.t[0] !== "'" && unquote(x.t).split(".")[0].toLowerCase() === a : !own && x.t === a && !(from.includes(x) && !kept.includes(x))))) return null;
  }
  return { kept, alias, one: tables.length === 1 };
}

/** ON a.id = b.id and ON b.id = a.id are one condition. */
function sided(ts: Tok[]): Tok[] {
  const out = [...ts];
  const ref = (x?: Tok) => x !== undefined && !x.quoted && /^[a-z_].*\./.test(x.t);
  const edge = (x: Tok | undefined, words: string[]) => x === undefined || (!x.quoted && words.includes(x.t));
  for (let i = 1; i + 1 < out.length; i++) {
    if (out[i].t === "=" && ref(out[i - 1]) && ref(out[i + 1]) && edge(out[i - 2], ["on", "and", "("]) && edge(out[i + 2], ["and", ")", ",", ...JOIN_START]) && out[i - 1].t > out[i + 1].t) {
      [out[i - 1], out[i + 1]] = [out[i + 1], out[i - 1]];
    }
  }
  return out;
}

type Around = {
  /** The bodies of the WITH queries some tokens read from. */
  bodies: (ts: Tok[]) => string;
  /** What else the calculation is worked out from: other columns, window rules, grouping. */
  rest: Tok[][];
  qualify: Tok[];
  /** The grouping, when it decides which rows a HAVING keeps. */
  group: Tok[];
  /** Filters put on the figure after it is worked out, by the queries around it. */
  after: string[];
};

/** The parts of a calculation, written one way. */
function shapeOf(expr: Tok[], from: Tok[], where: Tok[], having: Tok[], around: Around): Shape {
  // A filter with a subquery in it has names of its own, so it is kept as
  // written. The others are read.
  const wheres = conjuncts(where);
  const whole = (ts: Tok[]) => ts.some((x) => !x.quoted && x.t === "select");
  const havings = conjuncts(having);
  const read = readFrom(from, [...expr, ...[...wheres, ...havings].filter((c) => !whole(c)).flat()]);
  const named = (x: Tok): Tok => {
    // A date in double quotes, as BigQuery allows.
    if (x.quoted) return x.t[0] === '"' && DATE.test(`'${unquote(x.t)}'`) ? { ...x, t: "'<date>'" } : x;
    if (x.t === "!=") return { ...x, t: "<>" };
    if (!read || !x.t.includes(".")) return x;
    // The longest prefix first: public.orders.id is the table public.orders.
    const cut = [...read.alias.keys()].filter((a) => x.t.startsWith(`${a}.`)).sort((a, b) => b.length - a.length)[0];
    if (cut === undefined) return x;
    const column = x.t.slice(cut.length + 1);
    return { ...x, t: read.one ? column : `${read.alias.get(cut)}.${column}` };
  };
  /** Text kept as written says which table each alias in it stands for. */
  const raw = (ts: Tok[]) => {
    const used = [...(read?.alias ?? [])].filter(([a, t]) => a !== t && ts.some((x) => { const w = unquote(x.t); return w === a || w.startsWith(`${a}.`); }));
    return `${textOf(ts)}${used.length ? ` [${used.map(([a, t]) => `${a} is ${t}`).sort().join(", ")}]` : ""}`;
  };
  // BigQuery's daily tables: _table_suffix between '20260101' and '20260131'.
  const daily = (ts: Tok[]) => (ts.some((x) => !x.quoted && x.t.split(".").pop() === "_table_suffix") ? ts.map((x) => (x.quoted && /^['"](19|20)\d\d(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])['"]$/.test(x.t) ? { ...x, t: "'<date>'" } : x)) : ts);
  const text = (ts: Tok[]) => (whole(ts) ? raw(ts) : textOf(daily(ts).map(named)));
  const withBodies = (ts: Tok[]) => [text(ts), around.bodies(ts)].filter(Boolean).join(" with ");
  const by = around.group.length ? ` for each ${text(around.group)}` : "";
  const filters = [
    ...wheres.map(withBodies),
    ...havings.map((c) => `having ${withBodies(c)}${by}`),
    ...(around.qualify.length ? [`${raw(around.qualify)}${by}`] : []),
    ...around.after,
  ].filter((f) => f !== "" && f !== "1 = 1" && f !== "true");
  const tables = new Set(read ? read.alias.values() : []);
  // A table's own name is not a column, so it is left as it is.
  const source = read ? textOf(sided(read.kept.map((x) => (tables.has(x.t) ? x : named(x))))) : textOf(from);
  const rest = [around.bodies([...expr, ...from]), ...around.rest.map(raw)].filter(Boolean).join(" | ");
  return { calc: text(expr), from: `${source}${rest ? ` | ${rest}` : ""}`, filters: [...new Set(filters)].sort() };
}

/**
 * How one calculation stands to another of the same name.
 *   same       the same tables, calculation and filters
 *   narrower   the same, with filters added: "orders" for one city
 *   different  anything else, including a filter dropped or changed
 */
export function relation(now: Calc, before: Calc): "same" | "narrower" | "different" {
  const [a, b] = [now.marks, before.marks];
  if (!a?.k || !b?.k) return now.id === before.id || now.old === before.id ? "same" : "different";
  if (a.k !== b.k || !b.f.every((f) => a.f.includes(f))) return "different";
  return a.f.length === b.f.length ? "same" : "narrower";
}

/** The filters one calculation has and another lacks. */
const added = (now: Calc, before: Calc) => (now.shape?.filters ?? []).filter((_, i) => !before.marks?.f.includes(now.marks!.f[i]));

/**
 * The named calculations in a query: every `<expression> AS <name>` in a
 * SELECT list, at any depth. A plain rename (`status AS stage`) is not a
 * calculation and is left out, as are throwaway names like n or total,
 * unless every name is asked for.
 */
export function namedCalculations(query: string, everyName = false): Calc[] {
  const key = `${everyName ? 1 : 0}${query}`;
  let calcs = lately.get(key);
  if (!calcs) {
    if (lately.size >= 100) lately.clear();
    lately.set(key, (calcs = readCalculations(query, everyName)));
  }
  return [...calcs];
}
const lately = new Map<string, Calc[]>();

function readCalculations(query: string, everyName: boolean): Calc[] {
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
  // Every way of writing one: a quoted name, a column list, AS MATERIALIZED.
  const named = new Map<string, Tok[]>();
  const withs: Array<{ name: string; from: number; to: number }> = [];
  const nameOf = (x: Tok) => (x.quoted ? (x.t[0] === "'" ? "" : unquote(x.t)) : x.t);
  for (let i = 0; i < ts.length; i++) {
    if (!(i > 0 && !ts[i - 1].quoted && ["with", ",", "recursive"].includes(ts[i - 1].t)) || nameOf(ts[i]) === "") continue;
    const word = (k: number, w: string) => ts[k] !== undefined && !ts[k].quoted && ts[k].t === w;
    const closing = (k: number) => { let j = k + 1; while (j < ts.length && !(ts[j].t === ")" && ts[j].depth === ts[k].depth)) j++; return j; };
    let j = i + 1;
    if (word(j, "(")) j = closing(j) + 1;
    if (!word(j, "as")) continue;
    j++;
    if (word(j, "not")) j++;
    if (word(j, "materialized")) j++;
    if (!word(j, "(")) continue;
    named.set(nameOf(ts[i]), [...ts.slice(i + 1, j).filter((x) => !["as", "not", "materialized"].includes(x.t)), ...ts.slice(j + 1, closing(j))]);
    withs.push({ name: nameOf(ts[i]), from: j, to: closing(j) });
  }
  const bodyOf = (from: Tok[], seen: Set<string>, known = ctes, name = (x: Tok) => (x.quoted ? "" : x.t)): string => {
    const parts: string[] = [];
    for (const x of from) {
      const n = name(x);
      if (known.has(n) && !seen.has(n)) {
        seen.add(n);
        const body = known.get(n)!;
        parts.push(`${n}: ${textOf(body)}`, bodyOf(body, seen, known, name));
      }
    }
    return parts.filter(Boolean).join(" ; ");
  };

  // Every SELECT, in one pass: where it ends, and its own words. It runs to
  // the bracket that closes it, the UNION after it, or the end.
  type Span = { s: number; end: number; d: number; own: number[]; parent?: Span; setAfter: boolean };
  const spans: Span[] = [];
  const open: Span[] = [];
  for (let i = 0; i < ts.length; i++) {
    const x = ts[i];
    const top = () => open[open.length - 1];
    while (top() && x.depth < top().d) open.pop()!.end = i;
    const starts = x.t === "select" && !x.quoted;
    // BigQuery: * EXCEPT (a) leaves out a column, and [OFFSET(1)] picks an item.
    if (!x.quoted && ((x.t === "except" && ts[i - 1]?.t === "*") || ts[i - 1]?.t === "[")) continue;
    if (top() && top().d === x.depth && !x.quoted && (starts || SET_WORDS.has(x.t))) {
      top().setAfter = true;
      open.pop()!.end = i;
    }
    if (starts) {
      const span: Span = { s: i, end: ts.length, d: x.depth, own: [], parent: top(), setAfter: false };
      spans.push(span);
      open.push(span);
    } else if (top() && top().d === x.depth && !x.quoted && CLAUSE_WORD.has(x.t)) top().own.push(i);
  }
  const selects = spans.map((span) => {
    const { s, end, d, own } = span;
    const at = (words: Set<string>, from: number) => own.find((i) => i >= from && words.has(ts[i].t)) ?? end;
    const fromAt = at(new Set(["from"]), s + 1);
    const fromEnd = fromAt < end ? at(CLAUSE_END, fromAt + 1) : end;
    const clause = (word: string, stop: Set<string>) => { const i = at(new Set([word]), fromAt); return i < end ? ts.slice(i + 1, at(new Set([...stop].filter((w) => w !== word)), i + 1)) : []; };
    return {
      span, s, end, d, fromAt, fromEnd,
      list: ts.slice(s + 1, fromAt),
      from: fromAt < end ? ts.slice(fromAt + 1, fromEnd) : [],
      where: clause("where", FILTER_END),
      having: clause("having", HAVING_END),
      group: clause("group", new Set([...HAVING_END, "having"])),
      qualify: clause("qualify", HAVING_END),
      window: clause("window", HAVING_END),
    };
  });
  const bySpan = new Map(selects.map((q) => [q.span, q]));
  type Select = (typeof selects)[number];

  const bodies = [...withs].sort((x, y) => y.from - x.from);
  const readersOf = new Map<string, Select[]>();
  for (const o of selects) for (const n of new Set(o.from.filter((x) => x.depth === o.d).map(nameOf))) readersOf.set(n, [...(readersOf.get(n) ?? []), o]);

  /** A filter on a query's results, without the alias it gave them. */
  const without = (o: Select, c: Tok[]): string => {
    const outer = o.from.filter((x) => x.depth === o.d);
    const one = !outer.some((x) => !x.quoted && (x.t === "," || x.t === "join"));
    const last = outer[outer.length - 1];
    if (!one || !last || c.some((x) => x.t === "select")) return textOf(c);
    return textOf(c.map((x) => (!x.quoted && x.t.startsWith(`${nameOf(last)}.`) ? { ...x, t: x.t.slice(nameOf(last).length + 1) } : x)));
  };

  /** The filters put on a query's figures by the queries that read from it. */
  const afterwards = (first: Select): string[] => {
    const out: string[] = [];
    const seen = new Set([first]);
    for (const q of seen) {
      const outer = q.span.parent && bySpan.get(q.span.parent);
      const body = bodies.find((w) => w.from < q.s && q.end <= w.to);
      const readers = body && (!outer || body.from > outer.s)
        ? (readersOf.get(body.name) ?? []).filter((o) => !(o.s > body.from && o.s < body.to))
        : outer && q.s > outer.fromAt && q.s < outer.fromEnd ? [outer] : [];
      for (const o of readers) {
        if (seen.has(o)) continue;
        seen.add(o);
        out.push(...[...conjuncts(o.where), ...conjuncts(o.having), ...(o.qualify.length ? [o.qualify] : [])].map((c) => `then ${without(o, c)}`));
      }
    }
    return out;
  };

  /** The columns of a list: what each is worked out from, and its name. The AS may be left out. */
  const columnsOf = (q: Select): Array<{ expr: Tok[]; name: Tok; as: boolean }> => {
    const out: Array<{ expr: Tok[]; name: Tok; as: boolean }> = [];
    let start = 0;
    for (let i = 0; i <= q.list.length; i++) {
      if (i < q.list.length && !(q.list[i].t === "," && q.list[i].depth === q.d)) continue;
      const item = q.list.slice(start, i);
      start = i + 1;
      if (item.length < 2) continue;
      const name = item[item.length - 1];
      const before = item[item.length - 2];
      if (name.depth !== q.d) continue;
      const as = before.t === "as" && !before.quoted && before.depth === q.d;
      if (as) { if (item.length > 2) out.push({ expr: item.slice(0, -2), name, as }); continue; }
      const bareName = name.quoted ? name.t[0] !== "'" : NAME.test(name.t) && name.t !== "end";
      const operand = before.quoted || before.t === ")" || before.t === "end" || (/^[a-z0-9_$.]+$/.test(before.t) && !NOT_OPERAND.has(before.t));
      if (bareName && operand) out.push({ expr: item.slice(0, -1), name, as });
    }
    return out;
  };

  /** What a query groups by, with GROUP BY 1 or an alias read as the column it
   * stands for, in one order. */
  const groupOf = (q: Select, columns: ReturnType<typeof columnsOf>): Tok[] => {
    const split = (list: Tok[], d: number) => {
      const parts: Tok[][] = [[]];
      for (const x of list) if (x.t === "," && x.depth === d) parts.push([]); else parts[parts.length - 1].push(x);
      return parts.filter((x) => x.length);
    };
    if (!q.group.length || !(q.having.length || q.qualify.length || q.list.some((x) => x.t === "over"))) return [];
    const named = (item: Tok[]) => columns.find((c) => c.name === item[item.length - 1])?.expr ?? item;
    const list = split(q.list, q.d).map(named);
    const by = split(q.group[0].t === "by" ? q.group.slice(1) : q.group, q.d);
    const all = by.length === 1 && by[0].length === 1 && by[0][0].t === "all";
    const real = (all ? list : by).map((g) => {
      if (g.length !== 1) return g;
      if (/^\d+$/.test(g[0].t)) return list.slice(0, Number(g[0].t)).some((x) => x[x.length - 1].t === "*") ? g : list[Number(g[0].t) - 1] ?? g;
      const c = columns.find((x) => nameOf(x.name) === nameOf(g[0]));
      return c && !c.expr.some((x) => nameOf(x).split(".").pop() === nameOf(g[0])) ? c.expr : g;
    });
    return real.map((g) => ({ g, t: textOf(g) })).sort((a, b) => (a.t < b.t ? -1 : 1)).flatMap(({ g }, i) => (i ? [{ t: ",", depth: q.d }, ...g] : g));
  };
  /** sum(sum(x)) OVER () is the total of everything, however it is grouped. */
  const grandTotal = (e: Tok[]) => e.every((x, i) => {
    if (x.t !== "over" || x.quoted) return true;
    if (e[i + 1]?.t !== "(" || e[i + 2]?.t !== ")" || e[i - 1]?.t !== ")") return false;
    let j = i - 2;
    while (j > 0 && !(e[j].t === "(" && e[j].depth === e[i - 1].depth)) j--;
    let k = j + 2; // the bracket of the inner call, which must be all there is
    while (k < e.length && !(e[k].t === ")" && e[k].depth === e[j].depth + 1)) k++;
    return e[j - 1]?.t === "sum" && ["sum", "count"].includes(e[j + 1]?.t) && e[j + 2]?.t === "(" && e[j + 3]?.t !== "distinct" && k === i - 2;
  });

  const out: Calc[] = [];
  const renamed: Array<{ key: string; depth: number }> = [];
  // A very large query gives more figures than are kept, so its own final
  // ones are read first and the steps inside it after.
  const place = new Map<Calc, number>();
  for (const q of [...selects].sort((a, b) => a.d - b.d)) {
    const { from, where, having, d } = q;
    const columns = columnsOf(q);
    if (!columns.length) continue;
    const overOf = (w: Tok[], h: Tok[]) => {
      const filters = [textOf(w), h.length ? `having ${textOf(h)}` : ""].filter(Boolean).join(" ");
      return [textOf(from), filters && `where ${filters}`, bodyOf(from, new Set())].filter(Boolean).join(" | ");
    };
    const over = overOf(where, having);
    // 0.15.0 read on past a UNION for a missing WHERE. What it logged that way
    // is still recognised.
    const leaked = (word: string, stop: Set<string>): Tok[] => {
      const next = (words: Set<string>, i: number) => { while (i < ts.length && ts[i].depth >= d && !(ts[i].depth === d && !ts[i].quoted && words.has(ts[i].t))) i++; return i; };
      const i = next(new Set([word]), q.fromAt);
      return i < ts.length && ts[i].t === word && ts[i].depth === d ? ts.slice(i + 1, next(stop, i + 1)) : [];
    };
    const before = q.span.setAfter && from.length ? overOf(where.length ? where : leaked("where", FILTER_END), having.length ? having : leaked("having", HAVING_END)) : over;
    const names = (e: Tok[], n: string) => e.some((x) => nameOf(x).split(".").pop() === n);
    // One column can be worked out from another by its name. One that holds its
    // own name, as in amount / 100 as amount, is about the table's column, and
    // so is any other use of that name.
    const items = new Map(columns.filter((c) => !names(c.expr, nameOf(c.name))).map((c) => [nameOf(c.name), c.expr]));
    const uses = (e: Tok[], seen: Set<string>): Tok[][] => e.flatMap((x) => {
      const n = nameOf(x);
      if (!items.has(n) || seen.has(n)) return [];
      seen.add(n);
      const body = items.get(n)!;
      return [[{ t: `${n} =`, depth: 0, quoted: true as const }, ...body], ...uses(body, seen)];
    });
    const overWindow = (e: Tok[]) => e.some((x, i) => x.t === "over" && !x.quoted && e[i + 1] && e[i + 1].t !== "(");
    const windowed = (e: Tok[]) => e.some((x) => x.t === "over" && !x.quoted);
    let after: string[] | undefined;
    const group = groupOf(q, columns);

    for (const c of columns) {
      const name = unquote(c.name.t);
      const key = termKey(name);
      if (simpleRef(c.expr) && termKey(unquote(c.expr[0].t).split(".").pop()!) !== key) renamed.push({ key, depth: d });
      const expr = c.expr.filter((x, k) => !(k === 0 && (x.t === "distinct" || x.t === "all")));
      if (!c.as || key === "" || key.length > 64 || (!everyName && throwaway(key)) || expr.length === 0 || simpleRef(expr)) continue;
      const calc = textOf(expr);
      after ??= afterwards(q);
      const rest = [
        ...uses([...expr, ...where, ...having, ...q.qualify], new Set([nameOf(c.name)])),
        ...(overWindow([...expr, ...q.qualify]) ? [q.window] : []),
        ...(windowed(expr) && !grandTotal(expr) && group.length ? [group] : []),
      ];
      const around: Around = {
        bodies: (t) => bodyOf(t, new Set(), named, nameOf),
        rest, qualify: q.qualify.length ? [{ t: "qualify", depth: d }, ...q.qualify] : [], group: having.length || q.qualify.length ? group : [], after,
      };
      // The fingerprint only moves for a query whose old one left something out.
      const subs = around.bodies([...expr, ...from, ...where, ...having, ...q.qualify]);
      const missed = [subs === bodyOf(from, new Set()) ? "" : subs, ...rest.map(textOf), textOf(around.qualify), ...after, around.group.length ? `by ${textOf(around.group)}` : ""].filter(Boolean).join(" | ");
      const old = short(`${calc}\n${before}`);
      const shape = shapeOf(expr, from, where, having, around);
      out.push({
        name, key, calc: calc.slice(0, 2000), over: [over, missed].filter(Boolean).join(" | ").slice(0, 4000), depth: d,
        id: missed ? short(`${calc}\n${over}\n${missed}`) : short(`${calc}\n${over}`),
        ...(missed || before !== over ? { old } : {}), shape, marks: marksOf(shape),
      });
      place.set(out[out.length - 1], q.s);
      if (out.length >= 40) break;
    }
    if (out.length >= 40) break;
  }
  // The query gives this name to another figure on the way out.
  return out.sort((a, b) => place.get(a)! - place.get(b)!).filter((c) => !renamed.some((r) => r.key === c.key && r.depth < (c.depth ?? 0)));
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
  /** Uses of this version with filters added, and what the latest ones were. */
  cuts?: { uses: number; filters: string[] };
  marks?: Marks;
};

export type SeenTerm = {
  name: string;
  versions: SeenVersion[];
  /** The version the person said is the one. */
  settled?: string;
  /** Settled by Sift, not a person: the version matches the approved query. */
  by_rule?: true;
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
  /** The names being followed, from the hooks file's watch. Others stay in the file and are not shown. */
  watch?: string[];
  /** The day the agent was last told an approved term can't be checked. */
  told?: Record<string, string>;
};

const empty = (): TermStore => ({ kind: "sift-terms", terms: {} });
/** A map with no inherited keys, so a column called "constructor" is only a name. */
const bare = <T>(o: Record<string, T> | undefined): Record<string, T> => Object.assign(Object.create(null), o);

/** What a person decided. Small, and it changes only when they decide. */
type Answers = {
  kind: "sift-answers";
  about: string;
  terms: Record<string, { name: string; ignored?: true; settled?: Pick<SeenVersion, "id" | "calc" | "over" | "query" | "first"> }>;
  changed?: TermStore["changed"];
  reread?: TermStore["reread"];
};

/** Where the answers sit: in the project folder when the log is in .sift/, else beside the log. */
export function answersFile(termsPath: string): string {
  const dir = dirname(termsPath);
  return join(basename(dir) === ".sift" ? dirname(dir) : dir, "sift.answers.json");
}

function parse(path: string, what: string): any {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error(`${path} is not valid JSON. It is Sift's record of ${what}; fix it or delete it to start again.`); }
}
const isMap = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

function readAnswers(path: string): Answers | undefined {
  if (!existsSync(path)) return undefined;
  const a = parse(path, "what you decided about your terms");
  if (!isMap(a) || a.kind !== "sift-answers" || !isMap(a.terms) || !Object.values(a.terms).every(isMap)) {
    throw new Error(`${path} is not a Sift answers file. It must hold "kind": "sift-answers".`);
  }
  for (const [key, t] of Object.entries(a.terms as Answers["terms"])) {
    const v = t.settled as Record<string, unknown> | undefined;
    if (typeof t.name !== "string" || (v !== undefined && (!isMap(v) || !["id", "calc", "over", "query", "first"].every((k) => typeof v[k] === "string")))) {
      throw new Error(`${path}: the answer for "${key}" is not complete. A term needs its name, and a settled one the id, calc, over, query and first of the version kept. Fix it, or delete that entry and answer again.`);
    }
  }
  a.terms = bare(a.terms);
  return a as Answers;
}

/** The log with the person's answers laid over it. Answers an older version
 * kept inside the log are read too, and move to their own file on the next write. */
export function readTerms(path: string): TermStore {
  let store = empty();
  if (existsSync(path)) {
    store = parse(path, "terms seen in use") as TermStore;
    if (!isMap(store) || store.kind !== "sift-terms" || !isMap(store.terms)) {
      throw new Error(`${path} is not a Sift terms file. It must hold "kind": "sift-terms".`);
    }
  }
  store.terms = bare(store.terms);
  const answers = readAnswers(answersFile(path));
  if (!answers) return store;
  for (const [key, a] of Object.entries(answers.terms)) {
    const term = (store.terms[key] ??= { name: a.name, versions: [] });
    delete term.by_rule;
    if (a.ignored) term.ignored = true; else delete term.ignored;
    if (a.settled) {
      const v = a.settled;
      if (!term.versions.some((x) => x.id === v.id)) term.versions.push({ ...v, last: v.first, uses: 0, where: [] });
      term.settled = v.id;
    } else delete term.settled;
  }
  if (answers.changed) store.changed = answers.changed;
  if (answers.reread) store.reread = answers.reread;
  return store;
}

/** Write a whole file at once, so a reader never sees half of it, and only
 * when it would change. */
function put(path: string, text: string, mode: number): void {
  if (existsSync(path)) {
    if (!statSync(path).isFile()) throw new Error(`${path} is not a file.`);
    if (readFileSync(path, "utf8") === text) return;
    if (lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a link to another file, so Sift won't write through it. Replace it with a real file.`);
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}

export function writeTerms(path: string, store: TermStore): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const answers: Answers = { kind: "sift-answers", about: "What you decided about your team's terms. Written by Sift. Keep it in version control.", terms: bare({}) };
  const file = answersFile(path);
  const before = readAnswers(file);
  const log: TermStore = { ...store, terms: bare({}) };
  delete log.changed;
  delete log.reread;
  for (const [key, term] of Object.entries(store.terms)) {
    const { settled, ignored, ...rest } = term;
    const theirs = settled !== undefined && !term.by_rule;
    const v = theirs ? term.versions.find((x) => x.id === settled) : undefined;
    if (ignored || v) {
      answers.terms[key] = { name: term.name, ...(ignored ? { ignored } : {}), ...(v ? { settled: { id: v.id, calc: v.calc, over: v.over, query: v.query, first: v.first } } : {}) };
      // The log may be deleted at any time; the version a person kept may not.
      // It is written once, so using the term does not change the answers file.
      const was = before?.terms[key]?.settled;
      if (v && was?.id === v.id) answers.terms[key].settled = was;
    }
    log.terms[key] = { ...rest, ...(settled !== undefined && !theirs ? { settled } : {}) };
  }
  if (store.changed && Object.keys(store.changed).length) answers.changed = store.changed;
  if (store.reread && Object.keys(store.reread).length) answers.reread = store.reread;
  // Answers first: if the second write fails, the old log still holds them.
  if (before || Object.keys(answers.terms).length || answers.changed || answers.reread) {
    answers.terms = Object.fromEntries(Object.entries(answers.terms).sort(([x], [y]) => (x < y ? -1 : 1)));
    put(file, JSON.stringify(answers, null, 2) + "\n", 0o600);
  }
  put(path, JSON.stringify(log, null, 2) + "\n", 0o600);
}

/** Two hooks can run at once. Hold a lock folder while one reads, changes and
 * writes the files. It sits with the answers, which every log here shares. A lock left by a crash is taken over after five seconds. */
export function withTerms<T>(path: string, change: (store: TermStore) => T): T {
  let lock = `${answersFile(path)}.lock`;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const until = Date.now() + 2000;
  for (;;) {
    try { mkdirSync(lock); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        // The project folder can't be written, so no answer can be either:
        // the log is all there is to guard.
        if (lock === `${path}.lock`) throw e;
        lock = `${path}.lock`;
        continue;
      }
      if (Date.now() > until) throw new Error(`${path} is in use by another Sift run.`);
      try { if (Date.now() - statSync(lock).mtimeMs > 5000) rmdirSync(lock); } catch { /* gone, or not ours to clear: try again */ }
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

/** For a name given at two depths, the outer figure is the one the query
 * returns; the inner one is a step on the way. */
const outermost = (calcs: Calc[]): Calc[] => calcs.filter((c) => !calcs.some((o) => o.key === c.key && (o.depth ?? 0) < (c.depth ?? 0)));

type Approved = { name: string; key: string; calcs: Calc[]; hasQuery: boolean; hasWhere: boolean };

/** The calculation an approved query makes: the one with the term's name, or
 * the only one it makes. None when Sift can't tell which it is. */
function approvedCalcs(name: string, query: string): Calc[] {
  const all = namedCalculations(query, true);
  const own = outermost(all.filter((c) => c.key === termKey(name)));
  return own.length ? own : all.length === 1 ? all : [];
}

function approvedTerms(rules: Rules | undefined): Approved[] {
  return Object.entries((rules?.definitions ?? {}) as Record<string, Definition>)
    .filter(([, d]) => d.approved !== undefined)
    .map(([name, d]) => ({ name, key: termKey(name), hasQuery: d.query !== undefined, hasWhere: d.where !== undefined, calcs: d.query ? approvedCalcs(name, d.query) : [] }));
}

/** A logged version as a calculation to compare. One logged by an older
 * version is read once, and its marks are kept with it from then on. */
function calcOf(v: SeenVersion): Calc {
  const m = v.marks;
  if (!(m?.v === READING && typeof m.k === "string" && Array.isArray(m.f))) {
    v.marks = marksOf(namedCalculations(v.query ?? "", true).find((c) => c.id === v.id || c.old === v.id)?.shape);
  }
  return { name: "", key: "", id: v.id, calc: v.calc, over: v.over, marks: v.marks };
}

/** Settle what the rules file already answers. A version computed the way the
 * approved query computes it is kept. A mark made this way goes when the
 * approved query changes; a person's answer never does. */
export function settleByRule(store: TermStore, rules: Rules | undefined): void {
  const approved = approvedTerms(rules);
  for (const [key, term] of Object.entries(store.terms)) {
    if (term.settled && !term.by_rule) continue;
    const a = approved.find((x) => x.key === key);
    const v = a && term.versions.find((x) => a.calcs.some((c) => relation(calcOf(x), c) === "same"));
    if (v) { term.settled = v.id; term.by_rule = true; } else if (term.by_rule) { delete term.settled; delete term.by_rule; }
  }
}

/** The names Sift follows: every name, or with a watch list the names on it
 * and the approved ones. */
const followed = (store: TermStore, key: string, approved: Approved[]) => !store.watch || store.watch.includes(key) || approved.some((a) => a.key === key);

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
  settleByRule(store, ctx.rules);
  const usedIn = ctx.title ? `"${ctx.title.slice(0, 80)}"` : ctx.tool;
  if (Object.getPrototypeOf(store.terms)) store.terms = bare(store.terms);
  const calcs = outermost(namedCalculations(query)).filter((c) => followed(store, c.key, approved));
  // A titled query, such as a dashboard question, is a named calculation too:
  // the title names what the whole query computes.
  if (ctx.title && termKey(ctx.title) && !throwaway(termKey(ctx.title)) && termKey(ctx.title).length <= 64 && followed(store, termKey(ctx.title), approved)) {
    const whole = textOf(tokens(normaliseQuery(query)));
    if (!calcs.some((c) => c.key === termKey(ctx.title!))) {
      calcs.push({ name: ctx.title, key: termKey(ctx.title), calc: "the whole query", over: whole.slice(0, 4000), id: sha256Hex(`title\n${whole}`).slice(0, 12) });
    }
  }

  for (const c of calcs) {
    // A name a person has approved is held to the approved version.
    const a = approved.find((x) => x.key === c.key);
    if (a && ctx.exactFor === a.name) continue; // the caller says so already
    if (a && a.calcs.length) {
      const how = a.calcs.map((x) => ({ x, r: relation(c, x) }));
      const cut = how.find((h) => h.r === "narrower");
      if (how.some((h) => h.r === "same")) {
        approvedAs.push(a.name);
        notes.push(`This computes "${a.name}" the same way as its approved query (grouping, dates or other columns differ). A figure from it can be called ${a.name}.`);
      } else if (cut) {
        notes.push(`This computes "${a.name}" the approved way for part of the records only. It adds: ${added(c, cut.x).join("; ").slice(0, 300)}. Say so beside the figure.`);
      } else {
        notes.push(`This query computes something it calls "${c.name}", but not the way the approved definition of "${a.name}" does. Use the approved query (sift_definitions gives it), or give this figure another name and tell the person it is not the approved "${a.name}".`);
      }
      continue;
    }

    const term = (store.terms[c.key] ??= { name: a?.name ?? c.name, versions: [] });
    if (term.ignored) continue;
    const ways = term.versions.map((v) => { const calc = calcOf(v); return { v, calc, r: relation(c, calc) }; });
    // The settled version is asked first: a cut of it is a cut of it, even
    // when that cut was logged as a version of its own before.
    const main = ways.find((w) => w.v.id === term.settled && w.r !== "different");
    const known = main ? (main.r === "same" ? main.v : undefined) : ways.find((w) => w.r === "same")?.v;
    // The same calculation with filters added is a cut of it, not a new meaning.
    const cutOf = known ? undefined : main ?? ways.find((w) => w.r === "narrower");
    if (cutOf) {
      const cuts = (cutOf.v.cuts ??= { uses: 0, filters: [] });
      const what = added(c, cutOf.calc).join(" and ").slice(0, 200);
      cuts.uses++;
      cuts.filters = [what, ...cuts.filters.filter((f) => f !== what)].slice(0, 5);
      cutOf.v.last = at;
    }
    const others = ways.filter((w) => w.r === "different").map((w) => w.v);
    if (known) {
      known.uses++;
      known.last = at;
      known.where = [usedIn, ...known.where.filter((w) => w !== usedIn)].slice(0, 5);
      // The kept query is the one its id is worked out from.
      if (known.id === c.id) known.query = query.slice(0, 20_000);
    } else if (!cutOf) {
      term.versions.push({ id: c.id, calc: c.calc, over: c.over, query: query.slice(0, 20_000), first: at, last: at, uses: 1, where: [usedIn], marks: c.marks ?? marksOf(undefined) });
    }
    const id = (known ?? cutOf?.v)?.id ?? c.id;

    // Approved, with nothing to compare a query against. Unless the person has
    // said which version is meant, say it can't be checked: once a day, and
    // never that it is wrong.
    if (a && !term.settled) {
      if (store.told && Object.hasOwn(store.told, c.key) && store.told[c.key] === day(at)) continue;
      (store.told ??= {})[c.key] = day(at);
      const why = a.hasQuery ? "its approved query gives no figure that name" : a.hasWhere ? "its definition is a condition on a file, with no approved query" : "it has no approved query";
      const best = [...term.versions].sort((x, y) => y.uses - x.uses)[0];
      notes.push(`Sift can't check this query against the approved definition of "${a.name}": ${why}. ${a.hasQuery ? "Run the approved query itself (sift_definitions with term gives it), or give this figure another name." : "Read the definition (sift_definitions with term) and compare it yourself before you use the name."}` +
        (!a.hasQuery && best.uses >= OFFER_AT ? ` It has been computed one way ${best.uses} times. When you finish this task, offer the person that query as the approved one (sift_terms with propose, id ${best.id}).` : ""));
      continue;
    }
    if (cutOf && (!term.settled || cutOf.v.id === term.settled)) continue;

    if (term.settled && term.settled !== id) {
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
    if (!term.offered && !term.settled && !a && others.length === 0 && current.uses === OFFER_AT) {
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
    delete term.settled;
    delete term.by_rule;
    return `"${term.name}" is marked as not a term. Sift will say nothing more about it.`;
  }
  if (s.keep !== undefined) {
    if (!term.versions.some((v) => v.id === s.keep)) throw new Error(`"${term.name}" has no version ${s.keep}. It has: ${ids}.`);
    term.settled = s.keep;
    delete term.by_rule;
    delete term.ignored;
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
  /** two versions: a person has to say which is meant. approved: the rules file has its query.
   * needs a query: approved, with no query to check others against. */
  status: "in use" | "two versions" | "settled" | "not a term" | "approved" | "needs a query";
  versions: Array<{ id: string; calc: string; over: string; uses: number; first: string; last: string; where: string[]; settled?: true | "by rule"; cuts?: { uses: number; filters: string[] } }>;
};

/** The versions that are not a cut of one seen before them, or the same as it. */
function distinct(t: SeenTerm): SeenVersion[] {
  if (t.versions.length < 2) return t.versions;
  const calcs = t.versions.map(calcOf);
  return t.versions.filter((_, i) => !calcs.some((c, j) => j < i && relation(calcs[i], c) !== "different"));
}

/** Every term followed. With the rules, a term they answer is not left open. */
export function listTerms(store: TermStore, rules?: Rules): TermLine[] {
  const approved = approvedTerms(rules);
  if (rules) settleByRule(store = structuredClone(store), rules);
  const status = (key: string, t: SeenTerm): TermLine["status"] => {
    if (t.ignored) return "not a term";
    const a = approved.find((x) => x.key === key);
    if (a?.hasQuery) return "approved";
    if (a) return "needs a query";
    if (t.settled) return "settled";
    const ways = distinct(t);
    return ways.length > 1 && ways.some((v) => v.uses >= ESTABLISHED) ? "two versions" : "in use";
  };
  return Object.entries(store.terms).filter(([key]) => followed(store, key, approved)).map(([key, t]) => ({
    name: t.name,
    status: status(key, t),
    versions: t.versions.map((v) => ({
      id: v.id, calc: v.calc, over: v.over, uses: v.uses, first: day(v.first), last: day(v.last), where: v.where,
      ...(t.settled === v.id ? { settled: t.by_rule ? "by rule" as const : true as const } : {}), ...(v.cuts ? { cuts: v.cuts } : {}),
    })),
  }));
}

/** The names of terms that have two versions in use and no answer yet. */
export function openConflicts(store: TermStore, rules?: Rules): string[] {
  return listTerms(store, rules).filter((t) => t.status === "two versions").map((t) => t.name);
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}...` : s);
const usesOf = (t: TermLine) => t.versions.reduce((n, v) => n + v.uses + (v.cuts?.uses ?? 0), 0);
const SHOW_TERMS = 5;
const SHOW_NAMES = 200;

/** What sift_terms answers. By default only what needs the person, the most
 * used first, short enough to read in a chat. One term in full by name; every
 * term as one line each with all. */
export function termsReport(store: TermStore, rules: Rules | undefined, ask: { name?: string; all?: boolean } = {}) {
  const lines = listTerms(store, rules).sort((a, b) => usesOf(b) - usesOf(a) || (a.name < b.name ? -1 : 1));
  if (ask.name !== undefined) {
    const hit = lines.filter((t) => termKey(t.name) === termKey(ask.name!));
    return { terms: hit, note: hit.length ? "This is everything Sift has noted for the term." : `No term called "${ask.name}" is followed. all: true lists the names.` };
  }
  const count = (s: TermLine["status"]) => lines.filter((t) => t.status === s).length;
  const hidden = Object.keys(store.terms).length - lines.length;
  const seen = {
    followed: lines.length, twoVersions: count("two versions"), needAQuery: count("needs a query"), inUse: count("in use"),
    settled: count("settled"), approved: count("approved"), notATerm: count("not a term"), ...(hidden ? { notOnTheWatchList: hidden } : {}),
  };
  if (ask.all) {
    return {
      seen,
      terms: lines.slice(0, SHOW_NAMES).map((t) => ({ name: t.name, status: t.status, versions: t.versions.length, uses: usesOf(t) })),
      ...(lines.length > SHOW_NAMES ? { more: lines.length - SHOW_NAMES } : {}),
      note: "Pass name for one term in full.",
    };
  }
  const waiting = [...lines.filter((t) => t.status === "two versions"), ...lines.filter((t) => t.status === "needs a query")];
  const terms = waiting.slice(0, SHOW_TERMS).map((t) => {
    const versions = [...t.versions].sort((a, b) => b.uses - a.uses);
    return {
      name: t.name, status: t.status,
      versions: versions.slice(0, 3).map((v) => ({ id: v.id, calc: cut(v.calc, 160), over: cut(v.over, 240), uses: v.uses, last: v.last, ...(v.settled ? { settled: v.settled } : {}), ...(v.cuts ? { cuts: v.cuts.uses } : {}) })),
      ...(versions.length > 3 ? { moreVersions: versions.length - 3 } : {}),
    };
  });
  const open = waiting.slice(0, SHOW_TERMS).filter((t) => t.status === "two versions").map((t) => t.name);
  const bare = waiting.slice(0, SHOW_TERMS).filter((t) => t.status === "needs a query").map((t) => t.name);
  const notes = [
    open.length ? `Two versions, not settled: ${open.join(", ")}. Ask the person which is meant, then record it with settle.` : "",
    bare.length ? `Approved with no query to check against: ${bare.join(", ")}. Offer the person the version that matches the definition (propose, with its id and rules).` : "",
    waiting.length > SHOW_TERMS ? `${waiting.length - SHOW_TERMS} more are waiting; the most used are shown first.` : "",
    waiting.length === 0 ? (lines.length ? "Nothing needs the person. all: true lists every term." : "No terms seen yet. They are noted as your queries name calculations, on the tools the hooks file gives a query for.") : "Pass name for one term in full, or all: true for every name.",
  ];
  return { seen, terms, note: notes.filter(Boolean).join(" ") };
}

/** A seen term as a definition ready to propose: the query it was last seen
 * in, word for word. The person approves it like any other proposal. For a term
 * approved with no query, it is that definition with the query added. */
export function asProposal(store: TermStore, name: string, id?: string, rules?: Rules): { name: string; definition: Definition } {
  const term = store.terms[termKey(name)];
  if (!term) throw new Error(`No term called "${name}" has been seen.`);
  const pick = id ?? term.settled ?? (term.versions.length === 1 ? term.versions[0].id : undefined);
  if (!pick) throw new Error(`"${term.name}" has ${term.versions.length} versions (${term.versions.map((v) => v.id).join(", ")}). Ask the person which one, then pass its id.`);
  const v = term.versions.find((x) => x.id === pick);
  if (!v) throw new Error(`"${term.name}" has no version ${pick}.`);
  const held = Object.entries((rules?.definitions ?? {}) as Record<string, Definition>).find(([n, d]) => termKey(n) === termKey(name) && d.approved !== undefined && d.query === undefined);
  if (held) {
    const { approved: _approved, ...rest } = held[1];
    return { name: held[0], definition: { ...rest, query: v.query } };
  }
  return {
    name: term.name,
    definition: {
      query: v.query,
      note: `Computed as ${v.calc}. Seen in use ${v.uses} time${v.uses === 1 ? "" : "s"}, first on ${day(v.first)}.`,
      source: `Seen in use: ${v.where.join(", ")}`,
    },
  };
}
