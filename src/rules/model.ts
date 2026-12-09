// The rules page: what it shows and what it saves. No React and no browser
// APIs here, so every part is tested in model.test.ts, and the counts are
// checked against the agent tool's on the answer-key files.

import {
  cellToDay, dateFields, evaluate, makeContext, nearMatches, numberFields, prefixFields, textTargets, usesDates,
  validateSingleCondition, type Condition, type Op, type RowView,
} from "../agent/conditions";
import { expandCondition, normaliseQuery, type Definition } from "../agent/definitions";
import { describeCondition, describeSetting, SETTING_KEYS } from "../agent/describe";
import { checkProposals, dropProposals, mergeApproved, type Proposals } from "../agent/proposalscore";
import { checkRules } from "../agent/rulescheck";
import { isShownFormOf } from "../agent/shown";
import type { RowRule, Rules } from "../agent/types";
import { isBlank } from "../lib/normalize";
import { cellNumber } from "../lib/numbers";
import type { Dataset } from "../lib/types";

// --- Counting ---------------------------------------------------------------

export type Count = {
  count: number;
  of: number;
  /** One decimal, e.g. "44.5%". */
  pct: string;
  /** Things the person should know about how the number was reached. */
  notes: string[];
};

/** Why a row has no number. */
export type NoCount = { why: "no_file" | "needs_date" | "error"; message: string };

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
const many = (n: number, one: string, more: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : more}`;

/** The same lookup the agent tool uses: exact, then ignoring case, then the
 * cut form Sift shows for a very long name. */
export function columnIndex(ds: Dataset, name: string): number {
  const exact = ds.columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  const loose = ds.columns.findIndex((c) => c.toLowerCase() === lower);
  if (loose !== -1) return loose;
  return ds.columns.findIndex((c) => isShownFormOf(c, name));
}

/**
 * Count the rows that meet a condition. The condition holds plain column
 * names and no definitions (expand it first). Runs the agent tool's own
 * evaluate, so the page and the tool give the same number.
 */
export function countRows(ds: Dataset, where: Condition, asOf: string | null): Count | NoCount {
  try {
    validateSingleCondition(where, (c) => columnIndex(ds, c) !== -1, "where");
  } catch (e) {
    return { why: "error", message: plain(e) };
  }
  if (asOf === null && usesDates(where)) {
    return { why: "needs_date", message: "This tests a date, so it needs a day to count from. Set one above." };
  }
  const cond = prefixFields(where, "left");
  const ctx = makeContext(asOf ?? undefined);
  let count = 0;
  for (const row of ds.rows) {
    const view: RowView = { self: "left", matched: true, get: (_side, column) => [row[columnIndex(ds, column)] ?? ""] };
    if (evaluate(cond, view, ctx)) count++;
  }
  const column = (f: string) => { const i = columnIndex(ds, f); return ds.rows.map((r) => r[i] ?? ""); };
  const notes: string[] = [];
  for (const f of dateFields(where)) {
    const bad = column(f).filter((v) => cellToDay(v) === undefined).length;
    if (bad) notes.push(`${many(bad, "value", "values")} in ${f} ${bad === 1 ? "is not a date" : "are not dates"} Sift can read, so ${bad === 1 ? "it never passes" : "they never pass"} a date test.`);
  }
  for (const f of numberFields(where)) {
    const bad = column(f).filter((v) => !isBlank(v) && cellNumber(v) === null).length;
    if (bad) notes.push(`${many(bad, "value", "values")} in ${f} ${bad === 1 ? "is not a number" : "are not numbers"} Sift can read, so ${bad === 1 ? "it never passes" : "they never pass"} a number test.`);
  }
  for (const [f, targets] of textTargets(where)) {
    const near = nearMatches(column(f), targets);
    if (near) notes.push(`${many(near, "value", "values")} in ${f} ${near === 1 ? "matches" : "match"} only when capitals or spaces are ignored, so ${near === 1 ? "it is" : "they are"} not counted.`);
  }
  const of = ds.rows.length;
  return { count, of, pct: pct(of === 0 ? 0 : count / of), notes };
}

export const isCount = (c: Count | NoCount | undefined): c is Count => c !== undefined && "count" in c;

function plain(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).replace(/^where[\w.[\]]*:? /, "").replace(/^the file has/, "The file has");
}

// --- Rows -------------------------------------------------------------------

export type Kind = "definition" | "row_rule" | "setting";

export type Side = {
  /** Plain English. */
  text: string;
  count?: Count | NoCount;
};

export type Row = {
  /** definition:active, rule:has an owner, setting:key_fields. */
  ref: string;
  kind: Kind;
  name: string;
  /** new: proposed, not in the rules file. changes: proposed, replaces what
   * is there. approved: in the rules file, nothing proposed against it. */
  status: "new" | "changes" | "approved";
  /** What the rules file says now. */
  now?: Side;
  /** What is proposed. */
  next?: Side;
  note?: string;
  source?: string;
  /** The day it was approved, for a definition that carries one. */
  approvedOn?: string;
  /** What the count is of: rows that meet a definition, rows that break a rule. */
  what: string;
  /** The column it tests, or "Several columns", or "Settings". */
  group: string;
  /** For a change: how far the number moved, as a share of the file. */
  moved: number;
  /** The raw condition behind next (or now), for the editor. */
  condition?: unknown;
};

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
  return v;
}

/** The columns a plain condition reads. */
export function fieldsOf(c: unknown, out = new Set<string>()): Set<string> {
  if (!isObject(c)) return out;
  for (const key of ["all", "any"] as const) if (Array.isArray(c[key])) (c[key] as unknown[]).forEach((x) => fieldsOf(x, out));
  if ("not" in c) fieldsOf(c.not, out);
  if (Array.isArray(c.days_between)) c.days_between.forEach((f) => out.add(String(f)));
  if (typeof c.field === "string") out.add(c.field);
  return out;
}

function groupOf(expanded: Condition | null): string {
  if (!expanded) return "Other";
  const fields = [...fieldsOf(expanded)];
  return fields.length === 1 ? fields[0] : fields.length === 0 ? "Other" : "Several columns";
}

/** What a definition means, for the page: its condition, its query, or both. */
function definitionText(d: Definition): string {
  const query = d.query === undefined ? "" : d.query.replace(/\s+/g, " ").trim();
  if (d.where === undefined) return `the result of this query: ${query}`;
  return describeCondition(d.where) + (query ? ` (approved query: ${query})` : "");
}

const meaningOf = (d: Definition) => ({ where: d.where ?? null, query: d.query === undefined ? null : normaliseQuery(d.query) });

export type Loaded = {
  /** The rules file as written, never expanded, so saving keeps it as the person wrote it. */
  rules: Rules;
  proposals: Proposals;
  data: Dataset | null;
  /** "Today" for date tests: the rules file's as_of unless the person set one. */
  asOf: string | null;
};

/** Every rule the page shows: what is approved, what is proposed, and the
 * count of each on the data file. */
export function buildRows({ rules, proposals, data, asOf }: Loaded): Row[] {
  const merged: Rules = { ...rules, definitions: { ...(rules.definitions ?? {}), ...(proposals.definitions ?? {}) } };
  const expand = (raw: unknown, from: Rules): Condition | NoCount => {
    try {
      return expandCondition(raw, from, "single").condition;
    } catch (e) {
      return { why: "error", message: plain(e) };
    }
  };
  const count = (c: Condition | NoCount, negate = false): Count | NoCount => {
    if ("why" in c) return c;
    if (!data) return { why: "no_file", message: "Open a data file to see the number." };
    return countRows(data, negate ? { not: c } : c, asOf);
  };
  const moved = (a?: Count | NoCount, b?: Count | NoCount) => (isCount(a) && isCount(b) && b.of > 0 ? Math.abs(b.count - a.count) / b.of : 0);
  const rows: Row[] = [];

  const defNames = [...new Set([...Object.keys(proposals.definitions ?? {}), ...Object.keys(rules.definitions ?? {})])];
  for (const name of defNames) {
    const cur = rules.definitions?.[name];
    const prop = proposals.definitions?.[name];
    const pending = prop && (!cur || !same(meaningOf(cur), meaningOf(prop)));
    const curX = cur ? expand({ definition: name }, rules) : null;
    const propX = pending ? expand({ definition: name }, merged) : null;
    const now: Side | undefined = cur ? { text: definitionText(cur), count: count(curX!) } : undefined;
    const next: Side | undefined = pending ? { text: definitionText(prop), count: count(propX!) } : undefined;
    const shown = (pending ? prop : cur)!;
    const x = pending ? propX : curX;
    rows.push({
      ref: `definition:${name}`, kind: "definition", name,
      status: !pending ? "approved" : cur ? "changes" : "new",
      ...(now ? { now } : {}), ...(next ? { next } : {}),
      ...(shown.note ? { note: shown.note } : {}), ...(shown.source ? { source: shown.source } : {}),
      ...(!pending && cur?.approved ? { approvedOn: cur.approved } : {}),
      what: "rows meet it",
      group: groupOf(x && !("why" in x) ? x : null),
      moved: moved(now?.count, next?.count),
      condition: shown.where,
    });
  }

  const ruleNames = [...new Set([...(proposals.row_rules ?? []).map((r) => r.name), ...(rules.row_rules ?? []).map((r) => r.name)])];
  for (const name of ruleNames) {
    const cur = (rules.row_rules ?? []).find((r) => r.name === name);
    const prop = (proposals.row_rules ?? []).find((r) => r.name === name);
    const pending = prop && (!cur || !same(cur.must, prop.must));
    const curX = cur ? expand(cur.must, rules) : null;
    const propX = pending ? expand(prop.must, merged) : null;
    const now: Side | undefined = cur ? { text: describeCondition(cur.must), count: count(curX!, true) } : undefined;
    const next: Side | undefined = pending ? { text: describeCondition(prop.must), count: count(propX!, true) } : undefined;
    const shown = (pending ? prop : cur)!;
    const x = pending ? propX : curX;
    rows.push({
      ref: `rule:${name}`, kind: "row_rule", name,
      status: !pending ? "approved" : cur ? "changes" : "new",
      ...(now ? { now } : {}), ...(next ? { next } : {}),
      ...(shown.note ? { note: shown.note } : {}),
      what: "rows break it",
      group: groupOf(x && !("why" in x) ? x : null),
      moved: moved(now?.count, next?.count),
      condition: shown.must,
    });
  }

  const settings = rules as Raw;
  const keys = [...new Set([...Object.keys(proposals.settings ?? {}), ...SETTING_KEYS.filter((k) => settings[k] !== undefined)])];
  for (const key of keys) {
    const cur = settings[key];
    const prop = proposals.settings?.[key];
    const pending = prop !== undefined && (cur === undefined || !same(cur, prop));
    const side = (value: unknown): Side => {
      const c = settingCount(key, value, data);
      return { text: describeSetting(key, value), ...(c ? { count: c } : {}) };
    };
    const now = cur !== undefined ? side(cur) : undefined;
    const next = pending ? side(prop) : undefined;
    rows.push({
      ref: `setting:${key}`, kind: "setting", name: key.replace(/_/g, " "),
      status: !pending ? "approved" : cur !== undefined ? "changes" : "new",
      ...(now ? { now } : {}), ...(next ? { next } : {}),
      what: key === "allowed_stages" ? "values are not on the list" : key === "key_fields" ? "rows have one of them blank" : "",
      group: "Settings",
      moved: moved(now?.count, next?.count),
    });
  }
  return rows;
}

/** The two settings that have an obvious number on a file. */
function settingCount(key: string, value: unknown, data: Dataset | null): Count | undefined {
  if (!data || !Array.isArray(value)) return undefined;
  const of = data.rows.length;
  if (key === "allowed_stages") {
    const i = [columnIndex(data, "stage"), columnIndex(data, "status")].find((x) => x !== -1);
    if (i === undefined) return undefined;
    const allowed = new Set(value.map(String));
    const n = data.rows.filter((r) => !isBlank(r[i] ?? "") && !allowed.has(r[i])).length;
    return { count: n, of, pct: pct(of ? n / of : 0), notes: [] };
  }
  if (key === "key_fields") {
    const idx = value.map((f) => columnIndex(data, String(f)));
    if (idx.includes(-1)) return undefined;
    const n = data.rows.filter((r) => idx.some((i) => isBlank(r[i] ?? ""))).length;
    return { count: n, of, pct: pct(of ? n / of : 0), notes: [] };
  }
  return undefined;
}

/** Settings in the rules file the page has no plain words for. They are kept as they are. */
export function otherSettings(rules: Rules): string[] {
  return Object.keys(rules).filter((k) => !SETTING_KEYS.includes(k) && k !== "definitions" && k !== "row_rules");
}

// --- Ordering, finding, grouping --------------------------------------------

export const isPending = (r: Row) => r.status !== "approved";

/** What needs a look, most surprising first: changes by how far the number
 * moved, then new ones in the order they were proposed. */
export function bySurprise(rows: Row[]): Row[] {
  const changes = rows.filter((r) => r.status === "changes").sort((a, b) => b.moved - a.moved);
  return [...changes, ...rows.filter((r) => r.status === "new")];
}

export function search(rows: Row[], query: string): Row[] {
  const q = query.trim().toLowerCase();
  if (q === "") return rows;
  return rows.filter((r) => [r.name, r.now?.text, r.next?.text, r.note, r.source, r.group].some((t) => t?.toLowerCase().includes(q)));
}

/** Rows under the column they test. Settings last, the rest by size then name. */
export function byColumn(rows: Row[]): Array<{ group: string; rows: Row[] }> {
  const map = new Map<string, Row[]>();
  for (const r of rows) map.set(r.group, [...(map.get(r.group) ?? []), r]);
  const last = ["Several columns", "Other", "Settings"];
  return [...map].map(([group, rows]) => ({ group, rows })).sort((a, b) =>
    last.indexOf(a.group) - last.indexOf(b.group) || b.rows.length - a.rows.length || a.group.localeCompare(b.group));
}

// --- Editing ----------------------------------------------------------------

const EDITED = "Edited on the rules page";

/** Put a condition a person wrote on the page into the proposals, in place of
 * what was proposed (or as a change to what is approved). It still has to be
 * approved like any other. */
export function proposeCondition(loaded: Pick<Loaded, "rules" | "proposals">, ref: string, condition: unknown): Proposals {
  const p = structuredClone(loaded.proposals);
  const [kind, ...rest] = ref.split(":");
  const name = rest.join(":");
  if (kind === "definition") {
    const before = p.definitions?.[name] ?? loaded.rules.definitions?.[name];
    const d: Definition = { where: condition, ...(before?.query !== undefined ? { query: before.query } : {}), ...(before?.note && same(before.where, condition) ? { note: before.note } : {}), source: EDITED };
    p.definitions = { ...(p.definitions ?? {}), [name]: d };
  } else if (kind === "rule") {
    const rule: RowRule = { name, must: condition as Condition };
    p.row_rules = [...(p.row_rules ?? []).filter((r) => r.name !== name), rule];
  } else throw new Error("Only a definition or a row rule has a condition to edit.");
  return checkProposals(p, "The edit", Object.keys(loaded.rules.definitions ?? {}));
}

/** The number a condition would give if it were used, before anything is
 * proposed: what the editor shows as the person types. */
export function previewCount({ rules, proposals, data, asOf }: Loaded, kind: "definition" | "rule", condition: unknown): Count | NoCount {
  if (!data) return { why: "no_file", message: "Open a data file to see the number." };
  const merged: Rules = { ...rules, definitions: { ...(rules.definitions ?? {}), ...(proposals.definitions ?? {}) } };
  let expanded: Condition;
  try {
    expanded = expandCondition(condition, merged, "single").condition;
  } catch (e) {
    return { why: "error", message: plain(e) };
  }
  return countRows(data, kind === "rule" ? { not: expanded } : expanded, asOf);
}

/** A name for a new definition or rule: said plainly when it won't do. */
export function nameProblem(name: string, kind: "definition" | "rule", rows: Row[]): string | null {
  if (name.trim() === "") return "Give it a name.";
  if (name !== name.trim()) return "The name can't start or end with a space.";
  if (rows.some((r) => r.ref === `${kind}:${name}`)) return `There is already a ${kind === "rule" ? "rule" : "definition"} called "${name}". Edit that one.`;
  return null;
}

// The editor handles the common shape: one test, or several joined by "and"
// or by "or". Anything else is edited as written.

export type Test = { field: string; op: Op; text: string; was?: unknown };
export type Simple = { join: "all" | "any"; tests: Test[] };

export const OP_WORDS: Array<[Op, string]> = [
  ["eq", "is"], ["neq", "is not"], ["in", "is one of"], ["not_in", "is none of"],
  ["blank", "is blank"], ["not_blank", "is filled in"],
  ["gt", "is more than"], ["gte", "is at least"], ["lt", "is less than"], ["lte", "is at most"],
  ["within_days", "is in the last (days)"], ["older_than_days", "is more than (days) ago"], ["due_within_days", "is in the next (days)"],
];
const NO_VALUE: Op[] = ["blank", "not_blank"];
const NUMBER: Op[] = ["gt", "gte", "lt", "lte", "within_days", "older_than_days", "due_within_days"];
export const needsValue = (op: Op) => !NO_VALUE.includes(op);

const isLeaf = (c: unknown): c is { field: string; op: Op; value?: unknown } =>
  isObject(c) && typeof c.field === "string" && typeof c.op === "string" && OP_WORDS.some(([o]) => o === c.op);

/** A condition as the editor's rows, or null when it is too involved for them. */
export function toSimple(c: unknown): Simple | null {
  const test = (x: { field: string; op: Op; value?: unknown }): Test => ({
    field: x.field, op: x.op, was: x.value,
    text: Array.isArray(x.value) ? x.value.join(", ") : x.value === undefined ? "" : String(x.value),
  });
  if (isLeaf(c)) return { join: "all", tests: [test(c)] };
  if (!isObject(c)) return null;
  for (const join of ["all", "any"] as const) {
    const list = c[join];
    if (Array.isArray(list) && list.length > 0 && list.every(isLeaf) && Object.keys(c).length === 1) return { join, tests: list.map(test) };
  }
  return null;
}

const isNumber = (s: string) => s.trim() !== "" && Number.isFinite(Number(s));

/** The editor's rows as a condition. A value that was a number stays a number
 * (so "is 0" still means the number 0); one typed fresh is text. The page
 * forgets `was` when the column or the test changes. */
export function fromSimple(s: Simple): Condition {
  const one = (t: Test, i: number): Condition => {
    const at = s.tests.length > 1 ? `Test ${i + 1}: ` : "";
    if (t.field.trim() === "") throw new Error(`${at}pick a column.`);
    if (!needsValue(t.op)) return { field: t.field, op: t.op };
    if (NUMBER.includes(t.op)) {
      if (!isNumber(t.text)) throw new Error(`${at}"${OP_WORDS.find(([o]) => o === t.op)![1]}" needs a number.`);
      return { field: t.field, op: t.op, value: Number(t.text) };
    }
    if (t.op === "in" || t.op === "not_in") {
      const parts = t.text.split(",").map((x) => x.trim()).filter((x) => x !== "");
      if (parts.length === 0) throw new Error(`${at}list the values, with commas between them.`);
      const wasNumbers = Array.isArray(t.was) && t.was.length > 0 && t.was.every((v) => typeof v === "number");
      return { field: t.field, op: t.op, value: wasNumbers && parts.every(isNumber) ? parts.map(Number) : parts };
    }
    if (t.text === "") throw new Error(`${at}type the value to compare with, or pick "is blank".`);
    return { field: t.field, op: t.op, value: typeof t.was === "number" && isNumber(t.text) ? Number(t.text) : t.text };
  };
  if (s.tests.length === 0) throw new Error("Add a test.");
  let tests: Condition[];
  try {
    tests = s.tests.map(one);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    throw new Error(m.charAt(0).toUpperCase() + m.slice(1));
  }
  return tests.length === 1 ? tests[0] : s.join === "all" ? { all: tests } : { any: tests };
}

// --- Saving -----------------------------------------------------------------

export type Decision = "yes" | "no";

export type Saved = {
  rulesText: string;
  proposalsText: string;
  rules: Rules;
  proposals: Proposals;
  approved: string[];
  rejected: string[];
};

/**
 * What the two files hold after saving: approved proposals moved into the
 * rules file and dated, rejected ones dropped, undecided ones left waiting.
 * Throws, changing nothing, if the rules would not load.
 */
export function save(loaded: Pick<Loaded, "rules" | "proposals">, decisions: Record<string, Decision>, today: string): Saved {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error("today must be a date like 2026-12-05.");
  const pending = new Set(buildRows({ ...loaded, data: null, asOf: null }).filter(isPending).map((r) => r.ref));
  const approved = Object.keys(decisions).filter((r) => decisions[r] === "yes" && pending.has(r));
  const rejected = Object.keys(decisions).filter((r) => decisions[r] === "no" && pending.has(r));
  const merged = mergeApproved(loaded.rules, loaded.proposals, approved, today);
  const proposals = dropProposals(merged.proposals, rejected);
  checkRules(structuredClone(merged.rules), "The rules after these changes");
  const text = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
  return { rulesText: text(merged.rules), proposalsText: text(proposals), rules: merged.rules, proposals, approved, rejected };
}

// --- Opening files ----------------------------------------------------------

export type Opened =
  | { is: "rules"; rules: Rules }
  | { is: "proposals"; raw: unknown }
  | { is: "not_json" };

/** Tell a rules file from a proposals file by what is in it. */
export function readJsonFile(text: string, name: string): Opened {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    if (/\.json$/i.test(name)) throw new Error(`${name} is not valid JSON.`);
    return { is: "not_json" };
  }
  if (isObject(parsed) && parsed.kind === "sift-proposals") return { is: "proposals", raw: parsed };
  if (isObject(parsed) && parsed.kind === "sift-result") throw new Error(`${name} is a Sift ledger, not a rules file.`);
  return { is: "rules", rules: checkRules(parsed, name, false) };
}

/** Proposals checked against the rules they build on. */
export function readProposals(raw: unknown, name: string, rules: Rules): Proposals {
  return checkProposals(structuredClone(raw), name, Object.keys(rules.definitions ?? {}));
}

export const EMPTY_PROPOSALS: Proposals = { kind: "sift-proposals" };
