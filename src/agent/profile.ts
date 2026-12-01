import { duplicateHeaderNote } from "../lib/parse";
import { isBlank, isBlankToken, needsTrim } from "../lib/normalize";
import { checkerFor } from "./formats";
import type { Dataset } from "../lib/types";
import { columnIndex, columnValues, readTable, readTableSync } from "./read";
import type { ColumnValues, FormatCount, ProfileResult, Rules, ValuesRequest } from "./types";

/** Column names that hold personal data. Their values are never shown unless allowed. */
export const PERSONAL = /(e-?mail|phone|mobile|^tel|first_?name|last_?name|full_?name|^name$|contact_?name|address|street|postcode|post_code|zip|linkedin|birth|^dob$)/i;
export const MAX_TOP_VALUES = 20;
const SHOW_CHARS = 60;

/** The columns to list values for, checked: an unknown column is an error. */
export function planValues(columnNames: string[], req: ValuesRequest): Array<{ col: number; name: string; personal: boolean }> {
  if (!Number.isInteger(req.topValues) || req.topValues < 1 || req.topValues > MAX_TOP_VALUES) {
    throw new Error(`topValues must be a whole number from 1 to ${MAX_TOP_VALUES}.`);
  }
  const names = req.columns ?? columnNames;
  return names.map((name) => {
    const col = columnNames.findIndex((c) => c.trim().toLowerCase() === name.trim().toLowerCase());
    if (col === -1) throw new Error(`The file has no column ${name}. Columns: ${columnNames.join(", ")}.`);
    return { col, name: columnNames[col], personal: !req.allowPersonalFields && PERSONAL.test(columnNames[col]) };
  });
}

/** Byte order of the UTF-8 text, the order DuckDB sorts strings in, so both engines agree. */
export const byteOrder = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
export const showValue = (v: string) => (v.length > SHOW_CHARS ? `${v.slice(0, SHOW_CHARS)}…` : v);
export const WITHHELD = "personal field: values not shown unless the person agrees (allowPersonalFields)";

/** Count each non-blank value and keep the most common ones seen on two or more rows. */
export function columnValuesFor(values: string[], n: number, personal: boolean): ColumnValues {
  const counts = new Map<string, number>();
  for (const v of values) if (!isBlank(v)) counts.set(v, (counts.get(v) ?? 0) + 1);
  let onlyOnce = 0;
  for (const c of counts.values()) if (c === 1) onlyOnce++;
  const out: ColumnValues = { distinct: counts.size, onlyOnce, top: [] };
  if (personal) return { ...out, withheld: WITHHELD };
  out.top = [...counts.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || byteOrder(a[0], b[0]))
    .slice(0, n)
    .map(([value, rows]) => ({ value: showValue(value), rows }));
  return out;
}

// Slice 1: look. Read a CSV and report rows, columns, blanks per column, and
// values not in standard form. Read-only: it never changes the file and never
// returns a row.

export function profileFile(path: string, rules: Rules = {}, values?: ValuesRequest): ProfileResult {
  return profileDataset(readTableSync(path), path, rules, values);
}

/** Any supported format, Parquet included. */
export async function profileTable(path: string, rules: Rules = {}, values?: ValuesRequest): Promise<ProfileResult> {
  return profileDataset(await readTable(path), path, rules, values);
}

export function profileDataset(ds: Dataset, path: string, rules: Rules = {}, valuesReq?: ValuesRequest): ProfileResult {
  const notes = [...(ds.notes ?? []), duplicateHeaderNote(ds.columns)].filter(Boolean);
  const planned = valuesReq ? planValues(ds.columns, valuesReq) : null;

  const blanks: Record<string, number> = {};
  const blankTokens: Record<string, number> = {};
  const untrimmed: Record<string, number> = {};
  ds.columns.forEach((name, i) => {
    const values = columnValues(ds, i);
    blanks[name] = values.filter(isBlank).length;
    blankTokens[name] = values.filter((v) => !isBlank(v) && isBlankToken(v)).length;
    untrimmed[name] = values.filter(needsTrim).length;
  });

  const formats: Record<string, FormatCount> = {};
  const missingColumns: string[] = [];
  for (const column of Object.keys(rules.formats ?? {})) {
    const idx = columnIndex(ds, column);
    if (idx === -1) {
      missingColumns.push(column);
      continue;
    }
    const checker = checkerFor(column);
    if (!checker) continue; // no checker for this column: nothing to count
    const count: FormatCount = {
      standardForm: checker.name,
      standard: 0,
      notStandard: 0,
      fixable: 0,
      flagOnly: 0,
      blank: 0,
    };
    for (const v of columnValues(ds, idx)) {
      if (isBlank(v)) {
        count.blank++;
        continue;
      }
      const verdict = checker.check(v);
      if (verdict.status === "standard") count.standard++;
      else {
        count.notStandard++;
        if (verdict.status === "fixable") count.fixable++;
        else count.flagOnly++;
      }
    }
    formats[column] = count;
  }
  for (const key of rules.key_fields ?? []) {
    if (columnIndex(ds, key) === -1 && !missingColumns.includes(key)) missingColumns.push(key);
  }

  return {
    file: path,
    rows: ds.rows.length,
    columns: ds.columns.length,
    columnNames: ds.columns.slice(),
    blanks,
    blankTokens,
    untrimmed,
    formats,
    missingColumns,
    ...(notes.length ? { notes } : {}),
    ...(planned ? {
      values: Object.fromEntries(planned.map((p) => [p.name, columnValuesFor(columnValues(ds, p.col), valuesReq!.topValues, p.personal)])),
    } : {}),
  };
}
