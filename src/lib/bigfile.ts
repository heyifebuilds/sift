// Large-file path, powered by DuckDB-WASM. A columnar SQL engine running fully
// in the browser, it profiles and cleans files far larger than the in-memory
// path can handle, without uploading anything. The wasm bundles are self-hosted
// (not from a CDN), so this stays inside the app's strict CSP.
//
// SQL-expressible clean: trim text, normalise placeholder blanks, title-case,
// normalise phone numbers, drop empty rows, and de-duplicate, with export.
// Dates, fuzzy value clustering and readiness are still in-memory-only.

import * as duckdb from "@duckdb/duckdb-wasm";
import { buildCleanSql, planColumns, quoteId, type BigCleanOptions, type DescRow } from "./bigfileSql";
import mvpWasm from "@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url";
import mvpWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url";
import ehWasm from "@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url";
import ehWorker from "@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url";

export type { BigCleanOptions } from "./bigfileSql";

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
        .map((c, i) => `count(${quoteId(c.column_name)}) AS n${i}, approx_count_distinct(${quoteId(c.column_name)}) AS d${i}`)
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
        `count(*) FILTER (WHERE contains(CAST(${quoteId(c.column_name)} AS VARCHAR), '@')) AS e${i}, ` +
        `count(*) FILTER (WHERE coalesce(trim(CAST(${quoteId(c.column_name)} AS VARCHAR)), '') <> '') AS n${i}`,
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
