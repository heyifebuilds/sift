import { isBlank } from "../lib/normalize";
import type { Basis } from "./definitions";
import type { Dataset } from "../lib/types";
import {
  cellToDay, dateFields, evaluate, makeContext, prefixFields, usesDates, validateSingleCondition,
  type Condition, type RowView, dateOrderCounts, dateWarnings, nearMatches, nearMatchWarning, numberFields, numberWarnings, testsBlank, textTargets, type DateOrderCounts } from "./conditions";
import { cellNumber } from "../lib/numbers";
import { totalsNote, totalsRows } from "../lib/parse";
import { ExactSum, mixedCurrencyWarning, pct, sumFigures, sumWarnings, type SumResult } from "./match";
import { columnIndex, columnValues, readTable, readTableSync, requireColumn } from "./read";
import type { Rules } from "./types";
import { byteOrder, looksPersonal, PERSONAL, showValue, WITHHELD } from "./profile";
import { checkListKeys, keyList, type KeyList } from "./keys";

// Slice 2: count. Duplicates on a chosen field (exactly, and after
// normalising), missing key fields, and values not in an allowed list.
// Read-only. Duplicates are counted, never removed.

export type Normalise = "trim" | "lowercase";

export type CountRequest = {
  /** Which fields make two rows duplicates. Defaults to rules.duplicates. */
  duplicates?: { fields: string[]; normalise?: Normalise[] };
  /** Fields that must not be blank. Defaults to rules.key_fields. */
  missing?: string[];
  /** Fields with an allowed list. Defaults to stage (or status) against rules.allowed_stages. */
  invalid?: Array<{ field: string; allowed: string[] }>;
  /** Count the rows that meet a condition. Fields are plain column names. */
  where?: Condition;
  /** Add up this column over the rows where holds (all rows without where). */
  sum?: string;
  /** "Today" for date conditions. Defaults to rules.as_of. Never the clock. */
  asOf?: string;
  /** With where: list up to this many IDs (1 to 100) of the rows counted. */
  listKeys?: number;
  /** The column whose values listKeys lists. Defaults to rules.row_id_field. */
  keyField?: string;
  /** With listKeys: list IDs that look personal (emails, phones) too. Only when the person agreed. */
  allowPersonalFields?: boolean;
};

export type WhereResult = {
  /** The condition, as asked. null when only a sum over every row was asked for. */
  condition: Condition | null;
  /** Rows that meet it. */
  count: number;
  /** Rows in the file. */
  of: number;
  /** count / of, 0 to 1, four decimals. */
  share: number;
  /** The same as a percentage with one decimal, e.g. "12.5%". */
  sharePct: string;
  asOf: string | null;
  /** Present only when a sum was asked for. */
  sum?: SumResult;
  /** With listKeys: the distinct IDs of the rows counted. */
  keys?: KeyList;
  /** Where the condition came from, when the rules file has definitions:
   * the ones it used by name, and whether any part was written for this call. */
  basis?: Basis;
  warnings: string[];
};

export type DuplicateCount = {
  /** Rows whose key already appeared on an earlier row. */
  duplicateRows: number;
  /** Distinct non-blank keys seen. */
  distinctValues: number;
  /** Rows with a blank key, skipped: two blanks are not a duplicate pair. */
  blanksSkipped: number;
};

export type InvalidCount = {
  allowed: string[];
  valid: number;
  invalid: number;
  /** Blank cells. Counted under missing, not as invalid. */
  blank: number;
  /** The distinct values that were not allowed, most common first, at most 10. */
  values: Array<{ value: string; count: number }>;
  /** True when more than 10 distinct bad values were seen. */
  truncated: boolean;
  /** Set when the field is personal: the counts stand, the values are not shown. */
  withheld?: string;
};

/** The bad values to show: none for a personal field (by name, or because
 * the values look like emails or phones), so a tool that promises counts
 * never hands back a person's details. Shared by both engines. */
export function shownInvalid(field: string, sorted: Array<{ value: string; count: number }>): Pick<InvalidCount, "values" | "truncated" | "withheld"> {
  if (PERSONAL.test(field) || looksPersonal(sorted.slice(0, 50).map((v) => v.value))) {
    return { values: [], truncated: false, withheld: WITHHELD };
  }
  // Values are file text going to the model: cut long ones like profile does.
  const values = sorted.slice(0, MAX_INVALID_VALUES).map((v) => ({ value: showValue(v.value), count: v.count }));
  return { values, truncated: sorted.length > MAX_INVALID_VALUES };
}

export type CountResult = {
  file: string;
  rows: number;
  duplicates: {
    fields: string[];
    normalise: Normalise[];
    exact: DuplicateCount;
    /** Null when no normalise steps were asked for. */
    normalised: DuplicateCount | null;
  } | null;
  missing: Record<string, number>;
  invalid: Record<string, InvalidCount>;
  /** Present only when where or sum was asked for. */
  where?: WhereResult;
};

export const MAX_INVALID_VALUES = 10;

export function applyNormalise(v: string, steps: Normalise[]): string {
  // é typed as one character or as e plus an accent is the same letter.
  let out = steps.length ? v.normalize("NFC") : v;
  for (const s of steps) {
    if (s === "trim") out = out.replace(/\s+/g, " ").trim();
    else if (s === "lowercase") out = out.toLowerCase();
  }
  return out;
}

function countDuplicates(
  columns: string[][],
  steps: Normalise[],
): DuplicateCount {
  const seen = new Set<string>();
  let duplicateRows = 0;
  let blanksSkipped = 0;
  const rowCount = columns[0]?.length ?? 0;
  for (let r = 0; r < rowCount; r++) {
    const parts = columns.map((c) => applyNormalise(c[r] ?? "", steps));
    if (parts.every(isBlank)) {
      blanksSkipped++;
      continue;
    }
    const key = parts.join("\u0000");
    if (seen.has(key)) duplicateRows++;
    else seen.add(key);
  }
  return { duplicateRows, distinctValues: seen.size, blanksSkipped };
}

export function countFile(path: string, rules: Rules = {}, request: CountRequest = {}): CountResult {
  return countDataset(readTableSync(path), path, rules, request);
}

/** Any supported format, Parquet included. */
export async function countTable(path: string, rules: Rules = {}, request: CountRequest = {}): Promise<CountResult> {
  return countDataset(await readTable(path), path, rules, request);
}

export function countDataset(ds: Dataset, path: string, rules: Rules = {}, request: CountRequest = {}): CountResult {

  // Duplicates.
  const dupAsk = request.duplicates
    ?? (rules.duplicates ? { fields: rules.duplicates.match_on, normalise: rules.duplicates.normalise ?? [] } : undefined);
  let duplicates: CountResult["duplicates"] = null;
  if (dupAsk && dupAsk.fields.length > 0) {
    const cols = dupAsk.fields.map((f) => columnValues(ds, requireColumn(ds, f)));
    const normalise = dupAsk.normalise ?? [];
    duplicates = {
      fields: dupAsk.fields.slice(),
      normalise: normalise.slice(),
      exact: countDuplicates(cols, []),
      normalised: normalise.length > 0 ? countDuplicates(cols, normalise) : null,
    };
  }

  // Missing key fields.
  const missing: Record<string, number> = {};
  for (const field of request.missing ?? rules.key_fields ?? []) {
    missing[field] = columnValues(ds, requireColumn(ds, field)).filter(isBlank).length;
  }

  // Invalid values.
  // allowed_stages applies to a stage column, else a status column.
  const stageField = ["stage", "status"].find((f) => columnIndex(ds, f) !== -1);
  const invalidAsk = request.invalid
    ?? (rules.allowed_stages && stageField
      ? [{ field: stageField, allowed: rules.allowed_stages }]
      : []);
  const invalid: Record<string, InvalidCount> = {};
  for (const { field, allowed } of invalidAsk) {
    const allowedSet = new Set(allowed);
    const bad = new Map<string, number>();
    let valid = 0;
    let blank = 0;
    for (const v of columnValues(ds, requireColumn(ds, field))) {
      if (isBlank(v)) blank++;
      else if (allowedSet.has(v)) valid++;
      else bad.set(v, (bad.get(v) ?? 0) + 1);
    }
    const sorted = [...bad.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([value, count]) => ({ value, count }));
    invalid[field] = {
      allowed: allowed.slice(),
      valid,
      invalid: sorted.reduce((n, v) => n + v.count, 0),
      blank,
      ...shownInvalid(field, sorted),
    };
  }

  const result: CountResult = { file: path, rows: ds.rows.length, duplicates, missing, invalid };
  if (request.where !== undefined || request.sum !== undefined) {
    result.where = countWhere(ds, request, rules);
    // A sum over a file with a totals row adds every total twice: say so.
    if (request.sum !== undefined) {
      const totals = [totalsNote(totalsRows(ds.rows)), ...(ds.notes ?? []).filter((n) => n.includes("adds up other rows"))].filter(Boolean);
      result.where.warnings.push(...totals);
    }
  }
  return result;
}

/** Check where, sum and asOf against the file's columns. Shared by both
 * engines, so a typo fails the same way wherever the data lives. Returns asOf. */
export function validateWhere(
  request: CountRequest,
  hasColumn: (column: string) => boolean,
  rules: Rules,
): string | null {
  if (request.where !== undefined) validateSingleCondition(request.where, hasColumn, "where");
  if (request.sum !== undefined) {
    if (typeof request.sum !== "string") throw new Error("sum must be a column name.");
    if (!hasColumn(request.sum)) throw new Error(`sum: the file has no column called ${request.sum}.`);
  }
  const asOf = request.asOf ?? rules.as_of ?? null;
  if (asOf !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new Error(`asOf must be an ISO date like 2026-11-01, got ${asOf}.`);
  }
  if (asOf === null && request.where !== undefined && usesDates(request.where)) {
    throw new Error("A date condition needs asOf, or as_of in the rules file. Sift never uses the clock, so counts stay repeatable.");
  }
  return asOf;
}

/** The column listKeys lists, checked, or null when no list was asked for. */
export function listKeyField(request: CountRequest, hasColumn: (column: string) => boolean, rules: Rules): { field: string; n: number } | null {
  const n = checkListKeys(request.listKeys);
  if (n === undefined) {
    if (request.keyField !== undefined) throw new Error("keyField only goes with listKeys.");
    return null;
  }
  const field = request.keyField ?? rules.row_id_field;
  if (!field) throw new Error("listKeys needs keyField, the column whose IDs to list, or row_id_field in the rules file.");
  if (!hasColumn(field)) throw new Error(`keyField: the file has no column called ${field}.`);
  return { field, n };
}

/** The IDs a where result lists: shown holds the first n distinct non-blank
 * values in byte order, total how many distinct there were. */
export function whereKeys(request: CountRequest, field: string, shown: string[], total: number): KeyList {
  return keyList(field, shown, total, request.allowPersonalFields === true);
}

/** The parts of a where result every engine builds the same way. */
export function whereResult(
  request: CountRequest,
  asOf: string | null,
  count: number,
  of: number,
  sum: { units: bigint; values: number; skipped: number; decimals: number; currencies: Set<string> } | null,
  badDates: Array<[string, number, number?, DateOrderCounts?]>,
  badNumbers: Array<[string, number]> = [],
  near: Array<[string, number, Set<string>]> = [],
): WhereResult {
  const share = of === 0 ? 0 : count / of;
  const warnings = badDates.flatMap(([field, bad, blank, order]) =>
    dateWarnings(field, bad, request.where && testsBlank(request.where, field) ? 0 : blank ?? 0, order));
  for (const [field, bad] of badNumbers) warnings.push(...numberWarnings(field, bad));
  for (const [field, n, targets] of near) warnings.push(...nearMatchWarning(field, n, targets));
  const out: WhereResult = {
    condition: request.where ?? null,
    count,
    of,
    share: Math.round(share * 10000) / 10000,
    sharePct: pct(share),
    asOf,
    warnings,
  };
  if (sum) {
    const figures = sumFigures(sum.units, sum.values, sum.decimals);
    out.sum = { field: request.sum!, ...figures, values: sum.values, skipped: sum.skipped };
    warnings.push(...sumWarnings(request.sum!, figures, sum.decimals));
    if (sum.skipped > 0) {
      warnings.push(`${sum.skipped} value(s) in ${request.sum} were blank or not numbers, so they were left out of the sum and average.`);
    }
    if (sum.currencies.size > 1) warnings.push(mixedCurrencyWarning(request.sum!, sum.currencies));
  }
  return out;
}

function countWhere(ds: Dataset, request: CountRequest, rules: Rules): WhereResult {
  const asOf = validateWhere(request, (c) => columnIndex(ds, c) !== -1, rules);
  const cond = request.where ? prefixFields(request.where, "left") : null;
  const ctx = makeContext(asOf ?? undefined);
  const sumCol = request.sum !== undefined ? columnIndex(ds, request.sum) : -1;
  const list = listKeyField(request, (c) => columnIndex(ds, c) !== -1, rules);
  const keyCol = list ? columnIndex(ds, list.field) : -1;
  const ids = new Set<string>();
  let count = 0;
  const acc = new ExactSum();
  for (let r = 0; r < ds.rows.length; r++) {
    const row = ds.rows[r];
    const view: RowView = {
      self: "left",
      matched: true,
      get: (_side, column) => [row[columnIndex(ds, column)] ?? ""],
    };
    if (cond && !evaluate(cond, view, ctx)) continue;
    count++;
    if (sumCol !== -1) acc.add(row[sumCol] ?? "");
    if (keyCol !== -1 && !isBlank(row[keyCol] ?? "")) ids.add(row[keyCol]);
  }
  // Unreadable dates are counted over the whole column, not only the rows the
  // condition reached, so the warning doesn't depend on how the condition is
  // written.
  const badDates = (request.where ? dateFields(request.where) : []).map((f): [string, number, number, DateOrderCounts] => {
    const values = columnValues(ds, columnIndex(ds, f));
    const days = values.map(cellToDay);
    return [f, days.filter((d) => d === undefined).length, days.filter((d) => d === null).length, dateOrderCounts(values)];
  });
  const badNumbers = (request.where ? numberFields(request.where) : []).map((f): [string, number] => [
    f,
    columnValues(ds, columnIndex(ds, f)).filter((v) => !isBlank(v) && cellNumber(v) === null).length,
  ]);
  const near = [...(request.where ? textTargets(request.where) : new Map<string, Set<string>>())].map(
    ([f, targets]): [string, number, Set<string>] => [f, nearMatches(columnValues(ds, columnIndex(ds, f)), targets), targets],
  );
  const out = whereResult(request, asOf, count, ds.rows.length, sumCol === -1 ? null : acc, badDates, badNumbers, near);
  if (list) out.keys = whereKeys(request, list.field, [...ids].sort(byteOrder).slice(0, list.n), ids.size);
  return out;
}
