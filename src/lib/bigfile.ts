// Large-file path, powered by DuckDB-WASM. A columnar SQL engine running fully
// in the browser, it profiles and cleans files far larger than the in-memory
// path can handle, without uploading anything. The wasm bundles are self-hosted
// (not from a CDN), so this stays inside the app's strict CSP.
//
// SQL-expressible clean: trim text, normalise placeholder blanks, title-case,
// normalise phone numbers, drop empty rows, and de-duplicate, with export.
// Dates, fuzzy value clustering and readiness are still in-memory-only.

import * as duckdb from "@duckdb/duckdb-wasm";
import { ACRONYMS, CASE_EXCEPTIONS } from "./normalize";
import mvpWasm from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import mvpWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";
import ehWasm from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

let dbPromise: Promise<duckdb.AsyncDuckDB> | null = null;

async function getDb(): Promise<duckdb.AsyncDuckDB> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const bundle = await duckdb.selectBundle({
        mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
        eh: { mainModule: ehWasm, mainWorker: ehWorker },
      });
      const worker = new Worker(bundle.mainWorker!);
      const db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
      return db;
    })();
  }
  return dbPromise;
}

export type BigColumn = {
  name: string;
  type: string;
  missingPct: number;
  distinct: number;
};

export type BigProfile = {
  rowCount: number;
  columns: BigColumn[];
  preview: { columns: string[]; rows: string[][] };
};

const cell = (v: unknown): string => (v == null ? "" : String(v));

async function ingest(db: duckdb.AsyncDuckDB, file: File) {
  const conn = await db.connect();
  await db.registerFileHandle("input.csv", file, duckdb.DuckDBDataProtocol.BROWSER_FILEREADER, true);
  await conn.query(`CREATE OR REPLACE TABLE t AS SELECT * FROM read_csv_auto('input.csv', header=true)`);
  return conn;
}

// Quote an identifier for SQL (double any embedded double-quotes).
function q(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export async function profileLargeCsv(file: File): Promise<BigProfile> {
  const db = await getDb();
  const conn = await ingest(db, file);
  try {
    const rowCount = Number((await conn.query(`SELECT count(*)::BIGINT AS n FROM t`)).toArray()[0].n);
    const desc = (await conn.query(`DESCRIBE t`)).toArray() as Array<{
      column_name: string;
      column_type: string;
    }>;

    // Profile every column in ONE pass. The old code ran a separate
    // count(DISTINCT col) full-table scan PER column, sequentially: O(columns)
    // scans, each an exact distinct-hash over every row, which made a large
    // file take minutes. Here a single query computes non-null counts and
    // approximate distincts (HyperLogLog) for all columns at once. Approximate
    // distinct is more than accurate enough for a profile stat and is
    // dramatically cheaper than exact.
    const columns: BigColumn[] = [];
    if (desc.length > 0) {
      const selects = desc
        .map((c, i) => `count(${q(c.column_name)}) AS n${i}, approx_count_distinct(${q(c.column_name)}) AS d${i}`)
        .join(", ");
      const stats = (await conn.query(`SELECT ${selects} FROM t`)).toArray()[0] as Record<string, unknown>;
      desc.forEach((c, i) => {
        const nonNull = Number(stats[`n${i}`]);
        // approx_count_distinct (HLL) can slightly overshoot on small columns,
        // even past the row count, which looks broken. Distinct can never exceed
        // the number of non-null values, so clamp to keep it plausible.
        const distinct = Math.min(Number(stats[`d${i}`]), nonNull);
        columns.push({
          name: c.column_name,
          type: c.column_type,
          missingPct: rowCount === 0 ? 0 : Math.round(((rowCount - nonNull) / rowCount) * 100),
          distinct,
        });
      });
    }

    const previewCols = desc.map((c) => c.column_name);
    const prev = (await conn.query(`SELECT * FROM t LIMIT 50`)).toArray();
    const rows = prev.map((r: Record<string, unknown>) => previewCols.map((c) => cell(r[c])));

    return { rowCount, columns, preview: { columns: previewCols, rows } };
  } finally {
    await conn.close();
  }
}

export type BigCleanOptions = {
  trim: boolean;
  blanks: boolean;
  casing: boolean;
  phones: boolean;
  dropEmpty: boolean;
  dedupe: boolean;
};

// Phone normalisation in SQL, mirroring the in-memory normalizePhone: pull off a
// trailing extension, strip formatting to digits, and prefix + when the number
// is clearly international or NANP. Leaves anything that isn't a plausible phone
// (7-15 digits) untouched, so it never corrupts a non-phone value.
function normalizePhoneSql(q: string): string {
  const ext = `regexp_extract(${q}, '(?i)(?:ext|extension|x)\\.?\\s*([0-9]{1,7})\\s*$', 1)`;
  const main = `regexp_replace(${q}, '(?i)(?:ext|extension|x)\\.?\\s*[0-9]{1,7}\\s*$', '')`;
  const digits = `regexp_replace(regexp_replace(${main}, '[^0-9]', '', 'g'), '^00', '')`;
  const intl = `regexp_matches(trim(${main}), '^(\\+|00)')`;
  const e164 = `CASE WHEN ${intl} THEN '+' || ${digits} WHEN length(${digits}) = 11 AND left(${digits}, 1) = '1' THEN '+' || ${digits} ELSE ${digits} END`;
  const extPart = `CASE WHEN ${ext} <> '' THEN ' ext. ' || ${ext} ELSE '' END`;
  return `CASE WHEN length(${digits}) BETWEEN 7 AND 15 THEN (${e164}) || (${extPart}) ELSE ${q} END`;
}

// Blank-like placeholders, normalised to empty (mirrors the in-memory engine).
const BLANK_TOKENS = "'n/a','na','null','nil','none','-','--','?','#n/a','(blank)','undefined'";

// Casing vocab comes from the SAME lists the in-memory engine uses
// (normalize.ts), so the two engines can never disagree on what an acronym is.
const sqlList = (xs: Iterable<string>) => [...xs].map((x) => `'${x}'`).join(",");
const ACRONYMS_SQL = sqlList(ACRONYMS);
const SMALL_WORDS_SQL = sqlList(CASE_EXCEPTIONS);

// Capitalise the first letter of each hyphen- and apostrophe-separated segment
// of an already-lowercased word, so o'brien -> O'Brien and sexton-owens ->
// Sexton-Owens (mirrors capWord in normalize.ts).
function capSegmentsSql(lw: string): string {
  return `array_to_string(list_transform(string_split(${lw}, '-'), h -> array_to_string(list_transform(string_split(h, ''''), p -> upper(left(p, 1)) || substr(p, 2)), '''')), '-')`;
}

// Smart title-case in SQL, mirroring toTitleCase in normalize.ts: deliberate
// mixed-case words (RevOps, McDonald, iPhone) survive untouched, known acronyms
// go upper (cto -> CTO), small words stay lower (of, and), everything else gets
// per-segment capitalisation. A value STARTING with a small word still gets its
// first letter capped, like the in-memory engine.
function titleCaseSql(e: string): string {
  const word = `CASE
    WHEN w = '' THEN w
    WHEN regexp_matches(w, '^[A-Z].*[A-Z]') AND regexp_matches(w, '[a-z]') THEN w
    WHEN regexp_matches(w, '^[a-z][A-Z].*[a-z]') THEN w
    WHEN lower(w) IN (${ACRONYMS_SQL}) THEN upper(w)
    WHEN lower(w) IN (${SMALL_WORDS_SQL}) THEN lower(w)
    ELSE ${capSegmentsSql("lower(w)")}
  END`;
  const r = `array_to_string(list_transform(string_split(${e}, ' '), w -> ${word}), ' ')`;
  // First word: small-word lowering must not apply at position 0.
  return `CASE WHEN lower(list_extract(string_split(${e}, ' '), 1)) IN (${SMALL_WORDS_SQL}) THEN upper(left(${r}, 1)) || substr(${r}, 2) ELSE ${r} END`;
}

type DescRow = { column_name: string; column_type: string };

// The per-column cleaning plan: the SQL expression to apply and a human label
// for which transforms it represents. Shared by the real clean and the preview,
// so what you preview is EXACTLY what the export does.
type ColPlan = { name: string; q: string; expr: string; op: string };

function planColumns(desc: DescRow[], opts: BigCleanOptions, emailish: Set<string>): ColPlan[] {
  const isText = (t: string) => /VARCHAR|CHAR|TEXT|STRING/i.test(t);
  // Email columns are detected by CONTENT (mostly @-values) as well as by name:
  // a column named "contact_address" full of emails must never be title-cased.
  const looksEmail = (n: string) => /\b(email|e-?mail)\b/i.test(n) || emailish.has(n);
  const looksUrl = (n: string) => /\b(url|web|website|domain)\b/i.test(n);
  const looksPhone = (n: string) => /phone|mobile|\btel\b|telephone|\bfax\b|\bcell\b/i.test(n);
  return desc.map((c) => {
    const q = `"${c.column_name}"`;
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

// Which text columns are mostly @-values (same >=50% rule as isEmailish in
// normalize.ts), computed in one pass over the whole file.
async function emailishColumns(
  conn: duckdb.AsyncDuckDBConnection,
  desc: DescRow[],
): Promise<Set<string>> {
  const isText = (t: string) => /VARCHAR|CHAR|TEXT|STRING/i.test(t);
  const textCols = desc.filter((c) => isText(c.column_type));
  if (textCols.length === 0) return new Set();
  const parts = textCols
    .map(
      (c, i) =>
        `count(*) FILTER (WHERE contains(CAST("${c.column_name}" AS VARCHAR), '@')) AS e${i}, ` +
        `count(*) FILTER (WHERE coalesce(trim(CAST("${c.column_name}" AS VARCHAR)), '') <> '') AS n${i}`,
    )
    .join(", ");
  const row = (await conn.query(`SELECT ${parts} FROM t`)).toArray()[0] as Record<string, unknown>;
  const out = new Set<string>();
  textCols.forEach((c, i) => {
    const n = Number(row[`n${i}`]);
    if (n > 0 && Number(row[`e${i}`]) / n >= 0.5) out.add(c.column_name);
  });
  return out;
}

function buildCleanSql(
  desc: DescRow[],
  opts: BigCleanOptions,
  emailish: Set<string>,
): { sql: string; plan: ColPlan[] } {
  const plan = planColumns(desc, opts, emailish);
  const cols = plan.map((p) => (p.expr === p.q ? p.q : `${p.expr} AS ${p.q}`)).join(", ");
  let sql = `SELECT ${opts.dedupe ? "DISTINCT " : ""}${cols} FROM t`;
  if (opts.dropEmpty) {
    const cond = desc.map((c) => `coalesce(trim(CAST("${c.column_name}" AS VARCHAR)), '') <> ''`).join(" OR ");
    sql += ` WHERE ${cond}`;
  }
  return { sql, plan };
}

export type BigPreview = {
  total: number;
  rowsRemoved: number;
  groups: { column: string; op: string; changed: number; examples: { before: string; after: string }[] }[];
};

// Sampled before/after preview, so a giant file gets the same human-in-the-loop
// review as the in-memory path: exact per-column change counts over the whole
// file, plus a few real examples, before you commit to cleaning the lot.
export async function previewLargeClean(file: File, opts: BigCleanOptions): Promise<BigPreview> {
  const db = await getDb();
  const conn = await ingest(db, file);
  try {
    const desc = (await conn.query(`DESCRIBE t`)).toArray() as DescRow[];
    const total = Number((await conn.query(`SELECT count(*)::BIGINT AS n FROM t`)).toArray()[0].n);
    const emailish = await emailishColumns(conn, desc);
    const plan = planColumns(desc, opts, emailish).filter((p) => p.expr !== p.q);

    const groups: BigPreview["groups"] = [];
    if (plan.length > 0) {
      const countSql = plan
        .map((p, i) => `count(*) FILTER (WHERE ${p.expr} IS DISTINCT FROM ${p.q}) AS c${i}`)
        .join(", ");
      const counts = (await conn.query(`SELECT ${countSql} FROM t`)).toArray()[0] as Record<string, unknown>;
      for (let i = 0; i < plan.length; i++) {
        const changed = Number(counts[`c${i}`]);
        if (changed === 0) continue;
        const ex = (
          await conn.query(
            `SELECT ${plan[i].q} AS b, ${plan[i].expr} AS a FROM t WHERE ${plan[i].expr} IS DISTINCT FROM ${plan[i].q} LIMIT 4`,
          )
        ).toArray() as Array<{ b: unknown; a: unknown }>;
        groups.push({
          column: plan[i].name,
          op: plan[i].op,
          changed,
          examples: ex.map((r) => ({ before: cell(r.b), after: cell(r.a) })),
        });
      }
    }

    // Exact rows removed = total minus the final cleaned row count.
    const { sql } = buildCleanSql(desc, opts, emailish);
    const finalRows = Number((await conn.query(`SELECT count(*)::BIGINT AS n FROM (${sql})`)).toArray()[0].n);

    return { total, rowsRemoved: Math.max(0, total - finalRows), groups };
  } finally {
    await conn.close();
  }
}

export async function cleanExportLargeCsv(file: File, opts: BigCleanOptions): Promise<Blob> {
  const db = await getDb();
  const conn = await ingest(db, file);
  try {
    const desc = (await conn.query(`DESCRIBE t`)).toArray() as DescRow[];
    const emailish = await emailishColumns(conn, desc);
    const { sql } = buildCleanSql(desc, opts, emailish);
    await conn.query(`CREATE OR REPLACE TABLE cleaned AS ${sql}`);
    await conn.query(`COPY cleaned TO 'out.csv' (HEADER, DELIMITER ',')`);
    const buf = await db.copyFileToBuffer("out.csv");
    return new Blob([buf as unknown as BlobPart], { type: "text/csv;charset=utf-8" });
  } finally {
    await conn.close();
  }
}
