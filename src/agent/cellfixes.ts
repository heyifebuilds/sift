import { applyOps } from "../lib/fixes";
import { isNumberLike, needsTrim, normalizeNumber } from "../lib/normalize";
import type { FixType } from "../lib/types";
import type { FormatChecker } from "./formats";
import type { Rules } from "./types";

// General per-cell fixes for any column: trim, case, map_values, number.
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
  const out = applyOps({ columns: ["v"], rows: [[value]] }, [{ id: "agent", type, columnIndex: 0, params }]);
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

// --- The table ------------------------------------------------------------

export type GeneralFix = {
  label: string;
  build: (params: FixParams, rules: Rules) => FormatChecker;
};

export const GENERAL_FIXES: Record<string, GeneralFix> = {
  trim: { label: "trim spaces", build: (p) => trimFix(p) },
  case: { label: "change case", build: (p) => caseFix(p) },
  map_values: { label: "map values with a lookup table", build: (p, r) => mapValuesFix(p, r) },
  number: { label: "number arithmetic", build: (p) => numberFix(p) },
};
