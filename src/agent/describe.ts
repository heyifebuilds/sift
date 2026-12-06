// A condition in plain English, for the person approving a rule. No imports
// that need Node, so the browser app can use it too.

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Text from a file, made safe to show a person. Control characters could
 * redraw a terminal or fake a line; direction marks could show a name
 * backwards. Each run becomes one space.
 */
export function clean(text: unknown): string {
  // C0 and C1 controls, DEL, zero-width and direction marks, line and paragraph separators.
  return String(text).replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g, " ");
}

/** Does this text hold a character clean() would take out? */
export const hasHiddenCharacters = (text: string): boolean => clean(text) !== text;

const show = (v: unknown): string => (typeof v === "number" ? String(v) : `"${String(v)}"`);
const list = (v: unknown): string => (Array.isArray(v) ? v.map(show).join(", ") : show(v));
const days = (n: unknown): string => `${String(n)} day${n === 1 ? "" : "s"}`;
/** left.stage reads better as "stage in the left file". */
const col = (f: unknown): string => {
  const m = String(f).match(/^(left|right)\.(.+)$/);
  return m ? `${m[2]} (${m[1]} file)` : String(f);
};

/** One condition as a sentence fragment, e.g. `stage is "Won" and value is more than 0`. */
export function describeCondition(c: unknown, nested = false): string {
  return clean(conditionWords(c, nested));
}

function conditionWords(c: unknown, nested = false): string {
  if (!isObject(c)) return "(not a condition)";
  if ("definition" in c || "proposed" in c) {
    const name = String("definition" in c ? c.definition : c.proposed);
    const on = c.on === "left" || c.on === "right" ? ` in the ${c.on} file` : "";
    return `meets "${name}"${on}${"proposed" in c ? " (proposed)" : ""}`;
  }
  for (const [key, word] of [["all", "and"], ["any", "or"]] as const) {
    if (Array.isArray(c[key])) {
      const parts = (c[key] as unknown[]).map((x) => conditionWords(x, true));
      const joined = parts.join(` ${word} `);
      return nested && parts.length > 1 ? `(${joined})` : joined;
    }
  }
  if ("not" in c) return `not (${conditionWords(c.not)})`;
  if ("matched" in c) return c.matched ? "has a match in the other file" : "has no match in the other file";
  if ("days_between" in c && Array.isArray(c.days_between)) {
    const [from, to] = c.days_between;
    const n = days(c.value);
    const how = c.op === "eq" ? `exactly ${n}` : c.op === "gt" ? `more than ${n}` : c.op === "gte" ? `at least ${n}` : c.op === "lt" ? `fewer than ${n}` : `at most ${n}`;
    return `${col(to)} is ${how} after ${col(from)}`;
  }
  const f = col(c.field);
  switch (c.op) {
    case "eq": return `${f} is ${show(c.value)}`;
    case "neq": return `${f} is not ${show(c.value)}`;
    case "in": return `${f} is one of ${list(c.value)}`;
    case "not_in": return `${f} is none of ${list(c.value)}`;
    case "blank": return `${f} is blank`;
    case "not_blank": return `${f} is filled in`;
    case "gt": return `${f} is more than ${show(c.value)}`;
    case "gte": return `${f} is at least ${show(c.value)}`;
    case "lt": return `${f} is less than ${show(c.value)}`;
    case "lte": return `${f} is at most ${show(c.value)}`;
    case "within_days": return `${f} is in the last ${days(c.value)}`;
    case "older_than_days": return `${f} is more than ${days(c.value)} ago`;
    case "due_within_days": return `${f} is in the next ${days(c.value)}`;
    default: return `${f} ${String(c.op)} ${c.value === undefined ? "" : list(c.value)}`.trim();
  }
}

const SETTING_WORDS: Record<string, (v: unknown) => string> = {
  record_type: (v) => `These records are ${String(v)}.`,
  as_of: (v) => `"Today" for date checks is ${String(v)}.`,
  row_id_field: (v) => `Each row is identified by ${String(v)}.`,
  customer_id_field: (v) => `Each customer is identified by ${String(v)}.`,
  key_fields: (v) => `Must not be blank: ${Array.isArray(v) ? v.join(", ") : String(v)}.`,
  allowed_stages: (v) => `stage (or status) must be one of: ${Array.isArray(v) ? v.join(", ") : String(v)}.`,
  hands_off: (v) => `Sift must never edit: ${Array.isArray(v) ? v.join(", ") : String(v)}.`,
  keep_capitals: (v) => `Company names keep these in capitals: ${Array.isArray(v) ? v.join(", ") : String(v)}.`,
  date_order: (v) => `Dates like 03/04/2026 are read ${v === "month_first" ? "month first" : "day first"}.`,
  formats: (v) => `Standard forms: ${isObject(v) ? Object.entries(v).map(([k, x]) => `${k} as ${String(x)}`).join("; ") : String(v)}.`,
  duplicates: (v) => {
    const d = isObject(v) ? v : {};
    const on = Array.isArray(d.match_on) ? d.match_on.join(" + ") : "?";
    const how = Array.isArray(d.normalise) && d.normalise.length ? `, after ${d.normalise.join(" and ")}` : ", exactly";
    return `Two rows are duplicates when they share ${on}${how}.${also(d, ["match_on", "normalise"])}`;
  },
  guardrails: (v) => {
    const g = isObject(v) ? v : {};
    const parts: string[] = [];
    if (typeof g.never_delete_rows === "boolean") parts.push(g.never_delete_rows ? "A fix never deletes a row." : "A fix MAY delete rows.");
    if (typeof g.never_edit_hands_off_fields === "boolean") parts.push(g.never_edit_hands_off_fields ? "A fix never edits a hands-off field." : "A fix MAY edit hands-off fields.");
    if (typeof g.stop_if_share_of_rows_changed_over === "number") parts.push(`A fix stops if it would change more than ${pct(g.stop_if_share_of_rows_changed_over)} of rows.`);
    if (typeof g.report_only_on_first_run === "boolean") parts.push(g.report_only_on_first_run ? "The first run only reports." : "The first run may change the file.");
    const rest = also(g, ["never_delete_rows", "never_edit_hands_off_fields", "stop_if_share_of_rows_changed_over", "report_only_on_first_run"]);
    return (parts.join(" ") || "Guardrails for fixes: none set.") + rest;
  },
  limits: (v) => {
    const l = isObject(v) ? v : {};
    const parts: string[] = [];
    if (typeof l.duplicates === "number") parts.push(`duplicates at most ${pct(l.duplicates)}`);
    const groups = ["missing", "invalid", "not_standard", "row_rules"] as const;
    for (const group of groups) {
      if (!isObject(l[group])) continue;
      const word = group === "missing" ? "blank" : group === "invalid" ? "not allowed" : group === "not_standard" ? "not in standard form" : "breaking the rule";
      for (const [k, x] of Object.entries(l[group] as Raw)) parts.push(`${k} ${word} at most ${pct(Number(x))}`);
    }
    const said = ["duplicates", ...groups].filter((k) => k === "duplicates" ? typeof l.duplicates === "number" : isObject(l[k]));
    return `A check fails over these limits: ${parts.join("; ") || "none"}.${also(l, said)}`;
  },
};

/** Whatever a setting holds that the sentence above did not say, shown as
 * written. Nothing in a proposal is approved unseen. */
function also(o: Raw, said: string[]): string {
  const rest = Object.entries(o).filter(([k]) => !said.includes(k));
  return rest.length ? ` Also set: ${rest.map(([k, x]) => `${k} = ${JSON.stringify(x)}`).join("; ")}.` : "";
}

function pct(share: number): string {
  return `${Math.round(share * 1000) / 10}%`;
}

/** One top-level setting of a rules file as a sentence. */
export function describeSetting(key: string, value: unknown): string {
  const f = Object.hasOwn(SETTING_WORDS, key) ? SETTING_WORDS[key] : undefined;
  return clean(f ? f(value) : `${key}: ${JSON.stringify(value)}`);
}

/** The settings a proposals file may carry, besides definitions and row rules. */
export const SETTING_KEYS = Object.keys(SETTING_WORDS);
