import { existsSync, statSync } from "node:fs";
import { isBlank, isBlankToken, needsTrim } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { cellToDay, DATE_OPS, numEq, dateFields as conditionDates, dateOrderOf, dateWarnings, numberFields, numberWarnings, testsBlank, textTargets, isoToDay, type Condition, type GapOp, type Op, type Side } from "./conditions";
import {
  applyNormalise, listKeyField, shownInvalid, validateWhere, whereKeys, whereResult,
  type CountRequest, type CountResult, type DuplicateCount, type InvalidCount, type Normalise,
} from "./count";
import { checkerFor } from "./formats";
import {
  checkWarnings, currencyOf, decimalsOf, listedKeys, matchNotes, mixedCurrencyWarning, normaliseKey, pct, roundHalfUp, sidesRead, sumFigures, sumWarnings, toUnits, validateChecks,
  type MatchCheck, type MatchCheckResult, type MatchResult,
} from "./match";
import { checkHeader, csvBytesKind, readTableSync, tableKind } from "./read";
import { EMPTY_FILE, duplicateHeaderNote, TOTAL_LABEL_SQL, totalsNote } from "../lib/parse";
import { cellNumber } from "../lib/numbers";
import { looksPersonal, PERSONAL, planValues, showValue, WITHHELD } from "./profile";
import { isShownFormOf } from "./shown";
import type { ColumnValues, FormatCount, ProfileResult, Rules, ValuesRequest } from "./types";
import { checkListKeys } from "./keys";

// The DuckDB engine. The same checks as the in-memory engine, run as SQL, so
// they work on files too big to hold in memory and on databases.
//
// DuckDB does the reading, joining and adding up. Every judgement about a
// single value (is it blank, is it a date and which day, is it a number, is a
// phone in standard form) calls Sift's own JavaScript, registered inside
// DuckDB as a function. So both engines decide each value with the same code,
// and give the same numbers.
//
// Read-only. Databases are attached READ_ONLY, queries must be one SELECT, and
// nothing here writes to a source. A database connection is the one thing that
// leaves the machine, so it is opt-in: it needs a connection string held in an
// environment variable, never typed into chat.

type Duck = typeof import("@duckdb/node-api");
type Conn = Awaited<ReturnType<Awaited<ReturnType<Duck["DuckDBInstance"]["create"]>>["connect"]>>;

const NO_DUCK =
  'The DuckDB engine needs the @duckdb/node-api package, which is not installed here. Run npm install in the Sift folder, or use engine "memory".';

let duckModule: Promise<Duck> | null = null;
function loadDuck(): Promise<Duck> {
  duckModule ??= import("@duckdb/node-api").catch(() => {
    duckModule = null;
    throw new Error(NO_DUCK);
  });
  return duckModule;
}

/** True when the DuckDB package loads on this machine. */
export async function duckAvailable(): Promise<boolean> {
  try {
    await loadDuck();
    return true;
  } catch {
    return false;
  }
}

export type Run = (sql: string) => Promise<unknown[][]>;

/** Open a private in-memory DuckDB with Sift's checks registered, run fn,
 * then close it. Nothing persists between calls. */
export async function withDuck<T>(fn: (run: Run, conn: Conn) => Promise<T>): Promise<T> {
  const duck = await loadDuck();
  const instance = await duck.DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  try {
    registerChecks(duck, conn);
    const run: Run = async (sql) => {
      try {
        return (await conn.runAndReadAll(sql)).getRows() as unknown[][];
      } catch (e) {
        throw new Error(withoutCells(e instanceof Error ? e.message : String(e)));
      }
    };
    // No surprise downloads: an extension is only installed when a database
    // source asks for one by name.
    await run("SET autoinstall_known_extensions = false");
    await run("SET autoload_known_extensions = false");
    return await fn(run, conn);
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

/** A DuckDB error with the data taken out: it can quote the cell it choked
 * on ("Could not convert string 'jane@x.example' to INT32"), and an error
 * goes straight to the agent. */
export function withoutCells(message: string): string {
  let m = message;
  if (/conver|invalid input|cast|out of range/i.test(m)) m = m.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "'[value withheld]'");
  return m
    .replace(/[^\s@'"<>(),;:]+@[^\s@'"<>(),;:]+\.[^\s@'"<>(),;:]+/g, "[email withheld]")
    .replace(/(?:\+|\b0)\d[\d\s().-]{7,}\d/g, (x) => (x.replace(/\D/g, "").length >= 9 ? "[number withheld]" : x));
}

function registerChecks(duck: Duck, conn: Conn): void {
  const { VARCHAR, BOOLEAN, INTEGER, DOUBLE, DuckDBScalarFunction } = duck;
  type T = Parameters<typeof DuckDBScalarFunction.create>[0]["returnType"];
  const fn = (name: string, params: T[], returnType: T, f: (...a: any[]) => unknown) =>
    conn.registerScalarFunction(DuckDBScalarFunction.create({
      name,
      returnType,
      parameterTypes: params,
      mainFunction: (_info, input, out) => {
        const cols = params.map((_, k) => input.getColumnVector(k));
        for (let r = 0; r < input.rowCount; r++) out.setItem(r, f(...cols.map((c) => c.getItem(r))) as never);
        out.flush();
      },
    }));
  const steps = (s: string) => (s ? s.split(",") : []) as Normalise[];
  fn("sift_blank", [VARCHAR], BOOLEAN, (v: string) => isBlank(v));
  fn("sift_blank_token", [VARCHAR], BOOLEAN, (v: string) => !isBlank(v) && isBlankToken(v));
  fn("sift_untrimmed", [VARCHAR], BOOLEAN, (v: string) => needsTrim(v));
  fn("sift_format", [VARCHAR, VARCHAR, VARCHAR], VARCHAR, (column: string, v: string, keep: string) => {
    if (isBlank(v)) return "blank";
    const checker = checkerFor(column, JSON.parse(keep) as string[]);
    return checker ? checker.check(v).status : null;
  });
  fn("sift_day", [VARCHAR], INTEGER, (v: string) => cellToDay(v) ?? null);
  fn("sift_date_order", [VARCHAR], VARCHAR, (v: string) => dateOrderOf(v));
  fn("sift_bad_date", [VARCHAR], BOOLEAN, (v: string) => cellToDay(v) === undefined);
  // Exact sums: each value as whole units of 10^-18, as text, cast to HUGEINT
  // and added in DuckDB, so the sum is exact and the same as the in-memory one.
  // Each value split into whole units and the 18-decimal fraction, added as
  // two HUGEINT sums and joined exactly in JS: one HUGEINT can't hold 1e21 at
  // 18 decimals (1e39), but its whole part and its fraction each fit.
  fn("sift_units_hi", [VARCHAR], VARCHAR, (v: string) => {
    const u = toUnits(v);
    return u === null ? null : (u / UNIT18).toString();
  });
  fn("sift_units_lo", [VARCHAR], VARCHAR, (v: string) => {
    const u = toUnits(v);
    return u === null ? null : (u % UNIT18).toString();
  });
  fn("sift_currency", [VARCHAR], VARCHAR, (v: string) => (toUnits(v) === null ? null : currencyOf(v)));
  fn("sift_decimals", [VARCHAR], INTEGER, (v: string) => (toUnits(v) === null ? null : decimalsOf(v)));
  fn("sift_num", [VARCHAR], DOUBLE, (v: string) => cellNumber(v));
  fn("sift_bad_num", [VARCHAR], BOOLEAN, (v: string) => !isBlank(v) && cellNumber(v) === null);
  fn("sift_num_eq", [VARCHAR, DOUBLE], BOOLEAN, (v: string, x: number) => numEq(v, x));
  fn("sift_norm", [VARCHAR, VARCHAR], VARCHAR, (v: string, s: string) => applyNormalise(v, steps(s)));
  fn("sift_key", [VARCHAR, VARCHAR], VARCHAR, (v: string, s: string) =>
    isBlank(v) ? null : normaliseKey(v, steps(s) as Array<"trim" | "lowercase">));
}

const UNIT18 = 10n ** 18n;

// --- Sources ----------------------------------------------------------------

/** Where the rows come from. A file (CSV, Parquet, Excel, JSON), a DuckDB
 * database file, or a live Postgres or MySQL database. Database sources name a
 * table or give one SELECT query. */
export type Source =
  | { type: "file"; path: string }
  | { type: "duckdb"; path: string; table?: string; query?: string }
  | { type: "postgres" | "mysql"; connection: string; table?: string; query?: string };

type Table = {
  /** The working copy inside DuckDB, columns c0, c1, ... plus __rid. */
  name: string;
  /** Column names as Sift shows them, by position. */
  columns: string[];
  label: string;
  rows: number;
  /** How the file was read, when it matters (other sheets, encoding). */
  notes?: string[];
};

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const num = (x: number) => `CAST(${lit(String(x))} AS DOUBLE)`;
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

/** A label for results: the file path, or where in the database. */
export function sourceLabel(src: Source): string {
  if (src.type === "file") return src.path;
  const where = src.type === "duckdb" ? src.path : src.connection;
  return `${src.type}:${where}${src.table ? `#${src.table}` : " (query)"}`;
}

/** Scalar functions that reach outside the database. */
const BLOCKED_FUNCTION = /^(getenv|current_setting|read_\w+|glob|\w+_scan|load_extension|sniff_csv|parquet_\w+|query|query_table)$/i;

/** Is a quoted string used as a table, as in FROM 'file.csv' or FROM t, 'x'?
 * Takes the query with every literal already blanked to ''. */
function literalInFrom(code: string): boolean {
  code = code.replace(/\s+/g, " ");
  for (let i = code.indexOf("''"); i !== -1; i = code.indexOf("''", i + 2)) {
    const before = code.slice(0, i).toLowerCase();
    const from = Math.max(before.lastIndexOf(" from "), before.lastIndexOf("\nfrom "), before.lastIndexOf(" join "), before.startsWith("from ") ? 0 : -1);
    if (from === -1) continue;
    const tail = before.slice(from);
    if (/\b(select|where|on|using|group|having|order|limit|qualify|window|values)\b/.test(tail.slice(5))) continue;
    return true;
  }
  return false;
}

function checkQuery(query: string): string {
  const q = query.trim().replace(/;\s*$/, "");
  if (q.includes(";")) {
    throw new Error("A query must be one SELECT statement, with no other statement after it. Sift only reads.");
  }
  if (!/^(select|with|from)\b/i.test(q)) {
    throw new Error("A query must be one SELECT statement (WITH ... SELECT is fine). Sift only reads, so anything else is refused.");
  }
  // A query reads the database it names and nothing else. DuckDB can also
  // read any file or URL from inside a SELECT (read_text('/etc/hosts'),
  // FROM 'file.csv') or an environment variable (getenv), which would get
  // round a person's rule that keeps the agent out of a folder.
  const code = q.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
  const reach = /\b(read_\w+|\w+_scan|glob|sniff_csv|parquet_\w+|iceberg_\w+|delta_\w+|query|query_table|postgres_query|mysql_query|\w+_execute|getenv|load_extension|copy|attach|install|load|pragma)\s*\(/i.exec(code)
    ?? (literalInFrom(code) ? [""] : null);
  if (reach) {
    throw new Error("A query may only read tables in the database it names. File, URL and environment readers (read_text, read_csv, glob, getenv, FROM 'path' and the like) are refused. Nothing was read.");
  }
  return q;
}

function connectionString(connection: string): { value: string; name: string } {
  // A live database is the one thing Sift reaches over the network, so it is
  // off until the person turns it on for Sift itself. This comes first, so
  // that with it off nothing is said about which environment variables exist.
  if (process.env.SIFT_ALLOW_DATABASES !== "1") {
    throw new Error("Live database connections are off. To turn them on, set SIFT_ALLOW_DATABASES=1 in the env of Sift's entry in your MCP config. Sift only reads.");
  }
  const m = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(connection ?? "");
  if (!m) {
    throw new Error('connection must be "env:NAME": the name of an environment variable that holds the connection string. That way a password never passes through chat.');
  }
  const value = process.env[m[1]];
  if (!value) {
    throw new Error(`The environment variable ${m[1]} is not set. Put the database connection string in it before starting Sift.`);
  }
  return { value, name: m[1] };
}

/**
 * Sift hides personal fields by their name, so a query must not give a
 * personal field another name: SELECT email AS stage would show emails as
 * stage values. Refused: such an alias, a column list that renames a table or
 * CTE, a star with RENAME or REPLACE, and a UNION that puts a personal field
 * under another field's name. A count of a personal field is a number, so it
 * may take any name.
 */
function checkRenames(statements: unknown): void {
  const refuse = (what: string) => {
    throw new Error(`This query gives a personal field another name (${what}). Sift hides personal fields by name, so keep the field's own name, or one that says what it holds, such as contact_email. Nothing was read.`);
  };
  type Node = Record<string, unknown>;
  const isNode = (x: unknown): x is Node => !!x && typeof x === "object" && !Array.isArray(x);
  const refName = (o: Node) => String((o.column_names as unknown[] | undefined)?.at(-1) ?? "");
  const hasPersonalRef = (x: unknown): boolean => {
    if (Array.isArray(x)) return x.some(hasPersonalRef);
    if (!isNode(x)) return false;
    if (x.class === "FUNCTION" && /^(count|count_star|approx_count_distinct)$/i.test(String(x.function_name))) return false;
    if (x.class === "COLUMN_REF" && PERSONAL.test(refName(x))) return true;
    return Object.values(x).some(hasPersonalRef);
  };
  const outName = (e: Node) => (typeof e.alias === "string" && e.alias !== "" ? e.alias : e.class === "COLUMN_REF" ? refName(e) : "");
  const selects = (node: Node): Node[] =>
    node.type === "SET_OPERATION_NODE" ? (node.children as Node[] ?? []).flatMap(selects) : [node];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!isNode(x)) return;
    if (Array.isArray(x.column_name_alias) && x.column_name_alias.length > 0) refuse("a column list on a table");
    if (Array.isArray(x.aliases) && x.aliases.length > 0 && x.query_node !== undefined) refuse("a column list on a CTE");
    for (const key of ["rename_list", "replace_list"]) {
      const v = x[key];
      if ((Array.isArray(v) && v.length > 0) || (isNode(v) && Object.keys(v).length > 0 && JSON.stringify(v) !== '{"map":[]}')) refuse("a star with RENAME or REPLACE");
    }
    if (typeof x.class === "string" && typeof x.alias === "string" && x.alias !== "" && !PERSONAL.test(x.alias) && hasPersonalRef(x)) {
      refuse(`AS ${x.alias}`);
    }
    if (x.type === "SET_OPERATION_NODE") {
      const parts = selects(x).map((n) => (n.select_list as Node[] | undefined) ?? []);
      const stars = parts.filter((l) => l.some((e) => e.class === "STAR")).length;
      if (stars > 0 && stars < parts.length) refuse("a UNION of * with named fields");
      if (stars === 0) {
        const names = parts[0].map(outName);
        for (const list of parts.slice(1)) {
          list.forEach((e, i) => {
            if ((hasPersonalRef(e) || PERSONAL.test(outName(e))) && !PERSONAL.test(names[i] ?? "")) refuse(`a UNION that puts ${outName(e) || "it"} under ${names[i] || "another field"}`);
          });
        }
      }
    }
    Object.values(x).forEach(walk);
  };
  walk(statements);
}

/** CSV files over this size are read by DuckDB's own reader; smaller ones by
 * the in-memory engine's reader. The same line as the "auto" engine choice. */
let nativeCsvOver = 100 * 1024 * 1024;
/** For tests of DuckDB's own reader on small files. Returns the old size. */
export function readCsvNativelyOver(bytes: number): number {
  const old = nativeCsvOver;
  nativeCsvOver = bytes;
  return old;
}

class Session {
  private count = 0;
  private attached = new Map<string, string>();
  constructor(readonly run: Run, private conn: Conn) {}

  next(prefix: string): string {
    this.count += 1;
    return `${prefix}${this.count}`;
  }

  private async attach(key: string, sql: (alias: string) => string, onError: (e: Error) => Error): Promise<string> {
    const known = this.attached.get(key);
    if (known) return known;
    const alias = this.next("src");
    try {
      await this.run(sql(alias));
    } catch (e) {
      throw onError(e instanceof Error ? e : new Error(String(e)));
    }
    this.attached.set(key, alias);
    return alias;
  }

  async load(src: Source): Promise<Table> {
    const label = sourceLabel(src);
    if (!src || typeof src !== "object" || !("type" in src)) throw new Error("A source needs a type: file, duckdb, postgres or mysql.");
    if (src.type === "file") {
      if (!existsSync(src.path)) throw new Error(`Could not read the file at ${src.path}.`);
      const kind = tableKind(src.path);
      if (kind === "parquet") return this.materialise(`SELECT * FROM read_parquet(${lit(src.path)})`, label, true);
      if (kind === "csv") {
        const bytes = csvBytesKind(src.path);
        if (bytes === "empty") throw new Error(`${src.path}: ${EMPTY_FILE}`);
        // DuckDB reads CSV as UTF-8. A Windows-1252 file is read the way the
        // in-memory engine reads it, so accents come through, not as \uFFFD.
        if (bytes === "other") return this.fromDataset(readTableSync(src.path), label);
        // A file the in-memory engine can hold is read by that engine's own
        // reader, so blank lines, ragged rows, quoted newlines and odd headers
        // come out the same on both. Only a file too big for that goes to
        // DuckDB's reader.
        if (statSync(src.path).size <= nativeCsvOver) return this.fromDataset(readTableSync(src.path), label);
        return this.materialise(
          `SELECT * FROM read_csv(${lit(src.path)}, header = true, all_varchar = true, null_padding = true, strict_mode = false, skip = 0)`,
          label, true,
        );
      }
      // Excel and JSON: read the way the in-memory engine reads them.
      return this.fromDataset(readTableSync(src.path), label);
    }

    let alias: string;
    if (src.type === "duckdb") {
      if (!existsSync(src.path)) throw new Error(`Could not read the database file at ${src.path}.`);
      alias = await this.attach(`duckdb:${src.path}`, (a) => `ATTACH ${lit(src.path)} AS ${a} (READ_ONLY)`,
        (e) => new Error(`Could not open ${src.path} as a DuckDB database: ${e.message}`));
    } else if (src.type === "postgres" || src.type === "mysql") {
      const { value, name } = connectionString(src.connection);
      const scrub = (msg: string) => msg.split(value).join(`<${name}>`);
      alias = await this.attach(`${src.type}:${name}`, (a) => `INSTALL ${src.type}; LOAD ${src.type}; ATTACH ${lit(value)} AS ${a} (TYPE ${src.type}, READ_ONLY)`,
        (e) => new Error(`Could not connect to the ${src.type} database in ${name}: ${scrub(e.message)}`));
    } else {
      throw new Error(`Unknown source type ${(src as { type: string }).type}. Use file, duckdb, postgres or mysql.`);
    }

    const hasTable = typeof src.table === "string" && src.table !== "";
    const hasQuery = typeof src.query === "string" && src.query !== "";
    if (hasTable === hasQuery) throw new Error("A database source needs a table or a query, one of the two.");
    if (hasTable) {
      const ref = `${alias}.${src.table!.split(".").map(ident).join(".")}`;
      try {
        return await this.materialise(`SELECT * FROM ${ref}`, label, false);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/does not exist|not found/i.test(msg)) throw new Error(`There is no table called ${src.table} in ${label.replace(/#.*$/, "")}.`);
        throw e;
      }
    }
    const q = checkQuery(src.query!);
    await this.checkQueryTree(q, alias);
    await this.run(`USE ${alias}`);
    try {
      return await this.materialise(`SELECT * FROM (${q}) AS q`, label, false);
    } finally {
      await this.run("USE memory");
    }
  }

  /**
   * The text check in checkQuery is a first pass; this is the real one. It
   * reads DuckDB's own parse of the query, so quoting, comments and CTEs
   * can't hide anything: no table functions, no file or environment
   * functions, and every table is one in the attached database or a CTE the
   * query defines. Anything DuckDB can't lay out (PIVOT, for one) is refused.
   */
  private async checkQueryTree(q: string, alias: string): Promise<void> {
    const refuse = (why: string) => {
      throw new Error(`A query may only read tables in the database it names (${why}). File, URL and environment readers are refused. Nothing was read.`);
    };
    const [[json]] = await this.run(`SELECT json_serialize_sql(${lit(q)})`);
    let tree: { error?: boolean; statements?: unknown[] };
    try { tree = JSON.parse(String(json)); } catch { return refuse("Sift could not read the query"); }
    if (tree.error || !Array.isArray(tree.statements) || tree.statements.length !== 1) return refuse("only a plain SELECT can be checked");
    const ctes = new Set<string>();
    const tables: Array<{ table: string; schema: string; catalog: string }> = [];
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (!x || typeof x !== "object") return;
      const o = x as Record<string, unknown>;
      if (o.type === "TABLE_FUNCTION") refuse("a table function");
      if (o.class === "FUNCTION" && typeof o.function_name === "string" && BLOCKED_FUNCTION.test(o.function_name)) refuse(`${o.function_name}`);
      if (o.type === "BASE_TABLE") tables.push({ table: String(o.table_name ?? ""), schema: String(o.schema_name ?? ""), catalog: String(o.catalog_name ?? "") });
      const map = (o.cte_map as { map?: Array<{ key?: unknown }> } | undefined)?.map;
      if (Array.isArray(map)) for (const m of map) if (typeof m.key === "string") ctes.add(m.key.toLowerCase());
      Object.values(o).forEach(walk);
    };
    walk(tree.statements);
    checkRenames(tree.statements);
    const known = new Set(
      (await this.run(
        `SELECT lower(table_name) FROM duckdb_tables() WHERE database_name = ${lit(alias)} UNION ALL SELECT lower(view_name) FROM duckdb_views() WHERE database_name = ${lit(alias)}`,
      )).map((r) => String(r[0])),
    );
    for (const t of tables) {
      if (t.catalog !== "" && t.catalog.toLowerCase() !== alias.toLowerCase()) refuse(`${t.catalog}.${t.table} is outside it`);
      const name = t.table.toLowerCase();
      if (t.schema === "" && ctes.has(name)) continue;
      if (known.has(name)) continue;
      // A live database's tables may not be listed; a name that could be a
      // path never passes.
      if (/[/\\.:~]/.test(t.table) || t.table === "") refuse(`${t.table} looks like a file`);
    }
  }

  /** Copy the rows into a working table: every cell as text, blanks as "",
   * a row number, and the header tidied the way the in-memory reader does. */
  private async materialise(sql: string, label: string, dropTrailingBlankRows: boolean): Promise<Table> {
    const described = await this.run(`DESCRIBE ${sql}`);
    const raw = described.map((r) => String(r[0]));
    const columns = raw.map((h, i) => {
      const t = h.replace(/\s+/g, " ").trim();
      return t === "" ? `Column ${i + 1}` : t;
    });
    checkHeader(columns, label);
    const name = `memory.main.${this.next("t")}`;
    const cells = raw.map((h, i) => `COALESCE(CAST(${ident(h)} AS VARCHAR), '') AS c${i}`);
    await this.run(`CREATE TABLE ${name} AS SELECT row_number() OVER () AS __rid${cells.map((c) => `, ${c}`).join("")} FROM (${sql}) AS src`);
    if (dropTrailingBlankRows && columns.length > 0) {
      // A file's trailing empty lines are not rows, as in the in-memory reader.
      const blankRow = columns.map((_, i) => `c${i} = ''`).join(" AND ");
      await this.run(`DELETE FROM ${name} WHERE __rid > (SELECT COALESCE(max(__rid), 0) FROM ${name} WHERE NOT (${blankRow}))`);
    }
    const [[rows]] = await this.run(`SELECT count(*) FROM ${name}`);
    return { name, columns, label, rows: n(rows) };
  }

  async fromDataset(ds: Dataset, label: string): Promise<Table> {
    const short = this.next("t");
    const name = `memory.main.${short}`;
    await this.run(`CREATE TABLE ${name} (__rid BIGINT${ds.columns.map((_, i) => `, c${i} VARCHAR`).join("")})`);
    const appender = await this.conn.createAppender(short, "main", "memory");
    ds.rows.forEach((row, r) => {
      appender.appendBigInt(BigInt(r + 1));
      ds.columns.forEach((_, i) => appender.appendVarchar(row[i] ?? ""));
      appender.endRow();
    });
    appender.flushSync();
    appender.closeSync();
    return { name, columns: ds.columns.slice(), label, rows: ds.rows.length, ...(ds.notes?.length ? { notes: ds.notes } : {}) };
  }
}

async function withSession<T>(fn: (s: Session) => Promise<T>): Promise<T> {
  return withDuck((run, conn) => fn(new Session(run, conn)));
}

/** Column position by name: exact first, then ignoring case. -1 when absent. */
function colIndex(t: Table, name: string): number {
  const exact = t.columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  const loose = t.columns.findIndex((c) => c.toLowerCase() === lower);
  if (loose !== -1) return loose;
  return t.columns.findIndex((c) => isShownFormOf(c, name));
}

function needCol(t: Table, name: string, label = "The file"): string {
  const i = colIndex(t, name);
  if (i === -1) throw new Error(`${label} has no column called ${name}. Columns are: ${t.columns.join(", ")}.`);
  return `c${i}`;
}

/** Read a Parquet file into a Dataset, for the in-memory engine. */
export async function readParquetDataset(path: string): Promise<Dataset> {
  return withSession(async (s) => {
    const t = await s.load({ type: "file", path });
    const cols = t.columns.map((_, i) => `c${i}`).join(", ");
    const rows = cols ? await s.run(`SELECT ${cols} FROM ${t.name} ORDER BY __rid`) : [];
    return { columns: t.columns, rows: rows.map((r) => r.map((v) => String(v))) };
  });
}

/** Day numbers for a list of values, read by DuckDB through Sift's date
 * reader. null for blank, undefined for not a readable date. */
export async function duckDays(values: string[]): Promise<Array<number | null | undefined>> {
  return withSession(async (s) => {
    const t = await s.fromDataset({ columns: ["v"], rows: values.map((v) => [v]) }, "values");
    const rows = await s.run(`SELECT sift_blank(c0), sift_day(c0) FROM ${t.name} ORDER BY __rid`);
    return rows.map(([blank, day]) => (blank ? null : day === null ? undefined : Number(day)));
  });
}

// --- Profile ------------------------------------------------------------------

export type DuckProfileResult = ProfileResult & { engine: "duckdb" };

/** Data rows (by row ID) with a cell that labels a total, like the in-memory
 * totalsRows. */
async function totalRowIds(s: Session, t: Table): Promise<number[]> {
  if (t.columns.length === 0) return [];
  const test = t.columns.map((_, i) => `regexp_full_match(trim(coalesce(c${i}, '')), ${lit(TOTAL_LABEL_SQL)})`).join(" OR ");
  const rows = await s.run(`SELECT __rid FROM ${t.name} WHERE ${test} ORDER BY __rid LIMIT 1000`);
  return rows.map((r) => n(r[0]));
}

export async function duckProfile(src: Source, rules: Rules = {}, valuesReq?: ValuesRequest): Promise<DuckProfileResult> {
  return withSession(async (s) => {
    const t = await s.load(src);
    const totalRows = await totalRowIds(s, t);
    const planned = valuesReq ? planValues(t.columns, valuesReq) : null;
    const aggs = t.columns.flatMap((_, i) => [
      `count_if(sift_blank(c${i}))`, `count_if(sift_blank_token(c${i}))`, `count_if(sift_untrimmed(c${i}))`,
    ]);
    const [row] = await s.run(`SELECT count(*)${aggs.map((a) => `, ${a}`).join("")} FROM ${t.name}`);
    const blanks: Record<string, number> = {};
    const blankTokens: Record<string, number> = {};
    const untrimmed: Record<string, number> = {};
    t.columns.forEach((name, i) => {
      blanks[name] = n(row[1 + i * 3]);
      blankTokens[name] = n(row[2 + i * 3]);
      untrimmed[name] = n(row[3 + i * 3]);
    });

    const formats: Record<string, FormatCount> = {};
    const missingColumns: string[] = [];
    for (const column of Object.keys(rules.formats ?? {})) {
      const i = colIndex(t, column);
      if (i === -1) {
        missingColumns.push(column);
        continue;
      }
      const checker = checkerFor(column, rules.keep_capitals ?? []);
      if (!checker) continue;
      const counts = new Map<string, number>();
      for (const [status, count] of await s.run(
        `SELECT f, count(*) FROM (SELECT sift_format(${lit(column)}, c${i}, ${lit(JSON.stringify(rules.keep_capitals ?? []))}) AS f FROM ${t.name}) GROUP BY f`,
      )) counts.set(String(status), n(count));
      const fixable = counts.get("fixable") ?? 0;
      const flagOnly = counts.get("flag") ?? 0;
      formats[column] = {
        standardForm: checker.name,
        standard: counts.get("standard") ?? 0,
        notStandard: fixable + flagOnly,
        fixable,
        flagOnly,
        blank: counts.get("blank") ?? 0,
      };
    }
    for (const key of rules.key_fields ?? []) {
      if (colIndex(t, key) === -1 && !missingColumns.includes(key)) missingColumns.push(key);
    }
    let values: Record<string, ColumnValues> | undefined;
    if (planned) {
      values = {};
      for (const p of planned) {
        const c = `CAST(c${p.col} AS VARCHAR)`;
        const grouped = `SELECT ${c} AS v, count(*) AS k FROM ${t.name} WHERE NOT sift_blank(${c}) GROUP BY ${c}`;
        const [[distinct, onlyOnce]] = await s.run(`SELECT count(*), count_if(k = 1) FROM (${grouped})`);
        const cv: ColumnValues = { distinct: n(distinct), onlyOnce: n(onlyOnce), top: [] };
        if (p.personal) cv.withheld = WITHHELD;
        else {
          const rows = await s.run(`SELECT v, k FROM (${grouped}) WHERE k >= 2 ORDER BY k DESC, v ASC LIMIT ${valuesReq!.topValues}`);
          if (!valuesReq!.allowPersonalFields && looksPersonal(rows.map(([v]) => String(v)))) cv.withheld = WITHHELD;
          else cv.top = rows.map(([v, k]) => ({ value: showValue(String(v)), rows: n(k) }));
        }
        values[p.name] = cv;
      }
    }
    return {
      ...(values ? { values } : {}),
      engine: "duckdb",
      file: t.label,
      rows: t.rows,
      columns: t.columns.length,
      columnNames: t.columns.slice(),
      blanks,
      blankTokens,
      untrimmed,
      formats,
      missingColumns,
      ...((): { notes?: string[] } => {
        const notes = [...(t.notes ?? []), duplicateHeaderNote(t.columns), totalsNote(totalRows)].filter(Boolean);
        return notes.length ? { notes } : {};
      })(),
    };
  });
}

// --- Count --------------------------------------------------------------------

export type DuckCountResult = CountResult & { engine: "duckdb" };

export async function duckCount(src: Source, rules: Rules = {}, request: CountRequest = {}): Promise<DuckCountResult> {
  return withSession(async (s) => {
    const t = await s.load(src);

    const dupAsk = request.duplicates
      ?? (rules.duplicates ? { fields: rules.duplicates.match_on, normalise: rules.duplicates.normalise ?? [] } : undefined);
    let duplicates: CountResult["duplicates"] = null;
    if (dupAsk && dupAsk.fields.length > 0) {
      const cols = dupAsk.fields.map((f) => needCol(t, f));
      const normalise = dupAsk.normalise ?? [];
      const dups = async (steps: Normalise[]): Promise<DuplicateCount> => {
        const parts = cols.map((c, i) => `sift_norm(${c}, ${lit(steps.join(","))}) AS p${i}`).join(", ");
        const allBlank = cols.map((_, i) => `sift_blank(p${i})`).join(" AND ");
        const key = `list_value(${cols.map((_, i) => `p${i}`).join(", ")})`;
        const [[kept, distinct, skipped]] = await s.run(
          `SELECT count(*) FILTER (WHERE NOT (${allBlank})), count(DISTINCT CASE WHEN NOT (${allBlank}) THEN ${key} END), count(*) FILTER (WHERE ${allBlank}) FROM (SELECT ${parts} FROM ${t.name})`,
        );
        return { duplicateRows: n(kept) - n(distinct), distinctValues: n(distinct), blanksSkipped: n(skipped) };
      };
      duplicates = {
        fields: dupAsk.fields.slice(),
        normalise: normalise.slice(),
        exact: await dups([]),
        normalised: normalise.length > 0 ? await dups(normalise) : null,
      };
    }

    const missing: Record<string, number> = {};
    for (const field of request.missing ?? rules.key_fields ?? []) {
      const [[count]] = await s.run(`SELECT count_if(sift_blank(${needCol(t, field)})) FROM ${t.name}`);
      missing[field] = n(count);
    }

    const stageField = ["stage", "status"].find((f) => colIndex(t, f) !== -1);
    const invalidAsk = request.invalid
      ?? (rules.allowed_stages && stageField ? [{ field: stageField, allowed: rules.allowed_stages }] : []);
    const invalid: Record<string, InvalidCount> = {};
    for (const { field, allowed } of invalidAsk) {
      const c = needCol(t, field);
      const list = `[${allowed.map(lit).join(", ")}]::VARCHAR[]`;
      const [[valid, blank]] = await s.run(
        `SELECT count_if(NOT sift_blank(${c}) AND list_contains(${list}, ${c})), count_if(sift_blank(${c})) FROM ${t.name}`,
      );
      const bad = await s.run(
        `SELECT ${c}, count(*) FROM ${t.name} WHERE NOT sift_blank(${c}) AND NOT list_contains(${list}, ${c}) GROUP BY ${c}`,
      );
      const sorted = bad
        .map(([value, count]) => ({ value: String(value), count: n(count) }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
      invalid[field] = {
        allowed: allowed.slice(),
        valid: n(valid),
        invalid: sorted.reduce((sum, v) => sum + v.count, 0),
        blank: n(blank),
        ...shownInvalid(field, sorted),
      };
    }

    const result: DuckCountResult = { engine: "duckdb", file: t.label, rows: t.rows, duplicates, missing, invalid };
    if (request.where !== undefined || request.sum !== undefined) {
      const asOf = validateWhere(request, (c) => colIndex(t, c) !== -1, rules);
      const asOfDay = asOf ? isoToDay(asOf) : null;
      const col = (f: string) => `c${colIndex(t, f)}`;
      const compile = (c: Condition): string => {
        if ("all" in c) return `(${c.all.map(compile).join(" AND ")})`;
        if ("any" in c) return `(${c.any.map(compile).join(" OR ")})`;
        if ("not" in c) return `(NOT ${compile(c.not)})`;
        if ("matched" in c) throw new Error("where: matched only works across two files, in sift_match.");
        if ("days_between" in c) return gapTestSql(col(c.days_between[0]), col(c.days_between[1]), c.op, c.value);
        return valueTestSql(col(c.field), c.op, c.value, asOfDay);
      };
      const tree = request.where ? compile(request.where) : "true";
      const p = request.sum !== undefined ? `CAST(sift_units_hi(${col(request.sum)}) AS HUGEINT)` : "NULL::HUGEINT";
      const plo = request.sum !== undefined ? `CAST(sift_units_lo(${col(request.sum)}) AS HUGEINT)` : "NULL::HUGEINT";
      const d = request.sum !== undefined ? `sift_decimals(${col(request.sum)})` : "NULL::INTEGER";
      const cur = request.sum !== undefined ? `sift_currency(${col(request.sum)})` : "NULL::VARCHAR";
      const [[count, hi, lo, values, decimals, curs]] = await s.run(
        `SELECT count(*), CAST(coalesce(sum(p), 0) AS VARCHAR), CAST(coalesce(sum(plo), 0) AS VARCHAR), count(p), max(d), string_agg(DISTINCT c, '') FROM (SELECT ${p} AS p, ${plo} AS plo, ${d} AS d, ${cur} AS c FROM ${t.name} WHERE ${tree})`,
      );
      const units = BigInt(String(hi)) * UNIT18 + BigInt(String(lo));
      const badDates: Array<[string, number, number, { ambiguous: number; monthFirstOnly: number }]> = [];
      for (const f of request.where ? conditionDates(request.where) : []) {
        const [[bad, blank, amb, mf]] = await s.run(`SELECT count_if(sift_bad_date(${col(f)})), count_if(sift_day(${col(f)}) IS NULL AND NOT sift_bad_date(${col(f)})), count_if(sift_date_order(${col(f)}) = 'ambiguous'), count_if(sift_date_order(${col(f)}) = 'month_first') FROM ${t.name}`);
        badDates.push([f, n(bad), n(blank), { ambiguous: n(amb), monthFirstOnly: n(mf) }]);
      }
      const sum = request.sum !== undefined
        ? { units, values: n(values), skipped: n(count) - n(values), decimals: n(decimals), currencies: new Set(String(curs ?? "").split("").filter(Boolean)) }
        : null;
      const badNumbers: Array<[string, number]> = [];
      for (const f of request.where ? numberFields(request.where) : []) {
        const [[bad]] = await s.run(`SELECT count_if(sift_bad_num(${col(f)})) FROM ${t.name}`);
        badNumbers.push([f, n(bad)]);
      }
      const near: Array<[string, number, Set<string>]> = [];
      for (const [f, targets] of request.where ? textTargets(request.where) : new Map<string, Set<string>>()) {
        const exact = [...targets].map(lit).join(", ");
        const loose = [...new Set([...targets].map((x) => x.trim().toLowerCase()))].map(lit).join(", ");
        const [[k]] = await s.run(`SELECT count_if(${col(f)} NOT IN (${exact}) AND lower(trim(${col(f)})) IN (${loose})) FROM ${t.name}`);
        near.push([f, n(k), targets]);
      }
      result.where = whereResult(request, asOf, n(count), t.rows, sum, badDates, badNumbers, near);
      const list = listKeyField(request, (c) => colIndex(t, c) !== -1, rules);
      if (list) {
        const k = `CAST(${col(list.field)} AS VARCHAR)`;
        const keep = `(${tree}) AND ${k} IS NOT NULL AND trim(${k}) <> ''`;
        const [[total]] = await s.run(`SELECT count(DISTINCT ${k}) FROM ${t.name} WHERE ${keep}`);
        const shown = await s.run(`SELECT DISTINCT ${k} FROM ${t.name} WHERE ${keep} ORDER BY 1 LIMIT ${list.n}`);
        result.where.keys = whereKeys(request, list.field, shown.map(([v]) => String(v)), n(total));
      }
      if (request.sum !== undefined) {
        const totals = [totalsNote(await totalRowIds(s, t)), ...(t.notes ?? []).filter((x) => x.includes("adds up other rows"))].filter(Boolean);
        result.where.warnings.push(...totals);
      }
    }
    return result;
  });
}

// --- Match --------------------------------------------------------------------

export type DuckMatchRequest = {
  left: { source: Source; key: string };
  right: { source: Source; key: string };
  normaliseKeys?: Array<"trim" | "lowercase">;
  asOf?: string;
  checks?: MatchCheck[];
  listKeys?: number;
  allowPersonalFields?: boolean;
};

export type DuckMatchResult = MatchResult & { engine: "duckdb" };

const SQL_OP: Record<string, string> = { eq: "=", gt: ">", gte: ">=", lt: "<", lte: "<=" };

const sameSql = (v: string, x: string | number) =>
  typeof x === "number" ? `sift_num_eq(${v}, ${num(x)})` : `(${v} = ${lit(String(x))})`;

/** One field test as SQL, the same judgement as testValue in conditions.ts.
 * Shared by match and count so the two can't drift. */
function valueTestSql(v: string, op: Op, value: unknown, asOfDay: number | null): string {
  switch (op) {
    case "blank": return `sift_blank(${v})`;
    case "not_blank": return `NOT sift_blank(${v})`;
    case "eq": return sameSql(v, value as string | number);
    case "neq": return `NOT ${sameSql(v, value as string | number)}`;
    case "in":
    case "not_in": {
      const items = value as Array<string | number>;
      const hit = items.length ? `(${items.map((x) => sameSql(v, x)).join(" OR ")})` : "false";
      return op === "in" ? hit : `NOT ${hit}`;
    }
    case "gt": case "gte": case "lt": case "lte":
      return `COALESCE(sift_num(${v}) ${SQL_OP[op]} ${num(value as number)}, false)`;
    case "within_days":
    case "older_than_days":
    case "due_within_days": {
      const age = `(${asOfDay} - sift_day(${v}))`;
      const n = num(value as number);
      const test = op === "within_days" ? `${age} BETWEEN 0 AND ${n}`
        : op === "due_within_days" ? `${age} BETWEEN -${n} AND 0`
        : `${age} > ${n}`;
      return `COALESCE(${test}, false)`;
    }
  }
}

/** Days from a to b compared with a number; false when either is unreadable. */
const gapTestSql = (a: string, b: string, op: GapOp, value: number) =>
  `COALESCE((sift_day(${b}) - sift_day(${a})) ${SQL_OP[op]} ${num(value)}, false)`;

export async function duckMatch(request: DuckMatchRequest, rules: Rules = {}): Promise<DuckMatchResult> {
  const listN = checkListKeys(request.listKeys);
  return withSession(async (s) => {
    const loaded = { left: await s.load(request.left.source), right: await s.load(request.right.source) };
    const steps = (request.normaliseKeys ?? []).join(",");
    const keyed: Record<Side, string> = { left: "", right: "" };
    for (const side of ["left", "right"] as Side[]) {
      const t = loaded[side];
      const c = needCol(t, request[side].key, side === "left" ? "The left file" : "The right file");
      keyed[side] = `memory.main.${s.next("k")}`;
      await s.run(`CREATE TABLE ${keyed[side]} AS SELECT *, sift_key(${c}, ${lit(steps)}) AS __k FROM ${t.name}`);
    }
    const L = keyed.left;
    const R = keyed.right;

    const stats = async (a: string, b: string) => {
      const [[rows, blankKeys, distinctKeys]] = await s.run(`SELECT count(*), count_if(__k IS NULL), count(DISTINCT __k) FROM ${a}`);
      const [[several]] = await s.run(`SELECT count(*) FROM (SELECT __k FROM ${a} WHERE __k IS NOT NULL GROUP BY __k HAVING count(*) > 1)`);
      const [[rowsMatched]] = await s.run(`SELECT count(*) FROM ${a} WHERE __k IN (SELECT __k FROM ${b} WHERE __k IS NOT NULL)`);
      return { rows: n(rows), blankKeys: n(blankKeys), distinctKeys: n(distinctKeys), keysOnSeveralRows: n(several), rowsMatched: n(rowsMatched) };
    };
    const onlyKeys = async (a: string, b: string) => (await s.run(
      `SELECT DISTINCT __k FROM ${a} WHERE __k IS NOT NULL AND __k NOT IN (SELECT __k FROM ${b} WHERE __k IS NOT NULL) ORDER BY 1 LIMIT ${listN}`,
    )).map(([k]) => String(k));
    const ls = await stats(L, R);
    const rs = await stats(R, L);
    const [[matchedRaw]] = await s.run(
      `SELECT count(*) FROM (SELECT DISTINCT __k FROM ${L} WHERE __k IS NOT NULL) WHERE __k IN (SELECT __k FROM ${R} WHERE __k IS NOT NULL)`,
    );
    const matched = n(matchedRaw);
    const matchRate = ls.distinctKeys === 0 ? 0 : matched / ls.distinctKeys;

    const checks = request.checks ?? [];
    const hasColumn = (side: Side, column: string) => colIndex(loaded[side], column) !== -1;
    const asOf = validateChecks(checks, hasColumn, request.asOf, rules);
    const asOfDay = asOf ? isoToDay(asOf) : null;

    const results: MatchCheckResult[] = [];
    for (const check of checks) {
      const self = check.rows;
      const S = keyed[self];
      const O = keyed[self === "left" ? "right" : "left"];
      const leaves: string[] = [];
      const dateFields = new Map<string, { side: Side; col: string }>();
      const numberCols = new Map<string, { side: Side; col: string }>();
      const field = (f: string) => {
        const [, side, column] = f.match(/^(left|right)\.(.+)$/)!;
        const col = `c${colIndex(loaded[side as Side], column)}`;
        return { side: side as Side, ref: `${side === self ? "s" : "o"}.${col}`, col };
      };
      const leaf = (side: Side, expr: string) => {
        leaves.push(side === self ? `bool_or(${expr})` : `bool_or(CASE WHEN o.__rid IS NULL THEN false ELSE ${expr} END)`);
        return `l${leaves.length - 1}`;
      };
      const compile = (c: Condition): string => {
        if ("all" in c) return `(${c.all.map(compile).join(" AND ")})`;
        if ("any" in c) return `(${c.any.map(compile).join(" OR ")})`;
        if ("not" in c) return `(NOT ${compile(c.not)})`;
        if ("matched" in c) {
          leaves.push("bool_or(o.__rid IS NOT NULL)");
          return c.matched ? `l${leaves.length - 1}` : `(NOT l${leaves.length - 1})`;
        }
        if ("days_between" in c) {
          const [a, b] = c.days_between.map(field);
          dateFields.set(c.days_between[0], { side: a.side, col: a.col });
          dateFields.set(c.days_between[1], { side: b.side, col: b.col });
          return leaf(a.side, gapTestSql(a.ref, b.ref, c.op, c.value));
        }
        const f = field(c.field);
        if (DATE_OPS.includes(c.op)) dateFields.set(c.field, { side: f.side, col: f.col });
        if (c.op === "gt" || c.op === "gte" || c.op === "lt" || c.op === "lte") numberCols.set(c.field, { side: f.side, col: f.col });
        return leaf(f.side, valueTestSql(f.ref, c.op, c.value, asOfDay));
      };
      const tree = compile(check.where);
      const sumCol = check.sum ? `s.${field(check.sum).col}` : null;
      const dayCols = check.days ? check.days.map((d) => `s.${field(d).col}`) : null;
      const hitSql = `
        WITH g AS (
          SELECT s.__rid, ${leaves.map((l, i) => `${l} AS l${i}`).join(", ")}
          FROM ${S} s LEFT JOIN ${O} o ON s.__k = o.__k
          GROUP BY s.__rid
        ), hit AS (SELECT __rid FROM g WHERE ${tree})`;
      const [[count, hi, lo, values, decimals, curs, gaps, gapSum, gapMin, gapMax, gapMedian, negative, customers]] = await s.run(`${hitSql}
        SELECT count(*), CAST(coalesce(sum(p), 0) AS VARCHAR), CAST(coalesce(sum(plo), 0) AS VARCHAR), count(p), max(d), string_agg(DISTINCT c, ''), count(gap), sum(gap), min(gap), max(gap), quantile_cont(gap, 0.5), count_if(gap < 0), count(DISTINCT k)
        FROM (
          SELECT s.__k AS k, ${sumCol ? `CAST(sift_units_hi(${sumCol}) AS HUGEINT)` : "NULL::HUGEINT"} AS p,
                 ${sumCol ? `CAST(sift_units_lo(${sumCol}) AS HUGEINT)` : "NULL::HUGEINT"} AS plo,
                 ${sumCol ? `sift_decimals(${sumCol})` : "NULL::INTEGER"} AS d,
                 ${sumCol ? `sift_currency(${sumCol})` : "NULL::VARCHAR"} AS c,
                 ${dayCols ? `sift_day(${dayCols[1]}) - sift_day(${dayCols[0]})` : "NULL::INTEGER"} AS gap
          FROM hit JOIN ${S} s USING (__rid)
        )`);

      const warnings: string[] = [];
      for (const [name, { side, col }] of dateFields) {
        const [[bad, blank, amb, mf]] = await s.run(`SELECT count_if(sift_bad_date(${col})), count_if(sift_day(${col}) IS NULL AND NOT sift_bad_date(${col})), count_if(sift_date_order(${col}) = 'ambiguous'), count_if(sift_date_order(${col}) = 'month_first') FROM ${keyed[side]}`);
        warnings.push(...dateWarnings(name, n(bad), testsBlank(check.where, name) ? 0 : n(blank), { ambiguous: n(amb), monthFirstOnly: n(mf) }));
      }
      for (const [name, { side, col }] of numberCols) {
        const [[bad]] = await s.run(`SELECT count_if(sift_bad_num(${col})) FROM ${keyed[side]}`);
        warnings.push(...numberWarnings(name, n(bad)));
      }
      const otherSide: Side = self === "left" ? "right" : "left";
      let otherSideRepeats = 0;
      if (sidesRead(check.where).has(otherSide)) {
        const [[reps]] = await s.run(
          `SELECT count(*) FROM (SELECT DISTINCT __k FROM ${S} WHERE __k IS NOT NULL) WHERE __k IN (SELECT __k FROM ${O} WHERE __k IS NOT NULL GROUP BY __k HAVING count(*) > 1)`,
        );
        otherSideRepeats = n(reps);
      }
      const result: MatchCheckResult = {
        name: check.name, rows: self, count: n(count), of: loaded[self].rows,
        customers: n(customers), customersOf: (self === "left" ? ls : rs).distinctKeys, otherSideRepeats, warnings,
      };
      warnings.push(...checkWarnings(result, loaded[otherSide].label));
      if (listN) {
        const shown = await s.run(`${hitSql} SELECT DISTINCT s.__k FROM hit JOIN ${S} s USING (__rid) WHERE s.__k IS NOT NULL ORDER BY 1 LIMIT ${listN}`);
        result.keys = listedKeys(request, self, shown.map(([k]) => String(k)), n(customers));
      }
      if (check.sum) {
        const k = n(values);
        const skipped = n(count) - k;
        const figures = sumFigures(BigInt(String(hi)) * UNIT18 + BigInt(String(lo)), k, n(decimals));
        result.sum = { field: check.sum, ...figures, values: k, skipped };
        warnings.push(...sumWarnings(check.sum, figures, n(decimals)));
        const currencies = String(curs ?? "").split("").filter(Boolean);
        if (currencies.length > 1) warnings.push(mixedCurrencyWarning(check.sum, currencies));
        if (skipped > 0) {
          warnings.push(`${skipped} value(s) in ${check.sum} were blank or not numbers, so they were left out of the sum and average.`);
        }
      }
      if (check.days) {
        const k = n(gaps);
        const one = (x: number) => roundHalfUp(x * 10) / 10;
        const daysSkipped = n(count) - k;
        const neg = n(negative);
        result.days = {
          from: check.days[0], to: check.days[1],
          median: k === 0 ? null : one(Number(gapMedian)),
          average: k === 0 ? null : one(n(gapSum) / k),
          min: k === 0 ? null : n(gapMin),
          max: k === 0 ? null : n(gapMax),
          values: k, skipped: daysSkipped, negative: neg,
        };
        if (daysSkipped > 0) {
          warnings.push(`${daysSkipped} row(s) were skipped because a date in ${check.days[0]} or ${check.days[1]} was blank or unreadable.`);
        }
        if (neg > 0) {
          warnings.push(`${neg} row(s) have ${check.days[1]} before ${check.days[0]}, so their gap is negative. Worth checking.`);
        }
      }
      results.push(result);
    }

    return {
      engine: "duckdb",
      left: {
        file: loaded.left.label, key: request.left.key, rows: ls.rows,
        blankKeys: ls.blankKeys, distinctKeys: ls.distinctKeys, keysOnSeveralRows: ls.keysOnSeveralRows,
      },
      right: {
        file: loaded.right.label, key: request.right.key, rows: rs.rows,
        blankKeys: rs.blankKeys, distinctKeys: rs.distinctKeys, keysOnSeveralRows: rs.keysOnSeveralRows,
      },
      matched,
      leftOnly: ls.distinctKeys - matched,
      rightOnly: rs.distinctKeys - matched,
      matchRate: Math.round(matchRate * 10000) / 10000,
      matchRatePct: pct(matchRate),
      leftRowsMatched: ls.rowsMatched,
      rightRowsMatched: rs.rowsMatched,
      asOf,
      keysNormalised: request.normaliseKeys ?? [],
      notes: matchNotes(request.normaliseKeys ?? []),
      checks: results,
      ...(listN ? {
        leftOnlyKeys: listedKeys(request, "left", await onlyKeys(L, R), ls.distinctKeys - matched),
        rightOnlyKeys: listedKeys(request, "right", await onlyKeys(R, L), rs.distinctKeys - matched),
      } : {}),
    };
  });
}

/** Read a whole source into a Dataset: for small lists, and for the tables a
 * list is checked against. Database sources stay read-only. */
export async function readSourceDataset(src: Source): Promise<Dataset & { label: string }> {
  return withSession(async (s) => {
    const t = await s.load(src);
    const cols = t.columns.map((_, i) => `c${i}`).join(", ");
    const rows = cols ? await s.run(`SELECT ${cols} FROM ${t.name} ORDER BY __rid`) : [];
    return { columns: t.columns, rows: rows.map((r) => r.map((v) => String(v))), label: t.label };
  });
}
