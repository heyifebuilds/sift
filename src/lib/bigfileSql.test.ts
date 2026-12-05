// Large File Mode's SQL, run on the same DuckDB-WASM build the browser loads
// (its Node build, so no browser is needed). It must clean the way the
// in-memory engine does.
import { beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { buildCleanSql, normalizePhoneSql, planColumns, quoteId, titleCaseSql, type BigCleanOptions, type DescRow } from "./bigfileSql";
import { normalizePhone, toTitleCase } from "./normalize";

type Conn = { query: (sql: string) => { toArray: () => Record<string, unknown>[] } };
let conn: Conn;
beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const dist = dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs"));
  const duckdb = require(join(dist, "duckdb-node-blocking.cjs"));
  const db = await duckdb.createDuckDB(
    { mvp: { mainModule: join(dist, "duckdb-mvp.wasm"), mainWorker: "" }, eh: { mainModule: join(dist, "duckdb-eh.wasm"), mainWorker: "" } },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  conn = db.connect();
});

const rows = (sql: string): unknown[][] => conn.query(sql).toArray().map((r) => Object.values(r.toJSON ? (r as { toJSON: () => Record<string, unknown> }).toJSON() : r));
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
/** Run one SQL expression over each value, as column v. */
async function each(values: string[], expr: (col: string) => string): Promise<string[]> {
  return values.map((v) => String(rows(`SELECT ${expr("v")} AS out FROM (SELECT ${lit(v)} AS v)`)[0][0]));
}

const ALL: BigCleanOptions = { trim: true, blanks: true, casing: true, phones: true, dropEmpty: true, dedupe: true };

describe("Large File Mode SQL agrees with the in-memory cleaner", () => {
  it("title case", async () => {
    const values = ["jane smith", "o'brien", "sexton-owens", "head of sales", "the cto", "RevOps lead", "McDonald", "iphone", "of mice and men", "ACME LTD"];
    expect(await each(values, titleCaseSql)).toEqual(values.map(toTitleCase));
  });
  it("phones", async () => {
    // normalizePhone gives "" for "not a phone", and the cleaner then leaves the value as it is.
    const values = ["+44 7911 123456", "(555) 123-4567", "1-415-555-0123", "1 (415) 555 0123", "14155550123", "13800007919",
      "0044 20 7946 0958", "555-123-4567 ext 12", "+1-268-822-6332x26814", "12", "not a phone", "call 555 123 4567", "2024-01-15"];
    expect(await each(values, normalizePhoneSql)).toEqual(values.map((v) => normalizePhone(v) || v));
  });
});

describe("the clean query", () => {
  beforeAll(async () => {
    rows(`CREATE TABLE t ("name" VARCHAR, "Email" VARCHAR, "phone" VARCHAR, "say ""hi""" VARCHAR, "n" INTEGER)`);
    rows(`INSERT INTO t VALUES
      ('  jane smith ', 'Jane@Example.COM', '(555) 123-4567', 'n/a', 1),
      ('jane smith', 'jane@example.com', '555.123.4567', '', 1),
      (NULL, NULL, NULL, NULL, NULL),
      ('bob', 'BOB@X.COM', 'N/A', 'x', 2)`);
  });
  const desc = (): DescRow[] => [
    { column_name: "name", column_type: "VARCHAR" },
    { column_name: "Email", column_type: "VARCHAR" },
    { column_name: "phone", column_type: "VARCHAR" },
    { column_name: 'say "hi"', column_type: "VARCHAR" },
    { column_name: "n", column_type: "INTEGER" },
  ];

  it("trims, blanks, title-cases, lowercases emails, normalises phones, drops empty rows and duplicates", async () => {
    const { sql } = buildCleanSql(desc(), ALL, new Set());
    const out = (rows(`${sql} ORDER BY 1`)).map((r) => r.map((c) => (c == null ? null : String(c))));
    expect(out).toEqual([
      ["Bob", "bob@x.com", "", "X", "2"],
      ["Jane Smith", "jane@example.com", "5551234567", "", "1"],
    ]);
  });

  it("a column name with a double quote in it is quoted, not broken", () => {
    expect(quoteId('say "hi"')).toBe('"say ""hi"""');
    const plan = planColumns(desc(), ALL, new Set());
    expect(plan.find((p) => p.name === 'say "hi"')!.q).toBe('"say ""hi"""');
  });

  it("a column of emails is lowercased even when its name doesn't say email", () => {
    const plan = planColumns([{ column_name: "contact", column_type: "VARCHAR" }], ALL, new Set(["contact"]));
    expect(plan[0].op).toContain("Lowercase emails");
  });

  it("with every option off, nothing changes", async () => {
    const none: BigCleanOptions = { trim: false, blanks: false, casing: false, phones: false, dropEmpty: false, dedupe: false };
    const { sql } = buildCleanSql(desc(), none, new Set());
    expect((rows(sql)).length).toBe(4);
    expect(planColumns(desc(), none, new Set()).every((p) => p.expr === p.q)).toBe(true);
  });
});
