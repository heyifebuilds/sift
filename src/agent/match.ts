import { isBlank } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { cellNumber, numberParts } from "../lib/numbers";
import {
  cellToDay, dateFields, dateOrderCounts, dateWarnings, evaluate, numberFields, numberWarnings, testsBlank, makeContext, usesDates, validateCondition, validateDatePair,
  type Condition, type RowView, type Side,
} from "./conditions";
import { columnIndex, columnValues, readTable, readTableSync, requireColumn } from "./read";
import type { Rules } from "./types";
import { checkListKeys, keyList, type KeyList } from "./keys";
import { byteOrder } from "./profile";

// Slice 3: match. Join two files on one field each and report matched, left
// only, right only and the match rate, counted on distinct key values. Then
// count rows on either side that meet simple conditions across the join.
// Read-only, counts only.

export type MatchCheck = {
  /** A short label the agent picks, echoed back with the count. */
  name: string;
  /** Which file's rows are counted. */
  rows: Side;
  where: Condition;
  /** Optional: add up this column ("left.<column>" or "right.<column>") over
   * the rows the check counts. It must be on the side being counted, so a
   * repeated key can never add a value twice. */
  sum?: string;
  /** Optional: sum up the days from the first date to the second over the
   * counted rows. Both on the side being counted. */
  days?: [string, string];
};

export type DaysResult = {
  from: string;
  to: string;
  /** One decimal, rounded half up. null when there was nothing to measure. */
  median: number | null;
  average: number | null;
  min: number | null;
  max: number | null;
  /** Rows with both dates readable. */
  values: number;
  /** Rows where either date was blank or unreadable. */
  skipped: number;
  /** Gaps below 0: the second date is before the first. Kept, and flagged. */
  negative: number;
};

export type SumResult = {
  field: string;
  /** Added exactly: no value is rounded before it is added. */
  total: number;
  /** total / values, rounded half up to two decimals, or to as many decimals
   * as the values have. null when there were no numbers. */
  average: number | null;
  /** The exact total as text, only when it has more than 15 significant digits. */
  totalExact?: string;
  averageExact?: string;
  /** Values that were numbers and were added. */
  values: number;
  /** Blank or non-numeric values left out. Never counted as 0. */
  skipped: number;
};

export type MatchRequest = {
  left: { file: string; key: string };
  right: { file: string; key: string };
  /** Applied to both keys before comparing. Default: exact. */
  normaliseKeys?: Array<"trim" | "lowercase">;
  /** "Today" for date conditions. Defaults to rules.as_of. Never the clock. */
  asOf?: string;
  checks?: MatchCheck[];
  /** List up to this many IDs (1 to 100): the keys found on one side only,
   * and the customers each check counted. Personal keys are withheld. */
  listKeys?: number;
  /** With listKeys: list keys that look personal (emails, phones) too. Only when the person agreed. */
  allowPersonalFields?: boolean;
};

export type MatchCheckResult = {
  /** Where the condition came from, when the rules file has definitions. */
  basis?: import("./definitions").Basis;
  name: string;
  rows: Side;
  /** Rows that meet the condition. */
  count: number;
  /** Rows on that side, so the agent can quote "x of y". */
  of: number;
  /** Distinct customers (keys) among those rows, blank keys left out. */
  customers: number;
  /** Distinct customers on that side. */
  customersOf: number;
  /** Customers on this side whose key is on more than one row of the other
   * file, counted only when the condition reads the other file. */
  otherSideRepeats: number;
  /** Present only when the check asked for a sum. */
  sum?: SumResult;
  days?: DaysResult;
  /** With listKeys: the distinct keys of the rows counted, as compared. */
  keys?: KeyList;
  warnings: string[];
};

export type MatchResult = {
  left: { file: string; key: string; rows: number; blankKeys: number; distinctKeys: number; keysOnSeveralRows: number };
  right: { file: string; key: string; rows: number; blankKeys: number; distinctKeys: number; keysOnSeveralRows: number };
  /** Distinct key values found in both files. */
  matched: number;
  leftOnly: number;
  rightOnly: number;
  /** matched / left distinct keys, 0 to 1, four decimals. */
  matchRate: number;
  /** The same as a percentage with one decimal, e.g. "96.1%". */
  matchRatePct: string;
  leftRowsMatched: number;
  rightRowsMatched: number;
  asOf: string | null;
  /** How keys were compared: [] is exact. */
  keysNormalised: Array<"trim" | "lowercase">;
  /** Plain-English notes on how to read the numbers. */
  notes: string[];
  checks: MatchCheckResult[];
  /** With listKeys: the keys found only in the left file, as compared. */
  leftOnlyKeys?: KeyList;
  /** With listKeys: the keys found only in the right file, as compared. */
  rightOnlyKeys?: KeyList;
};

/** The key lists every engine adds the same way. sorted holds the first n
 * keys in byte order. */
export function listedKeys(request: Record<Side, { key: string }> & { allowPersonalFields?: boolean }, side: Side, sorted: string[], total: number): KeyList {
  return keyList(request[side].key, sorted, total, request.allowPersonalFields === true);
}

/** Which files a condition reads fields from (matched alone reads neither). */
export function sidesRead(c: Condition): Set<Side> {
  const out = new Set<Side>();
  const walk = (x: Condition) => {
    if ("all" in x) x.all.forEach(walk);
    else if ("any" in x) x.any.forEach(walk);
    else if ("not" in x) walk(x.not);
    else if ("matched" in x) return;
    else if ("days_between" in x) x.days_between.forEach((f) => out.add(f.split(".")[0] as Side));
    else out.add(x.field.split(".")[0] as Side);
  };
  walk(c);
  return out;
}

/** The notes for a match: how keys were compared. */
export function matchNotes(steps: Array<"trim" | "lowercase">): string[] {
  if (steps.length === 0) return ["Keys were compared exactly: \"ABC\" and \"abc \" are different customers."];
  const how = steps.map((s) => (s === "trim" ? "trimmed of spaces" : "lowercased")).join(" and ");
  return [`Keys were ${how} before comparing, so values that differ only that way count as the same customer.`];
}

/** Warnings every engine adds to a check, from its counts. */
export function checkWarnings(r: MatchCheckResult, otherFile: string): string[] {
  const out: string[] = [];
  if (r.customers !== r.count) {
    out.push(`${r.count} rows meet this, for ${r.customers} customers: some customers are on more than one row, or have no key. Quote customers when you mean customers.`);
  }
  if (r.otherSideRepeats > 0) {
    out.push(`${r.otherSideRepeats} customer(s) here match more than one row in ${otherFile}. A condition on ${otherFile} holds if any one of those rows meets it.`);
  }
  return out;
}

export function normaliseKey(v: string, steps: Array<"trim" | "lowercase">): string {
  // é typed as one character or as e plus an accent is the same letter.
  let out = steps.length ? v.normalize("NFC") : v;
  for (const s of steps) out = s === "trim" ? out.trim() : out.toLowerCase();
  return out;
}

type Side_ = {
  ds: Dataset;
  keys: string[]; // normalised key per row ("" when blank)
  byKey: Map<string, number[]>; // key -> row indices
  blankKeys: number;
};

function indexSide(ds: Dataset, key: string, steps: Array<"trim" | "lowercase">, label: string): Side_ {
  const col = requireColumn(ds, key, label);
  const byKey = new Map<string, number[]>();
  let blankKeys = 0;
  const keys = columnValues(ds, col).map((raw, r) => {
    if (isBlank(raw)) {
      blankKeys++;
      return "";
    }
    const k = normaliseKey(raw, steps);
    const list = byKey.get(k);
    if (list) list.push(r);
    else byKey.set(k, [r]);
    return k;
  });
  return { ds, keys, byKey, blankKeys };
}

/** A value as whole pence, or null when it isn't a number. Accepts 1,200.50,
 * £1,200.50, -12.5. Anything past two decimals is rounded half up. */
export function toPence(raw: string): number | null {
  const m = raw.trim().match(/^(-)?[£$€]?(-)?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?$/);
  if (!m || (m[3] === undefined && m[4] === undefined) || (m[1] && m[2])) return null;
  const whole = Number((m[3] ?? "0").replace(/,/g, ""));
  const frac = (m[4] ?? "").padEnd(3, "0");
  let pence = whole * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  if (m[1] || m[2]) pence = -pence;
  return pence;
}

/** Sums are added as whole units of 10^-18 in a BigInt, so no value is
 * rounded before it is added (0.125 + 0.125 is 0.25, not 0.26 from pence) and
 * no total loses digits. A value with more than 18 decimals is the only thing
 * ever rounded, and the result says so. */
export const SUM_SCALE = 18;

/** A value in units of 10^-18, or null when it isn't a number. Accepts
 * 1,200.50, £1,200.50, -12.5, 1e21, 2.5E-7. Past 18 decimals it is rounded
 * half up. */
export function toUnits(raw: string): bigint | null {
  const p = numberParts(raw);
  if (!p) return null;
  const shift = p.exp + SUM_SCALE;
  if (shift >= 0) return p.digits * 10n ** BigInt(shift);
  const div = 10n ** BigInt(-shift);
  const neg = p.digits < 0n;
  const abs = neg ? -p.digits : p.digits;
  const q = (abs * 2n + div) / (2n * div);
  return neg ? -q : q;
}

/** How many decimals a number cell holds, as written (1.5e-3 holds 4). */
export function decimalsOf(raw: string): number {
  const p = numberParts(raw);
  return p ? Math.max(0, -p.exp) : 0;
}

/** A running exact sum: what every engine adds a sum column into. */
export class ExactSum {
  units = 0n;
  values = 0;
  skipped = 0;
  decimals = 0;
  /** Currency symbols seen on added values. More than one means the total
   * adds different currencies together. */
  currencies = new Set<string>();
  add(raw: string): void {
    const v = toUnits(raw);
    if (v === null) {
      this.skipped++;
      return;
    }
    this.units += v;
    this.values++;
    this.decimals = Math.max(this.decimals, decimalsOf(raw));
    const c = currencyOf(raw);
    if (c) this.currencies.add(c);
  }
}

/** The currency symbol on a number cell, if any. */
export function currencyOf(raw: string): string | null {
  return raw.match(/[£$€]/)?.[0] ?? null;
}

export function mixedCurrencyWarning(field: string, currencies: Iterable<string>): string {
  return `${field} has values in more than one currency (${[...currencies].sort().join(" ")}). The sum adds them as plain numbers, so it is not a total in any one currency. Count or sum each currency separately.`;
}

/** An integer count of 10^-scale units as a plain decimal string, no
 * trailing zeros: 1250n at scale 3 is "1.25". */
export function unitsToDecimal(units: bigint, scale: number): string {
  const neg = units < 0n;
  const digits = (neg ? -units : units).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const frac = digits.slice(digits.length - scale).replace(/0+$/, "");
  const out = frac ? `${whole}.${frac}` : whole;
  return neg && out !== "0" ? `-${out}` : out;
}

/** A JSON number keeps about 15 significant digits for sure. More than that
 * and the exact figure goes out as text too. */
function significantDigits(dec: string): number {
  return dec.replace(/^-/, "").replace(".", "").replace(/^0+/, "").length;
}

export type SumFigures = {
  total: number;
  average: number | null;
  /** The exact total as text, when it has more digits than a JSON number keeps. */
  totalExact?: string;
  /** The average as text, when it has more digits than a JSON number keeps. */
  averageExact?: string;
};

/** Total and average from an exact sum. The total is exact; the average is
 * rounded half up to two decimals, or to as many decimals as the values have. */
export function sumFigures(units: bigint, values: number, decimals: number): SumFigures {
  const totalDec = unitsToDecimal(units, SUM_SCALE);
  const out: SumFigures = { total: Number(totalDec), average: null };
  if (significantDigits(totalDec) > 15) out.totalExact = totalDec;
  if (values === 0) return out;
  const places = Math.min(Math.max(2, decimals), SUM_SCALE);
  const k = BigInt(values);
  const neg = units < 0n;
  const abs = neg ? -units : units;
  // |units| / values in units of 10^-places, rounded half up.
  const den = k * 10n ** BigInt(SUM_SCALE - places);
  const q = (abs * 2n + den) / (2n * den);
  const avgDec = unitsToDecimal(neg ? -q : q, places);
  out.average = Number(avgDec);
  if (significantDigits(avgDec) > 15) out.averageExact = avgDec;
  return out;
}

/** Warnings every engine adds to a sum the same way. */
export function sumWarnings(field: string, f: SumFigures, decimals: number): string[] {
  const w: string[] = [];
  if (decimals > SUM_SCALE) w.push(`${field} has values with more than ${SUM_SCALE} decimals; those were rounded at the ${SUM_SCALE}th decimal before adding.`);
  if (f.totalExact) w.push(`The total of ${field} has more digits than a JSON number keeps, so total is rounded; the exact total is in totalExact.`);
  return w;
}

export const roundHalfUp = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

export const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

/** Check a list of match checks against the columns each side has, and work
 * out "today" for date conditions. Shared by both engines, so a typo fails the
 * same way wherever the data lives. */
export function validateChecks(
  checks: MatchCheck[],
  hasColumn: (side: Side, column: string) => boolean,
  asOfIn: string | undefined,
  rules: Rules,
): string | null {
  checks.forEach((c, i) => {
    if (c.rows !== "left" && c.rows !== "right") {
      throw new Error(`checks[${i}].rows must be "left" or "right".`);
    }
    validateCondition(c.where, hasColumn, `checks[${i}].where`);
    if (c.sum !== undefined) {
      const m = typeof c.sum === "string" ? c.sum.match(/^(left|right)\.(.+)$/) : null;
      if (!m) throw new Error(`checks[${i}].sum must be written as left.<column> or right.<column>.`);
      if (m[1] !== c.rows) {
        throw new Error(`checks[${i}].sum must be a column on the side being counted (${c.rows}), so a repeated key can't add a value twice.`);
      }
      if (!hasColumn(m[1] as Side, m[2])) throw new Error(`checks[${i}].sum: the ${m[1]} file has no column called ${m[2]}.`);
    }
    if (c.days !== undefined) {
      const side = validateDatePair(c.days, hasColumn, `checks[${i}].days`);
      if (side !== c.rows) {
        throw new Error(`checks[${i}].days must be dates on the side being counted (${c.rows}), so a repeated key can't count a gap twice.`);
      }
    }
  });
  const asOf = asOfIn ?? rules.as_of ?? null;
  if (asOf !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    throw new Error(`asOf must be an ISO date like 2026-11-01, got ${asOf}.`);
  }
  if (asOf === null && checks.some((c) => usesDates(c.where))) {
    throw new Error("A date condition needs asOf, or as_of in the rules file. Sift never uses the clock, so counts stay repeatable.");
  }

  return asOf;
}

export function matchFiles(request: MatchRequest, rules: Rules = {}): MatchResult {
  return matchDatasets(readTableSync(request.left.file), readTableSync(request.right.file), request, rules);
}

/** Any supported formats, Parquet included; the two files can differ. */
export async function matchTables(request: MatchRequest, rules: Rules = {}): Promise<MatchResult> {
  const [l, r] = await Promise.all([readTable(request.left.file), readTable(request.right.file)]);
  return matchDatasets(l, r, request, rules);
}

export function matchDatasets(leftDs: Dataset, rightDs: Dataset, request: MatchRequest, rules: Rules = {}): MatchResult {
  const steps = request.normaliseKeys ?? [];
  const listN = checkListKeys(request.listKeys);
  const L = indexSide(leftDs, request.left.key, steps, "The left file");
  const R = indexSide(rightDs, request.right.key, steps, "The right file");

  let matched = 0;
  for (const k of L.byKey.keys()) if (R.byKey.has(k)) matched++;
  const leftOnly = L.byKey.size - matched;
  const rightOnly = R.byKey.size - matched;
  const matchRate = L.byKey.size === 0 ? 0 : matched / L.byKey.size;

  const rowsMatched = (a: Side_, b: Side_) => a.keys.filter((k) => k !== "" && b.byKey.has(k)).length;
  const several = (s: Side_) => [...s.byKey.values()].filter((v) => v.length > 1).length;

  // Conditions.
  const checks = request.checks ?? [];
  const sides: Record<Side, Side_> = { left: L, right: R };
  const hasColumn = (side: Side, column: string) => columnIndex(sides[side].ds, column) !== -1;
  const asOf = validateChecks(checks, hasColumn, request.asOf, rules);

  const results: MatchCheckResult[] = checks.map((check) => {
    const self = sides[check.rows];
    const other = check.rows === "left" ? R : L;
    const ctx = makeContext(asOf ?? undefined);
    const sumCol = check.sum ? columnIndex(self.ds, check.sum.slice(check.rows.length + 1)) : -1;
    let count = 0;
    const customers = new Set<string>();
    const acc = new ExactSum();
    const dayCols = check.days ? check.days.map((f) => columnIndex(self.ds, f.slice(check.rows.length + 1))) : null;
    const gaps: number[] = [];
    let daysSkipped = 0;
    for (let r = 0; r < self.ds.rows.length; r++) {
      const key = self.keys[r];
      const partners = key === "" ? undefined : other.byKey.get(key);
      const view: RowView = {
        self: check.rows,
        matched: partners !== undefined,
        get(side, column) {
          if (side === check.rows) return [self.ds.rows[r][columnIndex(self.ds, column)] ?? ""];
          if (!partners) return null;
          const c = columnIndex(other.ds, column);
          return partners.map((p) => other.ds.rows[p][c] ?? "");
        },
      };
      if (evaluate(check.where, view, ctx)) {
        count++;
        if (key !== "") customers.add(key);
        if (dayCols) {
          const from = cellToDay(self.ds.rows[r][dayCols[0]] ?? "");
          const to = cellToDay(self.ds.rows[r][dayCols[1]] ?? "");
          if (from == null || to == null) daysSkipped++;
          else gaps.push(to - from);
        }
        if (sumCol !== -1) acc.add(self.ds.rows[r][sumCol] ?? "");
      }
    }
    // Unreadable and blank dates over the whole column of each side, the
    // same way the duckdb engine counts them.
    const warnings = dateFields(check.where).flatMap((f) => {
      const [side, ...rest] = f.split(".");
      const ds = side === "left" ? L.ds : R.ds;
      const values = columnValues(ds, columnIndex(ds, rest.join(".")));
      const days = values.map(cellToDay);
      const blank = testsBlank(check.where, f) ? 0 : days.filter((d) => d === null).length;
      return dateWarnings(f, days.filter((d) => d === undefined).length, blank, dateOrderCounts(values));
    });
    for (const f of numberFields(check.where)) {
      const [side, ...rest] = f.split(".");
      const ds = side === "left" ? L.ds : R.ds;
      const bad = columnValues(ds, columnIndex(ds, rest.join("."))).filter((v) => !isBlank(v) && cellNumber(v) === null).length;
      warnings.push(...numberWarnings(f, bad));
    }
    const otherSide: Side = check.rows === "left" ? "right" : "left";
    const otherSideRepeats = sidesRead(check.where).has(otherSide)
      ? [...self.byKey.keys()].filter((k) => (other.byKey.get(k)?.length ?? 0) > 1).length
      : 0;
    const result: MatchCheckResult = {
      name: check.name, rows: check.rows, count, of: self.ds.rows.length,
      customers: customers.size, customersOf: self.byKey.size, otherSideRepeats, warnings,
    };
    if (listN) result.keys = listedKeys(request, check.rows, [...customers].sort(byteOrder).slice(0, listN), customers.size);
    warnings.push(...checkWarnings(result, request[otherSide].file));
    if (check.sum) {
      const { skipped } = acc;
      const figures = sumFigures(acc.units, acc.values, acc.decimals);
      result.sum = { field: check.sum, ...figures, values: acc.values, skipped };
      warnings.push(...sumWarnings(check.sum, figures, acc.decimals));
      if (acc.currencies.size > 1) warnings.push(mixedCurrencyWarning(check.sum, acc.currencies));
      if (skipped > 0) {
        warnings.push(`${skipped} value(s) in ${check.sum} were blank or not numbers, so they were left out of the sum and average.`);
      }
    }
    if (check.days) {
      const sorted = [...gaps].sort((a, b) => a - b);
      const n = sorted.length;
      const one = (x: number) => roundHalfUp(x * 10) / 10;
      const median = n === 0 ? null : one(n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2);
      const negative = sorted.filter((g) => g < 0).length;
      result.days = {
        from: check.days[0], to: check.days[1],
        median,
        average: n === 0 ? null : one(sorted.reduce((a, b) => a + b, 0) / n),
        min: n === 0 ? null : sorted[0],
        max: n === 0 ? null : sorted[n - 1],
        values: n, skipped: daysSkipped, negative,
      };
      if (daysSkipped > 0) {
        warnings.push(`${daysSkipped} row(s) were skipped because a date in ${check.days[0]} or ${check.days[1]} was blank or unreadable.`);
      }
      if (negative > 0) {
        warnings.push(`${negative} row(s) have ${check.days[1]} before ${check.days[0]}, so their gap is negative. Worth checking.`);
      }
    }
    return result;
  });

  return {
    left: {
      file: request.left.file, key: request.left.key, rows: L.ds.rows.length,
      blankKeys: L.blankKeys, distinctKeys: L.byKey.size, keysOnSeveralRows: several(L),
    },
    right: {
      file: request.right.file, key: request.right.key, rows: R.ds.rows.length,
      blankKeys: R.blankKeys, distinctKeys: R.byKey.size, keysOnSeveralRows: several(R),
    },
    matched,
    leftOnly,
    rightOnly,
    matchRate: Math.round(matchRate * 10000) / 10000,
    matchRatePct: pct(matchRate),
    leftRowsMatched: rowsMatched(L, R),
    rightRowsMatched: rowsMatched(R, L),
    asOf,
    keysNormalised: steps,
    notes: matchNotes(steps),
    checks: results,
    ...(listN ? {
      leftOnlyKeys: listedKeys(request, "left", [...L.byKey.keys()].filter((k) => !R.byKey.has(k)).sort(byteOrder).slice(0, listN), leftOnly),
      rightOnlyKeys: listedKeys(request, "right", [...R.byKey.keys()].filter((k) => !L.byKey.has(k)).sort(byteOrder).slice(0, listN), rightOnly),
    } : {}),
  };
}
