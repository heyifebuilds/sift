// The DuckDB engine: Sift's checks run as SQL, for files too big for memory
// and for databases. It must reproduce every answer-key number the in-memory
// engine hits, from a CSV, a Parquet file and a DuckDB database.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRules } from "./rules";
import { cellToDay } from "./conditions";
import { duckAvailable, duckCount, duckDays, duckMatch, duckProfile, withDuck, type Source } from "./duck";
import { at, RULES_PATH, PRODUCT_CHECKS, COMMS_CHECKS, expectProfile, expectCount, expectProductMatch, expectCommsMatch } from "./answerkey.testutil";

const rules = loadRules(RULES_PATH);
const dir = mkdtempSync(join(tmpdir(), "sift-duck-"));
const dbFile = join(dir, "warehouse.duckdb");

beforeAll(async () => {
  // A small "warehouse": the Parquet fixtures loaded into a DuckDB file.
  await withDuck(async (run) => {
    await run(`ATTACH '${dbFile}' AS wh`);
    for (const [t, f] of [["crm", "crm_companies"], ["product", "product_accounts"], ["comms", "comms_contacts"]]) {
      await run(`CREATE TABLE wh.${t} AS SELECT * FROM read_parquet('${at(`formats/${f}.parquet`)}')`);
    }
    await run("DETACH wh");
  });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SOURCES: Record<string, (n: string, table: string) => Source> = {
  csv: (n) => ({ type: "file", path: at(`${n}.csv`) }),
  parquet: (n) => ({ type: "file", path: at(`formats/${n}.parquet`) }),
  "duckdb table": (_n, t) => ({ type: "duckdb", path: dbFile, table: t }),
  "duckdb query": (_n, t) => ({ type: "duckdb", path: dbFile, query: `SELECT * FROM ${t}` }),
};

describe("DuckDB is installed", () => {
  it("loads", async () => {
    expect(await duckAvailable()).toBe(true);
  });
});

describe.each(Object.keys(SOURCES))("DuckDB engine, source: %s", (kind) => {
  const src = SOURCES[kind];
  it("profile hits the answer key", async () => {
    expectProfile(await duckProfile(src("crm_companies", "crm"), rules));
  });
  it("count hits the answer key", async () => {
    expectCount(await duckCount(src("crm_companies", "crm"), rules));
  });
  it("CRM to product match hits the answer key", async () => {
    expectProductMatch(await duckMatch({
      left: { source: src("crm_companies", "crm"), key: "customer_id" },
      right: { source: src("product_accounts", "product"), key: "account_id" },
      checks: PRODUCT_CHECKS,
    }, rules));
  });
  it("CRM to comms match hits the answer key", async () => {
    expectCommsMatch(await duckMatch({
      left: { source: src("crm_companies", "crm"), key: "customer_id" },
      right: { source: src("comms_contacts", "comms"), key: "customer_id" },
      checks: COMMS_CHECKS,
    }, rules));
  });
});

describe("DuckDB engine reads dates the way the in-memory engine does", () => {
  const values = [
    "2024-03-09", "2024-3-9", "2024-03-09T10:00:00", "2024-03-09 10:00", "2024/03/09", "2024.3.9",
    "09/03/2024", "9-3-24", "13/02/2024", "02/13/2024", "1/2/99", "5/6/49", "12.11.2023",
    "9 Mar 2024", "09 March 2024", "Mar 9 2024", "Mar 9, 2024", "Sept 9 2024", "9 Mar 24",
    "2024-02-30", "31/04/2024", "2024-02-29", "2023-02-29", "", "   ", "n/a", "not a date", "9/3/202",
  ];
  it("same day number, blank or unreadable for every value", async () => {
    const sql = await duckDays(values);
    values.forEach((v, i) => expect([v, sql[i]]).toEqual([v, cellToDay(v)]));
  });
});

describe("DuckDB sources are read-only", () => {
  it("refuses a query that is not a single SELECT", async () => {
    await expect(duckProfile({ type: "duckdb", path: dbFile, query: "DELETE FROM crm" }, rules)).rejects.toThrow(/SELECT/);
    await expect(duckProfile({ type: "duckdb", path: dbFile, query: "SELECT 1; DROP TABLE crm" }, rules)).rejects.toThrow(/one/);
  });
  it("refuses a query that reads files, URLs or the environment", async () => {
    for (const query of [
      "SELECT content FROM read_text('/etc/hosts')",
      "SELECT * FROM read_csv('/tmp/x.csv')",
      "SELECT * FROM '/tmp/x.csv'",
      "SELECT * FROM crm, '/tmp/x.csv'",
      "SELECT getenv('HOME') AS status FROM crm",
      "SELECT * FROM glob('/*')",
      "WITH x AS (FROM '/tmp/x.csv') SELECT * FROM x",
      'SELECT * FROM "/tmp/creds.json"',
      'SELECT content AS status FROM "read_text"(\'/etc/hosts\')',
      "SELECT * FROM crm, LATERAL (SELECT * FROM '/tmp/x.csv')",
      "FROM crm UNION ALL FROM '/tmp/x.csv'",
      'SELECT "getenv"(\'HOME\') AS status FROM crm',
      "SELECT name AS status FROM duckdb_settings()",
      "WITH x AS (SELECT status FROM crm) PIVOT x ON status USING count(*)",
    ]) {
      await expect(duckProfile({ type: "duckdb", path: dbFile, query }, rules), query).rejects.toThrow(/only read tables/);
    }
  });
  it("still allows CTEs, joins and unions over the database's own tables", async () => {
    const r = await duckProfile({ type: "duckdb", path: dbFile, query: "WITH a AS (SELECT * FROM crm) SELECT * FROM a UNION ALL SELECT * FROM main.crm" }, rules);
    expect(r.rows).toBeGreaterThan(0);
  });
  it("still allows text literals in a query", async () => {
    const r = await duckProfile({ type: "duckdb", path: dbFile, query: "SELECT *, '' AS note FROM crm WHERE status <> 'read_text(x)'" }, rules);
    expect(r.rows).toBeGreaterThan(0);
  });
  it("names a table that does not exist", async () => {
    await expect(duckProfile({ type: "duckdb", path: dbFile, table: "nope" }, rules)).rejects.toThrow(/nope/);
  });
  it("reads a database password from the environment, never from chat", async () => {
    process.env.SIFT_ALLOW_DATABASES = "1";
    try {
      await expect(duckProfile({ type: "postgres", connection: "env:SIFT_TEST_UNSET_VAR", table: "x" }, rules)).rejects.toThrow(/SIFT_TEST_UNSET_VAR/);
      await expect(duckProfile({ type: "postgres", connection: "postgres://me:secret@db/crm", table: "x" } as any, rules)).rejects.toThrow(/env:NAME/);
    } finally {
      delete process.env.SIFT_ALLOW_DATABASES;
    }
  });
  it("with databases off, says nothing about which environment variables exist", async () => {
    process.env.SIFT_TEST_SET_VAR = "postgres://localhost/none";
    try {
      const set = duckProfile({ type: "postgres", connection: "env:SIFT_TEST_SET_VAR", table: "x" }, rules).catch((e: Error) => e.message);
      const unset = duckProfile({ type: "postgres", connection: "env:SIFT_TEST_UNSET_VAR", table: "x" }, rules).catch((e: Error) => e.message);
      const [a, b] = await Promise.all([set, unset]);
      expect(a).toMatch(/SIFT_ALLOW_DATABASES=1/);
      expect(b).toBe(a);
    } finally {
      delete process.env.SIFT_TEST_SET_VAR;
    }
  });
  it("keeps live databases off until SIFT_ALLOW_DATABASES=1 is set", async () => {
    process.env.SIFT_TEST_DB = "postgres://localhost/none";
    try {
      await expect(duckProfile({ type: "postgres", connection: "env:SIFT_TEST_DB", table: "x" }, rules)).rejects.toThrow(/SIFT_ALLOW_DATABASES=1/);
    } finally {
      delete process.env.SIFT_TEST_DB;
    }
  });
});

describe("a query can't give a personal field another name", () => {
  const q = (query: string) => duckProfile({ type: "duckdb", path: dbFile, query }, {}, { topValues: 5 });
  it("refuses an alias, a column list, a star rename and a UNION that hide one", async () => {
    for (const query of [
      "SELECT email AS status FROM crm",
      "SELECT lower(email) AS status FROM crm",
      "SELECT status FROM (SELECT email AS status FROM crm)",
      "WITH c AS (SELECT email AS status FROM crm) SELECT status FROM c",
      "WITH c(status) AS (SELECT email FROM crm) SELECT status FROM c",
      "SELECT * FROM crm AS x(a, b, c)",
      "SELECT * RENAME (email AS status) FROM crm",
      "SELECT * REPLACE (email AS status) FROM crm",
      "SELECT status FROM crm UNION ALL SELECT email FROM crm",
      "SELECT status FROM crm UNION ALL SELECT * FROM (SELECT email FROM crm)",
    ]) {
      await expect(q(query), query).rejects.toThrow(/gives a personal field another name.*Nothing was read/s);
    }
  });
  it("still runs a query that keeps the name, counts the field, or renames a field that isn't personal", async () => {
    for (const query of [
      "SELECT email, status FROM crm",
      "SELECT status, count(email) AS contacts FROM crm GROUP BY status",
      "SELECT status AS plan_status FROM crm",
      "SELECT email AS contact_email FROM crm",
      "SELECT status FROM crm UNION ALL SELECT status FROM crm",
      "SELECT * FROM crm UNION ALL SELECT * FROM crm",
    ]) {
      const r = await q(query);
      expect(r.rows, query).toBeGreaterThan(0);
    }
    const r = await q("SELECT email AS contact_email FROM crm");
    expect(r.values!.contact_email.withheld).toBeDefined();
  });
  it("an error from the database never quotes a cell", async () => {
    const { withoutCells } = await import("./duck");
    expect(withoutCells("Conversion Error: Could not convert string 'jane@x.example' to INT32")).toBe("Conversion Error: Could not convert string '[value withheld]' to INT32");
    expect(withoutCells("Binder Error: jane.doe@x.example and +44 7911 654321 seen")).toBe("Binder Error: [email withheld] and [number withheld] seen");
    expect(withoutCells("Catalog Error: Table with name crn does not exist!")).toBe("Catalog Error: Table with name crn does not exist!");
    await expect(duckCount({ type: "duckdb", path: dbFile, query: "SELECT CAST(email AS INTEGER) AS email FROM crm" })).rejects.toThrow(/^(?!.*@).*$/s);
  });
});
