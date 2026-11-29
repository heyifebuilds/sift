import { isBlank } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { columnIndex, columnValues, readTable, readTableSync, requireColumn } from "./read";
import type { Rules } from "./types";

// Slice 2: count. Duplicates on a chosen field (exactly, and after
// normalising), missing key fields, and values not in an allowed list.
// Read-only. Duplicates are counted, never removed.

export type Normalise = "trim" | "lowercase";

export type CountRequest = {
  /** Which fields make two rows duplicates. Defaults to rules.duplicates. */
  duplicates?: { fields: string[]; normalise?: Normalise[] };
  /** Fields that must not be blank. Defaults to rules.key_fields. */
  missing?: string[];
  /** Fields with an allowed list. Defaults to stage against rules.allowed_stages. */
  invalid?: Array<{ field: string; allowed: string[] }>;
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
};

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
};

export const MAX_INVALID_VALUES = 10;

export function applyNormalise(v: string, steps: Normalise[]): string {
  let out = v;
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
  const invalidAsk = request.invalid
    ?? (rules.allowed_stages && columnIndex(ds, "stage") !== -1
      ? [{ field: "stage", allowed: rules.allowed_stages }]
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
      values: sorted.slice(0, MAX_INVALID_VALUES),
      truncated: sorted.length > MAX_INVALID_VALUES,
    };
  }

  return { file: path, rows: ds.rows.length, duplicates, missing, invalid };
}
