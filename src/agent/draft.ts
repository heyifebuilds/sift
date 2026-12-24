import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isBlank } from "../lib/normalize";
import type { Condition } from "./conditions";
import { PERSONAL, looksPersonal } from "./profile";
import { checkProposals, type Proposals } from "./proposals";
import { columnIndex, readTable } from "./read";
import { loadRules } from "./rules";
import type { RowRule } from "./types";

// A first set of row rules for a file, drafted from what is true of it today:
// the columns that are never blank, and the columns that only ever hold a few
// values. They go into a proposals file. Nothing is enforced until a person
// approves it, because "true today" is not the same as "must be true".

export type DraftResult = {
  file: string;
  rows: number;
  proposals: string;
  /** Rules added to the proposals file. */
  drafted: string[];
  /** Rules left out: the rules file or the proposals file has one of that name. */
  already: string[];
  /** Columns with a few known values, whose values were not written because they may be personal. */
  notDrafted: string[];
  next: string;
};

/** Below this, "every row has one" says little. */
const MIN_ROWS = 20;
const MAX_VALUES = 8;
/** A value this rare could be one record's own, so the column is left alone. */
const MIN_EACH = 3;
/** Columns whose values are the team's own labels. A proposals file is read,
 * shared and committed, so values from any other column (an owner, a
 * diagnosis) are only written when the person names the column. */
const LABELS = new Set(["status", "stage", "type", "plan", "tier", "category", "segment", "channel", "currency", "priority", "lifecycle", "pipeline", "country", "region", "active", "enabled"]);
const isLabel = (column: string) => LABELS.has(column.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter(Boolean).pop() ?? "");
const NUMBER = /^-?[\d.,]+%?$/;
const DATE = /^\d{4}-\d{2}-\d{2}|^\d{1,2}\/\d{1,2}\/\d{2,4}/;

export async function draftRules(file: string, proposalsFile: string, rulesFile?: string, valuesOf: string[] = []): Promise<DraftResult> {
  const ds = await readTable(file);
  const rows = ds.rows.length;
  if (rows < MIN_ROWS) throw new Error(`${file} has ${rows} row${rows === 1 ? "" : "s"}. Sift drafts rules from ${MIN_ROWS} or more: fewer say little about what is always true.`);
  const rules = rulesFile && existsSync(rulesFile) ? loadRules(rulesFile) : {};
  let before: Proposals = { kind: "sift-proposals" };
  if (existsSync(proposalsFile)) {
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(proposalsFile, "utf8")); } catch { throw new Error(`${proposalsFile} is not valid JSON, so Sift won't add to it.`); }
    before = checkProposals(parsed, proposalsFile, Object.keys(rules.definitions ?? {}));
  }

  const unknown = valuesOf.filter((c) => columnIndex(ds, c) === -1);
  if (unknown.length) throw new Error(`${file} has no column ${unknown.join(", ")}. It has: ${ds.columns.join(", ")}.`);
  const asked = new Set(valuesOf.map((c) => columnIndex(ds, c)));
  const made: RowRule[] = [];
  const notDrafted: string[] = [];
  ds.columns.forEach((column, i) => {
    // Two columns with one name can't be told apart in a rule.
    if (column.trim() === "" || columnIndex(ds, column) !== i) return;
    const values = ds.rows.map((r) => r[i] ?? "");
    const filled = values.filter((v) => !isBlank(v));
    if (filled.length === rows) {
      made.push({ name: `${column} is filled in`, must: { field: column, op: "not_blank" }, note: `True of all ${rows} rows when drafted.` });
    }
    const times = new Map<string, number>();
    for (const v of filled) times.set(v, (times.get(v) ?? 0) + 1);
    const known = [...times.keys()].sort();
    if (known.length < 2 || known.length > MAX_VALUES || [...times.values()].some((n) => n < MIN_EACH)) return;
    if (known.every((v) => NUMBER.test(v) || DATE.test(v))) return;
    // Emails and phones are never written, even when asked for.
    if (known.some((v) => looksPersonal([v]))) return;
    if (!asked.has(i) && (PERSONAL.test(column) || !isLabel(column))) { notDrafted.push(column); return; }
    const listed: Condition = { field: column, op: "in", value: known };
    made.push({
      name: `${column} is a known value`,
      must: filled.length === rows ? listed : { any: [{ field: column, op: "blank" }, listed] },
      note: `The ${known.length} values in the file when drafted. Add any that are allowed and not here.`,
    });
  });

  const taken = new Set([...(rules.row_rules ?? []), ...(before.row_rules ?? [])].map((r) => r.name));
  const add = made.filter((r) => !taken.has(r.name));
  const already = made.filter((r) => taken.has(r.name)).map((r) => r.name);
  if (add.length) {
    const after = checkProposals({ ...before, row_rules: [...(before.row_rules ?? []), ...add] }, proposalsFile, Object.keys(rules.definitions ?? {}));
    const tmp = `${proposalsFile}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(after, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, proposalsFile);
  }
  return {
    file, rows, proposals: proposalsFile, drafted: add.map((r) => r.name), already, notDrafted,
    next: add.length
      ? `They are only true of this file today. Read each one and approve the ones that must always hold: siftdata approve ${proposalsFile} --rules ${rulesFile ?? "<rules.json>"} --data ${file}. Use one rules file per kind of file: a rule on a column a file lacks stops its check.`
      : "Nothing new to propose.",
  };
}
