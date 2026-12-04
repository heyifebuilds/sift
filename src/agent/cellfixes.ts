import { applyOps } from "../lib/fixes";
import { isBlank, isCurrencyText, isNumberLike, needsTrim, normalizeNumber, parseDate } from "../lib/normalize";
import type { Dataset, FixType } from "../lib/types";
import { dateFields, evaluate, makeContext, prefixFields, usesDates, validateSingleCondition, type Condition, type RowView } from "./conditions";
import type { FormatChecker } from "./formats";
import { columnIndex } from "./read";
import type { Rules } from "./types";

// General per-cell fixes for any column: trim, case, map_values, number,
// date_format, strip_currency, set_if and blank_to.
// Each is a FormatChecker, so it runs through the same dry run, guardrails,
// receipt and byte-exact undo as the contact fixes.
//
// Where the browser cleaner has the same fix, the value is worked out by its
// code in src/lib/fixes.ts, not a copy. Where the browser would guess, this
// side flags the value and leaves it alone.
//
// No fix here quotes a value back to the agent. Change patterns are written
// in words, or (for numbers) with every digit masked as 9.

export type FixParams = Record<string, unknown>;

/** Run one of the browser's cell fixes on a single value. */
function libCell(type: FixType, value: string, params?: Record<string, unknown>): string {
  // rawResult: the fix planner flags a value that would become a formula, with a reason.
  const out = applyOps({ columns: ["v"], rows: [[value]] }, [{ id: "agent", type, columnIndex: 0, params: { ...params, rawResult: true } }]);
  return out.dataset.rows[0][0] ?? "";
}

function only(params: FixParams, fix: string, allowed: string[]): void {
  for (const k of Object.keys(params)) {
    if (!allowed.includes(k)) {
      throw new Error(`The ${fix} fix has no setting called ${k}. Settings: ${allowed.length ? allowed.join(", ") : "none"}.`);
    }
  }
}

// --- trim -------------------------------------------------------------------

export function trimFix(params: FixParams): FormatChecker {
  only(params, "trim", []);
  return {
    name: "no spaces at either end, single spaces inside",
    check(value) {
      if (!needsTrim(value)) return { status: "standard" };
      return { status: "fixable", fixed: libCell("trim_whitespace", value) };
    },
    describeChange: () => ({ from: "extra spaces", to: "trimmed" }),
  };
}

// --- case -------------------------------------------------------------------

export const CASE_STYLES = ["upper", "lower", "title", "sentence"] as const;
type CaseStyle = (typeof CASE_STYLES)[number];

function caseShape(v: string): string {
  const hasUpper = /\p{Lu}/u.test(v);
  const hasLower = /\p{Ll}/u.test(v);
  if (hasUpper && !hasLower) return "all capitals";
  if (hasLower && !hasUpper) return "all lower case";
  return "mixed case";
}

export function caseFix(params: FixParams): FormatChecker {
  only(params, "case", ["style"]);
  const style = params.style as CaseStyle;
  if (!CASE_STYLES.includes(style)) {
    throw new Error(`The case fix needs style: one of ${CASE_STYLES.join(", ")}.`);
  }
  const to = (v: string): string => {
    switch (style) {
      case "upper": return v.toUpperCase();
      case "lower": return libCell("standardize_case", v, { style: "lower" });
      case "title": return libCell("standardize_case", v, { style: "title" });
      case "sentence": {
        // First letter of the value in capitals, every other letter lower case.
        const lower = v.toLowerCase();
        const i = lower.search(/\p{L}/u);
        return i === -1 ? lower : lower.slice(0, i) + lower[i].toUpperCase() + lower.slice(i + 1);
      }
    }
  };
  const names: Record<CaseStyle, string> = {
    upper: "all capitals",
    lower: "all lower case",
    title: "title case, keeping acronyms and known brand spellings",
    sentence: "sentence case: first letter a capital, the rest lower case",
  };
  return {
    name: names[style],
    check(value) {
      const fixed = to(value);
      return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
    },
    describeChange: (from) => ({ from: caseShape(from), to: names[style] }),
  };
}

// --- map_values -------------------------------------------------------------

/** The lookup table: given inline as map, or by name from the rules file's value_maps. */
function lookupTable(params: FixParams, rules: Rules): Record<string, string> {
  const inline = params.map;
  const named = params.mapName;
  if ((inline === undefined) === (named === undefined)) {
    throw new Error("The map_values fix needs exactly one of map (a {from: to} table) or mapName (a table in the rules file's value_maps).");
  }
  let table: unknown = inline;
  if (named !== undefined) {
    if (typeof named !== "string") throw new Error("mapName must be the name of a table in the rules file's value_maps.");
    const maps = rules.value_maps ?? {};
    if (!Object.hasOwn(maps, named)) {
      const known = Object.keys(maps);
      throw new Error(`The rules file has no value map called ${named}.${known.length ? ` Value maps: ${known.join(", ")}.` : ""}`);
    }
    table = maps[named];
  }
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    throw new Error("The map must be an object of {from: to} text values.");
  }
  const entries = Object.entries(table as Record<string, unknown>);
  if (entries.length === 0) throw new Error("The map is empty, so there is nothing to change.");
  for (const [from, to] of entries) {
    if (typeof to !== "string") throw new Error(`The map's value for ${JSON.stringify(from)} must be text.`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

export function mapValuesFix(params: FixParams, rules: Rules): FormatChecker {
  only(params, "map_values", ["map", "mapName"]);
  const table = lookupTable(params, rules);
  // A value already equal to one of the targets is fine as it is.
  const targets = new Set(Object.values(table));
  return {
    name: "values from the lookup table",
    check(value) {
      // Exact match only: no trimming, no case folding, no near matches.
      if (Object.hasOwn(table, value)) {
        const fixed = libCell("map_values", value, { map: table });
        return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
      }
      if (targets.has(value)) return { status: "standard" };
      return { status: "flag", reason: "not in the lookup table, left as it is" };
    },
    // The agent wrote the table, so naming its entries gives nothing away.
    describeChange: (from, to) => ({ from, to }),
  };
}

// --- number -----------------------------------------------------------------

/** An exact decimal: digits as a whole number, and how many of them are after the point. */
type Dec = { m: bigint; s: number };

const DEC_RE = /^-?\d+(?:\.\d+)?$/;

function parseDec(text: string): Dec {
  const neg = text.startsWith("-");
  const body = neg ? text.slice(1) : text;
  const [whole, frac = ""] = body.split(".");
  const m = BigInt(whole + frac);
  return { m: neg ? -m : m, s: frac.length };
}

function rescale(d: Dec, s: number): Dec {
  return s >= d.s ? { m: d.m * 10n ** BigInt(s - d.s), s } : roundTo(d, s);
}

/** Round half away from zero to s decimals. */
function roundTo(d: Dec, s: number): Dec {
  if (s >= d.s) return rescale(d, s);
  const div = 10n ** BigInt(d.s - s);
  const neg = d.m < 0n;
  const a = neg ? -d.m : d.m;
  let q = a / div;
  if ((a % div) * 2n >= div) q += 1n;
  return { m: neg ? -q : q, s };
}

function formatDec(d: Dec): string {
  const neg = d.m < 0n;
  let digits = (neg ? -d.m : d.m).toString();
  if (d.s > 0) {
    digits = digits.padStart(d.s + 1, "0");
    digits = `${digits.slice(0, -d.s)}.${digits.slice(-d.s)}`;
  }
  return neg && /[1-9]/.test(digits) ? `-${digits}` : digits;
}

export const NUMBER_OPS = ["add", "multiply", "round"] as const;
type NumberOp = (typeof NUMBER_OPS)[number];

/** A number setting as an exact decimal. Numbers in JSON are read as written. */
function decSetting(v: unknown, what: string): Dec {
  const text = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : "";
  if (!DEC_RE.test(text)) throw new Error(`${what} must be a plain number like 5, -2.5 or 0.95, got ${JSON.stringify(v)}.`);
  return parseDec(text);
}

export function numberFix(params: FixParams): FormatChecker {
  only(params, "number", ["op", "value", "decimals"]);
  const op = params.op as NumberOp;
  if (!NUMBER_OPS.includes(op)) throw new Error(`The number fix needs op: one of ${NUMBER_OPS.join(", ")}.`);
  const decimals = params.decimals;
  if (decimals !== undefined && (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 10)) {
    throw new Error("decimals must be a whole number from 0 to 10.");
  }
  if (op === "round" && decimals === undefined) throw new Error("The number fix with op round needs decimals, e.g. 2.");
  if (op === "round" && params.value !== undefined) throw new Error("The number fix with op round takes decimals, not value.");

  // add takes a number, or a percentage like "+5%" or "-10%" of the value
  // itself. multiply takes a number.
  let operand: Dec | null = null;
  let percent: Dec | null = null;
  let label = "";
  if (op !== "round") {
    const raw = params.value;
    if (raw === undefined) throw new Error(`The number fix with op ${op} needs value.`);
    const pctMatch = typeof raw === "string" ? raw.trim().match(/^([+-]?)(\d+(?:\.\d+)?)%$/) : null;
    if (pctMatch) {
      if (op !== "add") throw new Error('A percentage only goes with op add, e.g. {"op": "add", "value": "+5%"}.');
      percent = parseDec(`${pctMatch[1] === "-" ? "-" : ""}${pctMatch[2]}`);
      label = `${pctMatch[1] === "-" ? "minus" : "plus"} ${pctMatch[2]}%`;
    } else {
      operand = decSetting(raw, "value");
      label = op === "add" ? `plus ${formatDec(operand)}` : `times ${formatDec(operand)}`;
    }
  }

  const compute = (v: Dec): Dec => {
    if (op === "round") return roundTo(v, decimals as number);
    let out: Dec;
    if (percent) {
      // v * (100 + p) / 100, exactly.
      const factor = { m: 100n * 10n ** BigInt(percent.s) + percent.m, s: percent.s + 2 };
      out = { m: v.m * factor.m, s: v.s + factor.s };
    } else if (op === "add") {
      const s = Math.max(v.s, operand!.s);
      out = { m: rescale(v, s).m + rescale(operand!, s).m, s };
    } else {
      out = { m: v.m * operand!.m, s: v.s + operand!.s };
    }
    // Without decimals: an add keeps the longer of the two decimal places;
    // a multiply or percentage keeps the value's own decimal places.
    const keep = decimals ?? (op === "add" && !percent ? out.s : v.s);
    return roundTo(out, keep as number);
  };

  const rounding = decimals !== undefined
    ? `${decimals} decimal place${decimals === 1 ? "" : "s"}`
    : op === "add" && !percent ? "the longer of the two decimal places" : "the value's own decimal places";
  const name = op === "round"
    ? `rounded half up to ${rounding}`
    : `${label}, rounded half up to ${rounding}`;

  return {
    name,
    check(value) {
      const t = value.trim();
      if (/[$£€¥]/.test(t)) return { status: "flag", reason: "has a currency symbol, run strip_currency first" };
      if (!isNumberLike(t)) {
        if ((t.match(/\./g) ?? []).length > 1) return { status: "flag", reason: "more than one decimal point" };
        return { status: "flag", reason: "not a plain number" };
      }
      // Thousands separators are taken out by the browser's own number fix.
      const clean = libCell("standardize_numbers", t);
      const fixed = formatDec(compute(parseDec(normalizeNumber(clean))));
      return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
    },
  };
}

// --- date_format ------------------------------------------------------------

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DATE_TOKEN = /YYYY|MMMM|MMM|MM|M|DD|D/g;

export const DATE_ORDERS = ["day_first", "month_first"] as const;
type DateOrder = (typeof DATE_ORDERS)[number];

/** Check a target pattern: YYYY, one month token, one day token, and only
 * spaces, commas, dots, dashes or slashes between them. */
function checkPattern(to: unknown): string {
  if (typeof to !== "string" || to === "") {
    throw new Error('The date_format fix needs to: the format to write, e.g. "YYYY-MM-DD" or "DD/MM/YYYY".');
  }
  const tokens = to.match(DATE_TOKEN) ?? [];
  const rest = to.replace(DATE_TOKEN, "");
  const count = (re: RegExp) => tokens.filter((t) => re.test(t)).length;
  if (!/^[ ,./-]*$/.test(rest) || count(/^YYYY$/) !== 1 || count(/^M/) !== 1 || count(/^D/) !== 1) {
    throw new Error(`to must use YYYY, a month (MM, M, MMM or MMMM) and a day (DD or D) once each, with spaces, commas, dots, dashes or slashes between, got ${JSON.stringify(to)}.`);
  }
  return to;
}

function formatIso(iso: string, pattern: string): string {
  const [y, m, d] = iso.split("-");
  const mi = Number(m) - 1;
  return pattern.replace(DATE_TOKEN, (t) => ({
    YYYY: y, MMMM: MONTH_LONG[mi], MMM: MONTH_SHORT[mi], MM: m, M: String(Number(m)), DD: d, D: String(Number(d)),
  })[t]!);
}

const NUMERIC_DATE = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/;

/** 03/04/2026: both parts could be a month, and they differ. */
export function isAmbiguousDate(v: string): boolean {
  const m = v.trim().match(NUMERIC_DATE);
  return m !== null && Number(m[1]) <= 12 && Number(m[2]) <= 12 && Number(m[1]) !== Number(m[2]);
}

function dateFormatChecker(params: FixParams, rules: Rules): FormatChecker {
  only(params, "date_format", ["to", "order"]);
  const to = checkPattern(params.to);
  const order = (params.order ?? rules.date_order) as DateOrder | undefined;
  if (order !== undefined && !DATE_ORDERS.includes(order)) {
    throw new Error(`order must be day_first or month_first, got ${JSON.stringify(order)}.`);
  }
  return {
    name: `dates written as ${to}`,
    check(value) {
      const v = value.trim();
      if (/^\d{4}-\d{1,2}-\d{1,2}[T ]/.test(v)) return { status: "flag", reason: "has a time of day, which this format would drop" };
      const numeric = v.match(NUMERIC_DATE);
      if (numeric) {
        const a = Number(numeric[1]);
        const b = Number(numeric[2]);
        if (a <= 12 && b <= 12 && a !== b && order === undefined) {
          return { status: "flag", reason: "day and month could be either way round; set order to day_first or month_first" };
        }
        // A date that only works the other way round contradicts the order
        // the person confirmed (12/13/2026 under day_first). Flag it: it also
        // puts the column's either-way dates in doubt.
        if (order === "day_first" && a <= 12 && b > 12) {
          return { status: "flag", reason: "only works month first, but the order given is day_first" };
        }
        if (order === "month_first" && a > 12 && b <= 12) {
          return { status: "flag", reason: "only works day first, but the order given is month_first" };
        }
      }
      if (!/\d{4}/.test(v)) {
        if (parseDate(v, true)) return { status: "flag", reason: "two-digit year, so the century is not certain" };
        return { status: "flag", reason: "not a readable date" };
      }
      if (!parseDate(v, order !== "month_first")) return { status: "flag", reason: "not a readable date" };
      // The browser cleaner's own date fix turns the value into YYYY-MM-DD.
      const iso = libCell("normalize_dates", v, { dayFirst: order !== "month_first" });
      const fixed = formatIso(iso, to);
      return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
    },
    describeChange: (from, fixed) => ({ from: dateShape(from), to: dateShape(fixed) }),
  };
}

/** A date's shape with every digit masked and month names kept: 9 Mar 9999. */
function dateShape(v: string): string {
  return v.replace(/\d/g, "9");
}

// --- strip_currency -------------------------------------------------------

const SYMBOLS = /[$£€¥]/g;

function stripCurrencyChecker(params: FixParams, ds?: Dataset, col?: number): FormatChecker {
  only(params, "strip_currency", []);
  // Mixed currencies in one column can't be made into one number column by
  // taking the symbols off, so every value with a symbol is flagged instead.
  const seen = new Set<string>();
  if (ds && col !== undefined) {
    for (const r of ds.rows) for (const m of (r[col] ?? "").match(SYMBOLS) ?? []) seen.add(m);
  }
  const mixed = seen.size > 1 ? [...seen].sort().join(" and ") : null;
  return {
    name: "plain numbers: no currency symbols or thousands separators",
    check(value) {
      const t = value.trim();
      const hasSymbol = /[$£€¥]/.test(t);
      if (hasSymbol && mixed) return { status: "flag", reason: `the column mixes currencies (${mixed})` };
      if (hasSymbol) {
        // The browser cleaner's own check and strip, then a check that the
        // thousands separators were in the right places.
        if (!isCurrencyText(t) || !isNumberLike(t.replace(/^[$£€¥]\s?/, ""))) {
          return { status: "flag", reason: "has a currency symbol but is not a plain amount" };
        }
        const fixed = libCell("strip_currency", t);
        return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
      }
      if (isNumberLike(t)) {
        const fixed = normalizeNumber(libCell("standardize_numbers", t));
        return fixed === value ? { status: "standard" } : { status: "fixable", fixed };
      }
      return { status: "flag", reason: "not an amount" };
    },
  };
}

// --- blank_to -------------------------------------------------------------

function fillValue(params: FixParams, fix: string): string {
  const v = params.value;
  if (typeof v !== "string" || isBlank(v)) throw new Error(`The ${fix} fix needs value: the text to write, not blank.`);
  return v;
}

function blankToChecker(params: FixParams): FormatChecker {
  only(params, "blank_to", ["value"]);
  const value = fillValue(params, "blank_to");
  return {
    name: `blank cells set to the given value`,
    blanks: true,
    check(v) {
      return isBlank(v) ? { status: "fixable", fixed: value } : { status: "standard" };
    },
    // The agent chose the new value, so naming it gives nothing away.
    describeChange: () => ({ from: "blank", to: value }),
  };
}

// --- set_if ---------------------------------------------------------------

function setIfChecker(params: FixParams, rules: Rules, ds?: Dataset): FormatChecker {
  only(params, "set_if", ["value", "where", "asOf"]);
  const value = params.value;
  if (typeof value !== "string") throw new Error("The set_if fix needs value: the text to write (it may be blank to clear the cell).");
  if (params.where === undefined) throw new Error("The set_if fix needs where: a condition on this file's columns, as in sift_count.");
  const asOf = (params.asOf ?? rules.as_of) as string | undefined;
  if (asOf !== undefined && (typeof asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(asOf))) {
    throw new Error(`asOf must be an ISO date like 2026-11-01, got ${JSON.stringify(asOf)}.`);
  }
  const where = params.where as Condition;
  if (ds) validateSingleCondition(where, (c) => columnIndex(ds, c) !== -1, "params.where");
  else if (typeof where !== "object" || where === null || Array.isArray(where)) throw new Error("params.where must be an object.");
  if (asOf === undefined && ds && usesDates(where)) {
    throw new Error("A date condition needs asOf, or as_of in the rules file. Sift never uses the clock, so fixes stay repeatable.");
  }
  const cond = prefixFields(where, "left");
  const ctx = makeContext(asOf);
  // Conditions read 03/04/2026 day first. Counting can live with that, but a
  // fix can't: a row whose date could be either way round is flagged.
  const dateCols = ds ? dateFields(where).map((f) => columnIndex(ds, f)) : [];
  let met = 0;
  return {
    name: `set where the condition holds`,
    blanks: true,
    check: () => ({ status: "standard" }),
    checkRow(v, row) {
      if (dateCols.some((c) => isAmbiguousDate(row[c] ?? ""))) {
        return { status: "flag", reason: "a date the condition reads could be either way round, so the row is left as it is" };
      }
      const view: RowView = { self: "left", matched: true, get: (_s, column) => [row[columnIndex(ds!, column)] ?? ""] };
      if (!evaluate(cond, view, ctx)) return { status: "standard" };
      met++;
      return v === value ? { status: "standard" } : { status: "fixable", fixed: value };
    },
    describeChange: (from) => ({ from: isBlank(from) ? "blank" : "another value", to: value }),
    // Rows with a date the condition couldn't read count as not met, and are
    // left as they are.
    report: () => ({ conditionMet: met, unreadableDates: [...ctx.badDates.values()].reduce((a, b) => a + b, 0) }),
  };
}

// --- The table ------------------------------------------------------------

export type GeneralFix = {
  label: string;
  /** Check the settings before the file is read. Throws on a mistake. */
  validate: (params: FixParams, rules: Rules) => void;
  build: (params: FixParams, rules: Rules, ds: Dataset, col: number) => FormatChecker;
  fillBlanksOnly?: boolean;
};

/** A fix whose checker doesn't need the file: validating is building. */
const simple = (label: string, make: (p: FixParams, r: Rules) => FormatChecker): GeneralFix => ({
  label, validate: (p, r) => void make(p, r), build: (p, r) => make(p, r),
});

export const GENERAL_FIXES: Record<string, GeneralFix> = {
  trim: simple("trim spaces", (p) => trimFix(p)),
  case: simple("change case", (p) => caseFix(p)),
  map_values: simple("map values with a lookup table", (p, r) => mapValuesFix(p, r)),
  number: simple("number arithmetic", (p) => numberFix(p)),
  date_format: simple("reformat dates", (p, r) => dateFormatChecker(p, r)),
  strip_currency: {
    label: "strip currency symbols",
    validate: (p) => void stripCurrencyChecker(p),
    build: (p, _r, ds, col) => stripCurrencyChecker(p, ds, col),
  },
  set_if: {
    label: "set a value where a condition holds",
    validate: (p, r) => void setIfChecker(p, r),
    build: (p, r, ds) => setIfChecker(p, r, ds),
  },
  blank_to: { ...simple("fill blank cells", (p) => blankToChecker(p)), fillBlanksOnly: true },
};

export { dateFormatChecker as dateFormatFix, stripCurrencyChecker as stripCurrencyFix, blankToChecker as blankToFix, setIfChecker as setIfFix };
