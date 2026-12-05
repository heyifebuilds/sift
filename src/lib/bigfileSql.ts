// The SQL behind Large File Mode, kept apart from the DuckDB-WASM loader so
// it can be tested in Node with the same engine (DuckDB) the agent uses.
// bigfile.ts runs it in the browser; bigfileSql.test.ts checks it agrees with
// the in-memory cleaner.

import { ACRONYMS, CASE_EXCEPTIONS } from "./normalize";

// Quote an identifier for SQL (double any embedded double-quotes).
export function quoteId(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export type BigCleanOptions = {
  trim: boolean;
  blanks: boolean;
  casing: boolean;
  phones: boolean;
  dropEmpty: boolean;
  dedupe: boolean;
};

// Phone normalisation in SQL, the same rules as parsePhone/normalizePhone in
// normalize.ts: pull off a trailing extension; only digits, spaces, + ( ) . and
// dashes may remain (anything else is not a phone and is left alone); 7 to 15
// digits; + when written international (+ or 00) or written like a US/Canada
// number (1-555-..., 1 (555) ...); a bare 11-digit number starting with 1 stays
// digits, as it may be a Chinese mobile. One difference, on the safe side:
// anything shaped like a date (2024-01-15) is left alone, where the in-memory
// engine leaves it alone only if it is a real date.
export function normalizePhoneSql(q: string): string {
  const raw = `trim(${q})`;
  const EXT = `(?i)\\s*(?:ext|extension|x)\\.?\\s*([0-9]{1,7})\\s*$`;
  const ext = `regexp_extract(${raw}, '${EXT}', 1)`;
  const main = `trim(regexp_replace(${raw}, '${EXT}', ''))`;
  const digits = `regexp_replace(regexp_replace(${main}, '[^0-9]', '', 'g'), '^00', '')`;
  const intl = `regexp_matches(${main}, '^(\\+|00)')`;
  const nanp = `regexp_matches(${main}, '^1[\\s.-]+\\(?[2-9][0-9]{2}\\)?[\\s.-]*[2-9][0-9]{2}[\\s.-]*[0-9]{4}$|^1\\s*\\([2-9][0-9]{2}\\)\\s*[2-9][0-9]{2}[\\s.-]*[0-9]{4}$')`;
  const e164 = `CASE WHEN ${intl} THEN '+' || ${digits} WHEN length(${digits}) = 11 AND left(${digits}, 1) = '1' AND ${nanp} THEN '+' || ${digits} ELSE ${digits} END`;
  const extPart = `CASE WHEN ${ext} <> '' THEN ' ext. ' || ${ext} ELSE '' END`;
  const isPhone = `${main} <> '' AND regexp_full_match(${main}, '[+()0-9\\s.\\-–]+') AND NOT regexp_full_match(${raw}, '[0-9]{1,4}[-/.][0-9]{1,2}[-/.][0-9]{1,4}') AND length(${digits}) BETWEEN 7 AND 15`;
  return `CASE WHEN ${q} IS NOT NULL AND ${isPhone} THEN (${e164}) || (${extPart}) ELSE ${q} END`;
}

// Blank-like placeholders, normalised to empty (mirrors the in-memory engine).
export const BLANK_TOKENS = "'n/a','na','null','nil','none','-','--','?','#n/a','(blank)','undefined'";

// Casing vocab comes from the SAME lists the in-memory engine uses
// (normalize.ts), so the two engines can never disagree on what an acronym is.
const sqlList = (xs: Iterable<string>) => [...xs].map((x) => `'${x}'`).join(",");
const ACRONYMS_SQL = sqlList(ACRONYMS);
const SMALL_WORDS_SQL = sqlList(CASE_EXCEPTIONS);

// Capitalise the first letter of each hyphen- and apostrophe-separated segment
// of an already-lowercased word, so o'brien -> O'Brien and sexton-owens ->
// Sexton-Owens (mirrors capWord in normalize.ts).
function capSegmentsSql(lw: string): string {
  return `array_to_string(list_transform(string_split(${lw}, '-'), lambda h: array_to_string(list_transform(string_split(h, ''''), lambda p: upper(left(p, 1)) || substr(p, 2)), '''')), '-')`;
}

// Smart title-case in SQL, mirroring toTitleCase in normalize.ts: deliberate
// mixed-case words (RevOps, McDonald, iPhone) survive untouched, known acronyms
// go upper (cto -> CTO), small words stay lower (of, and), everything else gets
// per-segment capitalisation. A value STARTING with a small word still gets its
// first letter capped, like the in-memory engine.
export function titleCaseSql(e: string): string {
  const word = `CASE
    WHEN w = '' THEN w
    WHEN regexp_matches(w, '^[A-Z].*[A-Z]') AND regexp_matches(w, '[a-z]') THEN w
    WHEN regexp_matches(w, '^[a-z][A-Z].*[a-z]') THEN w
    WHEN lower(w) IN (${ACRONYMS_SQL}) THEN upper(w)
    WHEN lower(w) IN (${SMALL_WORDS_SQL}) THEN lower(w)
    ELSE ${capSegmentsSql("lower(w)")}
  END`;
  const r = `array_to_string(list_transform(string_split(${e}, ' '), lambda w: ${word}), ' ')`;
  // First word: small-word lowering must not apply at position 0.
  return `CASE WHEN lower(list_extract(string_split(${e}, ' '), 1)) IN (${SMALL_WORDS_SQL}) THEN upper(left(${r}, 1)) || substr(${r}, 2) ELSE ${r} END`;
}

export type DescRow = { column_name: string; column_type: string };

// The per-column cleaning plan: the SQL expression to apply and a human label
// for which transforms it represents. Shared by the real clean and the preview,
// so what you preview is EXACTLY what the export does.
export type ColPlan = { name: string; q: string; expr: string; op: string };

export function planColumns(desc: DescRow[], opts: BigCleanOptions, emailish: Set<string>): ColPlan[] {
  const isText = (t: string) => /VARCHAR|CHAR|TEXT|STRING/i.test(t);
  // Email columns are detected by CONTENT (mostly @-values) as well as by name:
  // a column named "contact_address" full of emails must never be title-cased.
  const looksEmail = (n: string) => /\b(email|e-?mail)\b/i.test(n) || emailish.has(n);
  const looksUrl = (n: string) => /\b(url|web|website|domain)\b/i.test(n);
  const looksPhone = (n: string) => /phone|mobile|\btel\b|telephone|\bfax\b|\bcell\b/i.test(n);
  return desc.map((c) => {
    const q = quoteId(c.column_name);
    if (opts.phones && looksPhone(c.column_name)) {
      // Trim and blank placeholders BEFORE the phone normalise, so "N/A" in a
      // phone column becomes empty instead of surviving to the export.
      let pre = `CAST(${q} AS VARCHAR)`;
      if (opts.trim) pre = `trim(${pre})`;
      if (opts.blanks) pre = `CASE WHEN lower(trim(${pre})) IN (${BLANK_TOKENS}) THEN '' ELSE ${pre} END`;
      return { name: c.column_name, q, expr: normalizePhoneSql(pre), op: "Normalise phones" };
    }
    if (!isText(c.column_type)) return { name: c.column_name, q, expr: q, op: "" };
    let e = q;
    const ops: string[] = [];
    if (opts.trim) {
      e = `trim(${e})`;
      ops.push("Trim");
    }
    if (opts.blanks) {
      e = `CASE WHEN lower(trim(${e})) IN (${BLANK_TOKENS}) THEN '' ELSE ${e} END`;
      ops.push("Blanks");
    }
    if (opts.casing && looksEmail(c.column_name)) {
      // Emails are case-insensitive and CRMs store them lowercase; title-casing
      // one is always wrong. Same rule as the in-memory engine.
      e = `lower(${e})`;
      ops.push("Lowercase emails");
    } else if (opts.casing && !looksUrl(c.column_name)) {
      e = titleCaseSql(e);
      ops.push("Title-case");
    }
    return { name: c.column_name, q, expr: e, op: ops.join(" + ") };
  });
}

export function buildCleanSql(
  desc: DescRow[],
  opts: BigCleanOptions,
  emailish: Set<string>,
): { sql: string; plan: ColPlan[] } {
  const plan = planColumns(desc, opts, emailish);
  const cols = plan.map((p) => (p.expr === p.q ? p.q : `${p.expr} AS ${p.q}`)).join(", ");
  let sql = `SELECT ${opts.dedupe ? "DISTINCT " : ""}${cols} FROM t`;
  if (opts.dropEmpty) {
    const cond = desc.map((c) => `coalesce(trim(CAST(${quoteId(c.column_name)} AS VARCHAR)), '') <> ''`).join(" OR ");
    sql += ` WHERE ${cond}`;
  }
  return { sql, plan };
}
