import { isBlank, parseDate } from "../lib/normalize";
import { cellNumber } from "../lib/numbers";

// Simple conditions across a join. Plain data, so an agent can write them and
// the same condition always gives the same count. Fields are written as
// "left.<column>" or "right.<column>".
//
// A condition on the other file's field is false when the row has no match in
// that file. To test for a missing match, use { "matched": false }.

export type Op =
  | "eq" | "neq" | "in" | "not_in"
  | "blank" | "not_blank"
  | "gt" | "gte" | "lt" | "lte"
  | "within_days" | "older_than_days" | "due_within_days";

/** The ops that read a cell as a date and compare it with as_of. */
export const DATE_OPS: Op[] = ["within_days", "older_than_days", "due_within_days"];

export type Condition =
  | { field: string; op: Op; value?: string | number | Array<string | number> }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { matched: boolean }
  /** Days from the first date to the second, in the same file's row. */
  | { days_between: [string, string]; op: GapOp; value: number };

export type GapOp = "eq" | "gt" | "gte" | "lt" | "lte";
export const GAP_OPS: GapOp[] = ["eq", "gt", "gte", "lt", "lte"];

export type Side = "left" | "right";

/** One row seen from one side, with its partner rows on the other side. */
export type RowView = {
  self: Side;
  get(side: Side, column: string): string[] | null; // null when no partner
  matched: boolean;
};

export const OPS: Op[] = [
  "eq", "neq", "in", "not_in", "blank", "not_blank",
  "gt", "gte", "lt", "lte", "within_days", "older_than_days", "due_within_days",
];

/** How a field name is read: which side it is on and which column. Throws
 * with a plain message when the field is not written right or not there. */
type FieldReader = {
  /** Example field for messages, e.g. "left.stage" or "stage". */
  example: string;
  /** Example pair for days_between messages. */
  examplePair: string;
  /** Whether { matched } makes sense (only across a join). */
  allowMatched: boolean;
  read(field: string, path: string): Side;
};

function joinReader(hasColumn: (side: Side, column: string) => boolean): FieldReader {
  return {
    example: '"left.stage"',
    examplePair: '["right.signup_date", "right.first_order_date"]',
    allowMatched: true,
    read(field, path) {
      const m = field.match(/^(left|right)\.(.+)$/);
      if (!m) throw new Error(`${path} must start with left. or right., got ${field}.`);
      if (!hasColumn(m[1] as Side, m[2])) throw new Error(`${path}: the ${m[1]} file has no column called ${m[2]}.`);
      return m[1] as Side;
    },
  };
}

function singleReader(hasColumn: (column: string) => boolean): FieldReader {
  return {
    example: '"stage"',
    examplePair: '["signup_date", "first_order_date"]',
    allowMatched: false,
    read(field, path) {
      if (!hasColumn(field)) throw new Error(`${path}: the file has no column called ${field}.`);
      return "left";
    },
  };
}

/** Validate a condition tree up front, so a typo fails loudly, not as a zero. */
export function validateCondition(
  c: unknown,
  hasColumn: (side: Side, column: string) => boolean,
  path = "where",
): void {
  validateTree(c, joinReader(hasColumn), path);
}

/** The same, for one file: fields are plain column names, and there is no
 * { matched } because there is nothing to match against. */
export function validateSingleCondition(
  c: unknown,
  hasColumn: (column: string) => boolean,
  path = "where",
): void {
  validateTree(c, singleReader(hasColumn), path);
}

function validateTree(c: unknown, reader: FieldReader, path: string): void {
  if (typeof c !== "object" || c === null || Array.isArray(c)) {
    throw new Error(`${path} must be an object.`);
  }
  const o = c as Record<string, unknown>;
  if ("all" in o || "any" in o) {
    const key = "all" in o ? "all" : "any";
    const list = o[key];
    if (!Array.isArray(list) || list.length === 0) throw new Error(`${path}.${key} must be a non-empty list.`);
    list.forEach((x, i) => validateTree(x, reader, `${path}.${key}[${i}]`));
    return;
  }
  if ("not" in o) return validateTree(o.not, reader, `${path}.not`);
  if ("matched" in o) {
    if (!reader.allowMatched) throw new Error(`${path}: matched only works across two files, in sift_match.`);
    if (typeof o.matched !== "boolean") throw new Error(`${path}.matched must be true or false.`);
    return;
  }
  if ("days_between" in o) {
    readDatePair(o.days_between, reader, `${path}.days_between`);
    if (o.op === undefined) throw new Error(`${path} needs an op for days_between: eq, gt, gte, lt or lte.`);
    if (!GAP_OPS.includes(o.op as GapOp)) {
      throw new Error(`${path}.op for days_between must be eq, gt, gte, lt or lte, got ${String(o.op)}.`);
    }
    if (typeof o.value !== "number") throw new Error(`${path}.value must be a number of days.`);
    return;
  }
  if (typeof o.field !== "string") {
    const others = reader.allowMatched ? "all / any / not / matched" : "all / any / not / days_between";
    throw new Error(`${path} needs a field like ${reader.example}, or ${others}.`);
  }
  reader.read(o.field, `${path}.field`);
  if (o.op === undefined) throw new Error(`${path} needs an op, one of ${OPS.join(", ")}.`);
  if (!OPS.includes(o.op as Op)) {
    throw new Error(`${path}.op must be one of ${OPS.join(", ")}, got ${String(o.op)}.`);
  }
  const op = o.op as Op;
  if (op === "blank" || op === "not_blank") return;
  if (op === "in" || op === "not_in") {
    if (!Array.isArray(o.value)) throw new Error(`${path}.value must be a list for ${op}.`);
    return;
  }
  if (o.value === undefined) throw new Error(`${path}.value is required for ${op}.`);
  if (["gt", "gte", "lt", "lte", ...DATE_OPS].includes(op) && typeof o.value !== "number") {
    throw new Error(`${path}.value must be a number for ${op}.`);
  }
}

/** Check a pair of date fields, both on one side. Returns that side. */
export function validateDatePair(
  pair: unknown,
  hasColumn: (side: Side, column: string) => boolean,
  path: string,
): Side {
  return readDatePair(pair, joinReader(hasColumn), path);
}

function readDatePair(pair: unknown, reader: FieldReader, path: string): Side {
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((x) => typeof x === "string")) {
    throw new Error(`${path} needs two fields, like ${reader.examplePair}.`);
  }
  if (reader.allowMatched) {
    // Across a join: check the prefixes first, so a mixed pair says so plainly.
    const parts = pair.map((f: string) => f.match(/^(left|right)\.(.+)$/));
    parts.forEach((m, i) => {
      if (!m) throw new Error(`${path}[${i}] must start with left. or right., got ${pair[i]}.`);
    });
    if (parts[0]![1] !== parts[1]![1]) {
      throw new Error(`${path}: both dates must come from the same file, got ${pair[0]} and ${pair[1]}.`);
    }
  }
  const sides = pair.map((f: string) => reader.read(f, path));
  return sides[0];
}

/** A single-file condition written in the join form, every field on one side,
 * so the join evaluator can run it unchanged. */
export function prefixFields(c: Condition, side: Side): Condition {
  if ("all" in c) return { all: c.all.map((x) => prefixFields(x, side)) };
  if ("any" in c) return { any: c.any.map((x) => prefixFields(x, side)) };
  if ("not" in c) return { not: prefixFields(c.not, side) };
  if ("matched" in c) return c;
  if ("days_between" in c) {
    return { ...c, days_between: [`${side}.${c.days_between[0]}`, `${side}.${c.days_between[1]}`] };
  }
  return { ...c, field: `${side}.${c.field}` };
}

/** The columns a condition reads as dates (date ops and days_between). */
/** What every engine says about a date column a condition reads: values that
 * aren't dates, and blanks. Neither ever passes a date test itself (within,
 * older than, due within), so they are left out of a plain date test and
 * counted under a "not". Either way the person should know they are there. */
export type DateOrderCounts = { ambiguous: number; monthFirstOnly: number };

/** What a numeric date says about its order: "ambiguous" (03/04/2026 could be
 * either), "month_first" (10/25/2026 only works month first), "day_first"
 * (25/10/2026), or null for anything else. */
export function dateOrderOf(v: string): "ambiguous" | "month_first" | "day_first" | null {
  const m = v.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a <= 12 && b <= 12) return a === b ? null : "ambiguous";
  if (a <= 12 && b > 12) return "month_first";
  if (a > 12 && b <= 12) return "day_first";
  return null;
}

export function dateOrderCounts(values: string[]): DateOrderCounts {
  let ambiguous = 0;
  let monthFirstOnly = 0;
  for (const v of values) {
    const o = dateOrderOf(v);
    if (o === "ambiguous") ambiguous++;
    else if (o === "month_first") monthFirstOnly++;
  }
  return { ambiguous, monthFirstOnly };
}

export function dateWarnings(field: string, unreadable: number, blank: number, order?: DateOrderCounts): string[] {
  const w: string[] = [];
  if (order && order.ambiguous > 0) {
    let msg = `${field}: ${order.ambiguous} value(s) could be day first or month first (written like 03/04/2026, which is 3 April or 4 March), and Sift read them day first.`;
    if (order.monthFirstOnly > 0) {
      msg += ` The same column has ${order.monthFirstOnly} value(s) that only work month first (written like 10/25/2026), so the column is probably month first and those ${order.ambiguous} may be read wrong.`;
    }
    w.push(`${msg} To be sure, ask the person which order the file uses, and have the dates written as YYYY-MM-DD at the source.`);
  }
  if (unreadable > 0) {
    w.push(`${field}: ${unreadable} value(s) are not readable dates, so a date condition on them counts as not met.`);
  }
  if (blank > 0) {
    w.push(`${field}: ${blank} value(s) are blank. A blank date never passes a date test itself, so those rows are left out of a plain date test and counted under a "not". To decide them on purpose, use { "field": "${field}", "op": "blank" } or "not_blank".`);
  }
  return w;
}

/** Does the condition already decide blanks in this field (blank or
 * not_blank)? Then a warning about its blanks would only be noise. */
export function testsBlank(c: Condition, field: string): boolean {
  if ("all" in c) return c.all.some((x) => testsBlank(x, field));
  if ("any" in c) return c.any.some((x) => testsBlank(x, field));
  if ("not" in c) return testsBlank(c.not, field);
  if ("matched" in c || "days_between" in c) return false;
  return c.field === field && (c.op === "blank" || c.op === "not_blank");
}

/** Text values an eq / in / neq / not_in condition compares, per field. */
export function textTargets(c: Condition): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const walk = (x: Condition) => {
    if ("all" in x) x.all.forEach(walk);
    else if ("any" in x) x.any.forEach(walk);
    else if ("not" in x) walk(x.not);
    else if ("matched" in x || "days_between" in x) return;
    else if (x.op === "eq" || x.op === "neq" || x.op === "in" || x.op === "not_in") {
      const vals = (Array.isArray(x.value) ? x.value : [x.value]).filter((v): v is string => typeof v === "string");
      if (!vals.length) return;
      const set = out.get(x.field) ?? new Set<string>();
      vals.forEach((v) => set.add(v));
      out.set(x.field, set);
    }
  };
  walk(c);
  return out;
}

/** How many values equal a compared value only once case and spaces are
 * ignored ("Open" or " open" against "open"). They don't count as equal. */
export function nearMatches(values: string[], targets: Set<string>): number {
  const loose = new Set([...targets].map((t) => t.trim().toLowerCase()));
  return values.filter((v) => !targets.has(v) && loose.has(v.trim().toLowerCase())).length;
}

export function nearMatchWarning(field: string, n: number, targets: Set<string>): string[] {
  if (n === 0) return [];
  const shown = [...targets].slice(0, 3).map((t) => `"${t}"`).join(", ");
  return [`${field}: ${n} value(s) match ${shown} only when case or spaces are ignored, so they are not counted as equal. If they mean the same, compare with "in" listing each spelling, or tidy the column first.`];
}

/** Fields a number condition reads: gt, gte, lt, lte, and eq, neq, in or
 * not_in compared with a number. */
export function numberFields(c: Condition): string[] {
  const out = new Set<string>();
  const walk = (x: Condition) => {
    if ("all" in x) x.all.forEach(walk);
    else if ("any" in x) x.any.forEach(walk);
    else if ("not" in x) walk(x.not);
    else if ("matched" in x || "days_between" in x) return;
    else if (x.op === "gt" || x.op === "gte" || x.op === "lt" || x.op === "lte") out.add(x.field);
    else if ((x.op === "eq" || x.op === "neq" || x.op === "in" || x.op === "not_in") &&
      (Array.isArray(x.value) ? x.value : [x.value]).some((v) => typeof v === "number")) out.add(x.field);
  };
  walk(c);
  return [...out];
}

/** Non-blank values a number condition can't read, said the same way by
 * every engine. They never pass the number test itself. */
export function numberWarnings(field: string, unreadable: number): string[] {
  return unreadable > 0
    ? [`${field}: ${unreadable} value(s) are not numbers Sift can read (text, or a decimal comma like 1.234,56), so a number test on them is never met: they are left out of a plain test and counted under a "not".`]
    : [];
}

export function dateFields(c: Condition): string[] {
  const out = new Set<string>();
  const walk = (x: Condition) => {
    if ("all" in x) x.all.forEach(walk);
    else if ("any" in x) x.any.forEach(walk);
    else if ("not" in x) walk(x.not);
    else if ("matched" in x) return;
    else if ("days_between" in x) x.days_between.forEach((f) => out.add(f));
    else if (DATE_OPS.includes(x.op)) out.add(x.field);
  };
  walk(c);
  return [...out];
}

/** A cell as a day number. null when blank, undefined when not a readable date. */
export function cellToDay(v: string): number | null | undefined {
  if (isBlank(v)) return null;
  const p = parseDate(v, true);
  return p ? isoToDay(p.iso) : undefined;
}

export function usesDates(c: Condition): boolean {
  if ("all" in c) return c.all.some(usesDates);
  if ("any" in c) return c.any.some(usesDates);
  if ("not" in c) return usesDates(c.not);
  if ("matched" in c) return false;
  if ("days_between" in c) return false; // compares two dates in the row, never as_of
  return DATE_OPS.includes(c.op);
}

const DAY_MS = 86_400_000;

export function isoToDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

export type EvalContext = {
  /** "Today" for date checks, as a day number. */
  asOfDay: number | null;
  /** Counts non-blank values that were not readable dates, per field. */
  badDates: Map<string, number>;
};

export function makeContext(asOf: string | undefined): EvalContext {
  return { asOfDay: asOf ? isoToDay(asOf) : null, badDates: new Map() };
}

/** A cell equal to a number, read the way gt, gte and sum read it, so "£12"
 * and "1,234.50" are numbers here too. Shared with the DuckDB engine. */
export function numEq(v: string, x: number): boolean {
  if (v.trim() === "") return false;
  const n = cellNumber(v);
  return n !== null && n === x;
}

function testValue(v: string, op: Op, value: unknown, field: string, ctx: EvalContext): boolean {
  switch (op) {
    case "blank": return isBlank(v);
    case "not_blank": return !isBlank(v);
    case "eq":
    case "neq": {
      const same = typeof value === "number" ? numEq(v, value) : v === String(value);
      return op === "eq" ? same : !same;
    }
    case "in":
    case "not_in": {
      const hit = (value as Array<string | number>).some((x) =>
        typeof x === "number" ? numEq(v, x) : v === x);
      return op === "in" ? hit : !hit;
    }
    case "gt": case "gte": case "lt": case "lte": {
      if (v.trim() === "") return false;
      const n = cellNumber(v);
      if (n === null) return false;
      const t = value as number;
      return op === "gt" ? n > t : op === "gte" ? n >= t : op === "lt" ? n < t : n <= t;
    }
    case "within_days":
    case "older_than_days":
    case "due_within_days": {
      if (isBlank(v)) return false;
      const p = parseDate(v, true);
      if (!p) {
        ctx.badDates.set(field, (ctx.badDates.get(field) ?? 0) + 1);
        return false;
      }
      const age = (ctx.asOfDay as number) - isoToDay(p.iso);
      // "Within 30 days" means 0 to 30 days before as_of. "Older than 90 days"
      // means more than 90 days before as_of, so exactly 90 is still recent.
      // "Due within 30 days" looks forward: 0 to 30 days after as_of, so a
      // date on as_of itself is due, and one already past is not.
      if (op === "due_within_days") return age <= 0 && -age <= (value as number);
      return op === "within_days" ? age >= 0 && age <= (value as number) : age > (value as number);
    }
  }
}

export function evaluate(c: Condition, row: RowView, ctx: EvalContext): boolean {
  if ("all" in c) return c.all.every((x) => evaluate(x, row, ctx));
  if ("any" in c) return c.any.some((x) => evaluate(x, row, ctx));
  if ("not" in c) return !evaluate(c.not, row, ctx);
  if ("matched" in c) return row.matched === c.matched;
  if ("days_between" in c) {
    const [a, b] = c.days_between.map((f) => f.match(/^(left|right)\.(.+)$/)!);
    const starts = row.get(a[1] as Side, a[2]);
    const ends = row.get(b[1] as Side, b[2]);
    if (starts === null || ends === null) return false;
    // Same file, so the two lists line up partner by partner.
    return starts.some((s, i) => {
      const from = cellToDay(s);
      const to = cellToDay(ends[i] ?? "");
      if (from === undefined) ctx.badDates.set(c.days_between[0], (ctx.badDates.get(c.days_between[0]) ?? 0) + 1);
      if (to === undefined) ctx.badDates.set(c.days_between[1], (ctx.badDates.get(c.days_between[1]) ?? 0) + 1);
      if (from == null || to == null) return false;
      const gap = to - from;
      const t = c.value;
      return c.op === "eq" ? gap === t : c.op === "gt" ? gap > t : c.op === "gte" ? gap >= t : c.op === "lt" ? gap < t : gap <= t;
    });
  }
  const [, side, column] = c.field.match(/^(left|right)\.(.+)$/)!;
  const values = row.get(side as Side, column);
  if (values === null) return false; // no partner row: conditions on it are false
  // A row can have several partners when a key repeats. The condition holds if
  // any partner satisfies it.
  return values.some((v) => testValue(v, c.op, c.value, c.field, ctx));
}
