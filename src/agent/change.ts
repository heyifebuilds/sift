import { isBlank } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { evaluate, makeContext, prefixFields, usesDates, validateSingleCondition, type Condition, type RowView } from "./conditions";
import { expandCondition } from "./definitions";
import { pct } from "./exact";
import { looksPersonal } from "./profile";
import { columnIndex, readTable } from "./read";
import type { Rules } from "./types";

// Review a change. CI checks a change, not the whole codebase; this does the
// same for data. Given the records before and after some work, it says what
// changed and whether each change was allowed by the rules file and was what
// the work was meant to do.
//
// Read-only. It reads two files and writes nothing. It reports counts, field
// names, kinds of change and record IDs, never a cell value.

export type Expected = {
  /** The only fields the work may change. */
  fields?: string[];
  /** The only rows the work may change: a condition on the row as it was before. */
  where?: unknown;
  /** The most rows it may change. */
  max_rows?: number;
  /** May it add rows? Default no. */
  rows_added?: boolean;
  /** May it remove rows? Default no. */
  rows_removed?: boolean;
};

export type ChangeRequest = {
  before: string;
  after: string;
  /** The record ID column. Defaults to the rules file's row_id_field. */
  key?: string;
  expected?: Expected;
  asOf?: string;
  /** List record IDs even when they look personal. */
  allowPersonalFields?: boolean;
};

export type IdList = { count: number; ids: string[]; truncated: boolean; withheld?: string };

export type FieldChange = { field: string; rows: number; blankToValue: number; valueToBlank: number; valueToValue: number };

export type Problem = { what: string; count: number; records: IdList };

export type ChangeResult = {
  before: string;
  after: string;
  key: string;
  rows: { before: number; after: number; added: number; removed: number; changed: number; unchanged: number; changedPct: string };
  columns: { added: string[]; removed: string[] };
  fields: FieldChange[];
  /** Row rules, on rows in both files: how many passed before and fail now, and the other way. */
  rowRules: Array<{ name: string; newlyBroken: number; newlyMet: number; brokenInAdded: number }>;
  status: "pass" | "fail";
  /** Why it failed, each a plain sentence with the records behind it. */
  problems: Problem[];
  warnings: string[];
  summary: string;
  filesWritten: [];
};

export const MAX_IDS = 50;
const WITHHELD = "The record IDs look personal (emails, phones or names), so they are not listed. Pass allowPersonalFields only if the person agreed.";

function keyed(ds: Dataset, col: number, label: string): { rows: Map<string, string[]>; blank: number } {
  const rows = new Map<string, string[]>();
  let blank = 0;
  const twice = new Set<string>();
  for (const r of ds.rows) {
    const id = (r[col] ?? "").trim();
    if (id === "") { blank++; continue; }
    if (rows.has(id)) twice.add(id);
    else rows.set(id, r);
  }
  if (twice.size) {
    throw new Error(`${label} has ${twice.size.toLocaleString("en-GB")} record ID${twice.size === 1 ? "" : "s"} on more than one row, so a row can't be told from its copy. Review a change needs an ID that is unique. Count the repeats with sift_count duplicates.`);
  }
  return { rows, blank };
}

export async function reviewChange(req: ChangeRequest, rules: Rules = {}): Promise<ChangeResult> {
  const keyName = req.key ?? rules.row_id_field;
  if (!keyName) throw new Error("Review a change matches rows by record ID, so it needs key, or row_id_field in the rules file.");
  const [b, a] = [await readTable(req.before), await readTable(req.after)];
  const bk = columnIndex(b, keyName);
  const ak = columnIndex(a, keyName);
  if (bk === -1) throw new Error(`The before file has no column called "${keyName}". It has: ${b.columns.join(", ")}.`);
  if (ak === -1) throw new Error(`The after file has no column called "${keyName}". It has: ${a.columns.join(", ")}.`);
  const before = keyed(b, bk, "The before file");
  const after = keyed(a, ak, "The after file");
  const key = b.columns[bk];
  const asOf = req.asOf ?? rules.as_of;

  // Columns are matched by name, so a moved column is not a change.
  const shared = b.columns.map((name, i) => ({ name, bi: i, ai: columnIndex(a, name) })).filter((c) => c.ai !== -1 && c.bi !== bk);
  const columns = {
    added: a.columns.filter((c) => columnIndex(b, c) === -1),
    removed: b.columns.filter((c) => columnIndex(a, c) === -1),
  };

  const exp = req.expected;
  let may: Condition | undefined;
  if (exp) {
    for (const k of Object.keys(exp)) {
      if (!["fields", "where", "max_rows", "rows_added", "rows_removed"].includes(k)) throw new Error(`expected has an unknown key ${k}. It takes fields, where, max_rows, rows_added and rows_removed.`);
    }
    if (exp.fields !== undefined) {
      if (!Array.isArray(exp.fields) || exp.fields.some((f) => typeof f !== "string")) throw new Error("expected.fields must be a list of column names.");
      const unknown = exp.fields.filter((f) => columnIndex(b, f) === -1 && columnIndex(a, f) === -1);
      if (unknown.length) throw new Error(`expected.fields names ${unknown.map((f) => `"${f}"`).join(", ")}, which is in neither file.`);
    }
    if (exp.max_rows !== undefined && (!Number.isInteger(exp.max_rows) || exp.max_rows < 0)) throw new Error("expected.max_rows must be a whole number, 0 or more.");
    if (exp.where !== undefined) {
      may = expandCondition(exp.where, rules, "single", "expected.where").condition;
      validateSingleCondition(may, (c) => columnIndex(b, c) !== -1, "expected.where");
      if (!asOf && usesDates(may)) throw new Error("expected.where tests a date, so it needs asOf or as_of in the rules file. Sift never uses the clock.");
    }
  }
  const rowRules = rules.row_rules ?? [];
  for (const r of rowRules) {
    if (!asOf && usesDates(r.must)) throw new Error(`The row rule "${r.name}" tests a date, so it needs asOf or as_of in the rules file. Sift never uses the clock.`);
  }

  const ctx = makeContext(asOf);
  const view = (ds: Dataset, row: string[]): RowView => ({ self: "left", matched: true, get: (_s, column) => { const i = columnIndex(ds, column); return i === -1 ? [""] : [row[i] ?? ""]; } });
  const holds = (c: Condition, ds: Dataset, row: string[]) => evaluate(prefixFields(c, "left"), view(ds, row), ctx);
  // A rule is judged on a file only when that file has every column it reads.
  const reads = (c: Condition, ds: Dataset) => { try { validateSingleCondition(c, (x) => columnIndex(ds, x) !== -1, "rule"); return true; } catch { return false; } };

  const handsOff = (rules.hands_off ?? []).map((f) => f.toLowerCase());
  const allowedFields = exp?.fields?.map((f) => f.toLowerCase());
  const fieldStats = new Map<string, FieldChange>();
  const lists = { handsOff: new Map<string, string[]>(), unexpectedField: new Map<string, string[]>(), outsideWhere: [] as string[], changed: [] as string[] };
  const ruleStats = rowRules.map((r) => ({ name: r.name, newlyBroken: 0, newlyMet: 0, brokenInAdded: 0, ids: [] as string[], addedIds: [] as string[], both: reads(r.must, b) && reads(r.must, a), afterOnly: reads(r.must, a) }));

  let changed = 0;
  for (const [id, rowB] of before.rows) {
    const rowA = after.rows.get(id);
    if (!rowA) continue;
    let rowChanged = false;
    for (const c of shared) {
      const was = rowB[c.bi] ?? "";
      const now = rowA[c.ai] ?? "";
      if (was === now) continue;
      rowChanged = true;
      const s = fieldStats.get(c.name) ?? { field: c.name, rows: 0, blankToValue: 0, valueToBlank: 0, valueToValue: 0 };
      s.rows++;
      if (isBlank(was)) s.blankToValue++; else if (isBlank(now)) s.valueToBlank++; else s.valueToValue++;
      fieldStats.set(c.name, s);
      const lower = c.name.toLowerCase();
      if (handsOff.includes(lower)) lists.handsOff.set(c.name, [...(lists.handsOff.get(c.name) ?? []), id]);
      if (allowedFields && !allowedFields.includes(lower)) lists.unexpectedField.set(c.name, [...(lists.unexpectedField.get(c.name) ?? []), id]);
    }
    if (rowChanged) {
      changed++;
      lists.changed.push(id);
      if (may && !holds(may, b, rowB)) lists.outsideWhere.push(id);
    }
    for (const [i, r] of rowRules.entries()) {
      if (!ruleStats[i].both) continue;
      const okB = holds(r.must, b, rowB);
      const okA = holds(r.must, a, rowA);
      if (okB && !okA) { ruleStats[i].newlyBroken++; ruleStats[i].ids.push(id); }
      if (!okB && okA) ruleStats[i].newlyMet++;
    }
  }
  const addedIds = [...after.rows.keys()].filter((id) => !before.rows.has(id));
  const removedIds = [...before.rows.keys()].filter((id) => !after.rows.has(id));
  for (const id of addedIds) {
    for (const [i, r] of rowRules.entries()) {
      if (ruleStats[i].afterOnly && !holds(r.must, a, after.rows.get(id)!)) { ruleStats[i].brokenInAdded++; ruleStats[i].addedIds.push(id); }
    }
  }

  const personal = !req.allowPersonalFields && looksPersonal([...before.rows.keys(), ...after.rows.keys()].slice(0, 400));
  const list = (ids: string[]): IdList => personal
    ? { count: ids.length, ids: [], truncated: false, withheld: WITHHELD }
    : { count: ids.length, ids: [...ids].sort().slice(0, MAX_IDS), truncated: ids.length > MAX_IDS };
  const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString("en-GB")} ${x === 1 ? one : many}`;

  const problems: Problem[] = [];
  for (const [field, ids] of lists.handsOff) problems.push({ what: `${field} changed on ${n(ids.length, "record")}. The rules file lists it under hands_off: nobody may change it.`, count: ids.length, records: list(ids) });
  for (const s of ruleStats) {
    if (s.newlyBroken) problems.push({ what: `${n(s.newlyBroken, "record")} met the rule "${s.name}" before and ${s.newlyBroken === 1 ? "breaks" : "break"} it now.`, count: s.newlyBroken, records: list(s.ids) });
    if (s.brokenInAdded) problems.push({ what: `${n(s.brokenInAdded, "added record")} ${s.brokenInAdded === 1 ? "breaks" : "break"} the rule "${s.name}".`, count: s.brokenInAdded, records: list(s.addedIds) });
  }
  if (exp) {
    for (const [field, ids] of lists.unexpectedField) problems.push({ what: `${field} changed on ${n(ids.length, "record")}, and it is not one of the fields this work was meant to change (${exp.fields!.join(", ")}).`, count: ids.length, records: list(ids) });
    if (lists.outsideWhere.length) problems.push({ what: `${n(lists.outsideWhere.length, "record")} changed that ${lists.outsideWhere.length === 1 ? "is" : "are"} outside the rows this work was meant to change.`, count: lists.outsideWhere.length, records: list(lists.outsideWhere) });
    if (exp.max_rows !== undefined && changed > exp.max_rows) problems.push({ what: `${n(changed, "record")} changed; the work was meant to change at most ${exp.max_rows.toLocaleString("en-GB")}.`, count: changed, records: list(lists.changed) });
    if (addedIds.length && !exp.rows_added) problems.push({ what: `${n(addedIds.length, "record")} ${addedIds.length === 1 ? "was" : "were"} added, and this work was not meant to add any.`, count: addedIds.length, records: list(addedIds) });
    if (removedIds.length && !exp.rows_removed) problems.push({ what: `${n(removedIds.length, "record")} ${removedIds.length === 1 ? "is" : "are"} gone, and this work was not meant to remove any.`, count: removedIds.length, records: list(removedIds) });
  }

  const warnings: string[] = [];
  if (!exp) {
    warnings.push("No expected was given, so this only checks the change against the rules file. To check it did what was meant and nothing else, pass expected: the fields and rows it was meant to change.");
    if (removedIds.length) warnings.push(`${n(removedIds.length, "record")} in the before file ${removedIds.length === 1 ? "is" : "are"} not in the after file.`);
    if (addedIds.length) warnings.push(`${n(addedIds.length, "record")} in the after file ${addedIds.length === 1 ? "was" : "were"} not in the before file.`);
  }
  if (before.blank) warnings.push(`${n(before.blank, "row")} in the before file ${before.blank === 1 ? "has" : "have"} no ${key}, so ${before.blank === 1 ? "it was" : "they were"} not compared.`);
  if (after.blank) warnings.push(`${n(after.blank, "row")} in the after file ${after.blank === 1 ? "has" : "have"} no ${key}, so ${after.blank === 1 ? "it was" : "they were"} not compared.`);
  if (columns.removed.length) warnings.push(`The after file has no ${columns.removed.join(", ")}, so a change there can't be seen.`);
  if (columns.added.length) warnings.push(`The after file has ${columns.added.length === 1 ? "a column" : "columns"} the before file lacks: ${columns.added.join(", ")}.`);
  const unjudged = ruleStats.filter((s) => !s.both).map((s) => `"${s.name}"`);
  if (unjudged.length) warnings.push(`Not judged before and after, because a file lacks a column the rule reads: ${unjudged.join(", ")}.`);
  for (const [field, count] of ctx.badDates) warnings.push(`${field}: ${count} value(s) were not readable dates and counted as not meeting the condition.`);
  if (personal) warnings.push(WITHHELD);
  if (changed === 0 && addedIds.length === 0 && removedIds.length === 0) warnings.push("Nothing changed between the two files. If work was done, check the after file was exported after it.");

  const both = [...before.rows.keys()].filter((id) => after.rows.has(id)).length;
  const status = problems.length ? "fail" : "pass";
  const moved = `${n(changed, "record")} changed, ${addedIds.length.toLocaleString("en-GB")} added, ${removedIds.length.toLocaleString("en-GB")} removed`;
  return {
    before: req.before, after: req.after, key,
    rows: { before: before.rows.size, after: after.rows.size, added: addedIds.length, removed: removedIds.length, changed, unchanged: both - changed, changedPct: pct(both ? changed / both : 0) },
    columns,
    fields: [...fieldStats.values()].sort((x, y) => y.rows - x.rows || (x.field < y.field ? -1 : 1)),
    rowRules: ruleStats.filter((s) => s.both || s.afterOnly).map(({ name, newlyBroken, newlyMet, brokenInAdded }) => ({ name, newlyBroken, newlyMet, brokenInAdded })),
    status, problems, warnings,
    summary: status === "pass"
      ? `Pass: ${moved}. Nothing broke the rules file${exp ? " and nothing changed that was not expected" : ""}. This says the change was allowed, not that each new value is right.`
      : `Fail: ${moved}. ${n(problems.length, "problem")}.`,
    filesWritten: [],
  };
}
