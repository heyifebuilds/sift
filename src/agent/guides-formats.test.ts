// The guides that show Sift beyond CSV: two Excel stock sheets, a CSV against
// an Excel sheet, COUNTIFS and SUMIFS on a CSV, a Parquet and a JSON file
// profiled, and a count on a database table. The numbers were worked out with
// Python's csv and decimal modules first, never copied from Sift and never
// adjusted. Both engines where both apply. Fixtures: test-data/ and
// test-data/formats/ (scripts/make-guide-format-fixtures.mjs).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countFile } from "./count";
import { profileTable } from "./profile";
import { duckCount, duckMatch, duckProfile, withDuck, type Source } from "./duck";
import { matchFiles, type MatchCheck, type MatchRequest } from "./match";
import { at } from "./answerkey.testutil";

async function bothMatch(req: MatchRequest) {
  const mem = matchFiles(req);
  const duck = await duckMatch({
    left: { source: { type: "file", path: req.left.file }, key: req.left.key },
    right: { source: { type: "file", path: req.right.file }, key: req.right.key },
    asOf: req.asOf, checks: req.checks, normaliseKeys: req.normaliseKeys,
  });
  for (const k of ["matched", "leftOnly", "rightOnly"] as const) expect(duck[k]).toBe(mem[k]);
  expect(duck.checks.map((c) => [c.count, c.sum])).toEqual(mem.checks.map((c) => [c.count, c.sum]));
  return mem;
}

describe("compare two Excel stock sheets (stock_on_record.xlsx, stock_count_warehouse.xlsx)", () => {
  const CHECKS: MatchCheck[] = [
    { name: "on record, not counted", rows: "left", where: { matched: false }, sum: "left.qty_on_record" },
    { name: "counted, not on record", rows: "right", where: { matched: false } },
  ];
  const req = (normalise: boolean): MatchRequest => ({
    left: { file: at("formats/stock_on_record.xlsx"), key: "sku" },
    right: { file: at("formats/stock_count_warehouse.xlsx"), key: "sku" },
    checks: CHECKS,
    ...(normalise ? { normaliseKeys: ["trim", "lowercase"] as Array<"trim" | "lowercase"> } : {}),
  });

  it("exactly: 15 SKUs in both, 5 on record only (95 units), 2 counted only", async () => {
    const m = await bothMatch(req(false));
    expect(m).toMatchObject({ matched: 15, leftOnly: 5, rightOnly: 2 });
    expect(m.left).toMatchObject({ rows: 20, distinctKeys: 20 });
    expect(m.right).toMatchObject({ rows: 18, distinctKeys: 17, keysOnSeveralRows: 1 }); // SKU-1008 in two bays
    expect(m.checks[0]).toMatchObject({ count: 5, sum: { total: 95, values: 5, skipped: 0 } });
    expect(m.checks[1].count).toBe(2);
  });

  it("trimmed and lowercased, 'sku-1014 ' matches: 16 in both, 4 on record only (65 units), 1 counted only", async () => {
    const m = await bothMatch(req(true));
    expect(m).toMatchObject({ matched: 16, leftOnly: 4, rightOnly: 1 });
    expect(m.checks[0]).toMatchObject({ count: 4, sum: { total: 65 } });
  });

  it("the Excel sheets give the same answer as the same rows in CSV", () => {
    const x = matchFiles(req(false));
    const c = matchFiles({ ...req(false), left: { file: at("stock_on_record.csv"), key: "sku" }, right: { file: at("stock_count_warehouse.csv"), key: "sku" } });
    expect([c.matched, c.leftOnly, c.rightOnly, c.checks[0].sum?.total]).toEqual([x.matched, x.leftOnly, x.rightOnly, x.checks[0].sum?.total]);
  });
});

describe("match a CSV against an Excel sheet (purchase_orders.xlsx, goods_received.csv)", () => {
  // PO numbers and amounts are number cells in the Excel file, text in the CSV.
  const req: MatchRequest = {
    left: { file: at("formats/purchase_orders.xlsx"), key: "po_number" },
    right: { file: at("goods_received.csv"), key: "po_number" },
    checks: [{ name: "not received", rows: "left", where: { matched: false }, sum: "left.amount" }],
  };

  it("8 POs received, 4 not received worth 4,485.75, 1 delivery for a PO not on the sheet", async () => {
    const m = await bothMatch(req);
    expect(m).toMatchObject({ matched: 8, leftOnly: 4, rightOnly: 1 });
    expect(m.left.rows).toBe(12);
    expect(m.right).toMatchObject({ rows: 10, distinctKeys: 9, keysOnSeveralRows: 1 }); // 40203 in two deliveries
    expect(m.checks[0]).toMatchObject({ count: 4, sum: { total: 4485.75, average: 1121.44, values: 4, skipped: 0 } });
  });
});

describe("COUNTIFS and SUMIFS with sift_count (regional_sales_lines.csv)", () => {
  const FILE = at("regional_sales_lines.csv");
  const both = async (req: Parameters<typeof countFile>[2]) => {
    const mem = countFile(FILE, {}, req).where!;
    const duck = (await duckCount({ type: "file", path: FILE }, {}, req)).where!;
    expect(duck).toEqual(mem);
    return mem;
  };

  it("North and paid: 8 of 24 rows, 1,910.98 from 6 amounts, 2 skipped (blank, n/a), average 318.50", async () => {
    const w = await both({ where: { all: [{ field: "region", op: "eq", value: "North" }, { field: "status", op: "eq", value: "paid" }] }, sum: "amount" });
    expect(w).toMatchObject({ count: 8, of: 24, sum: { total: 1910.98, average: 318.5, values: 6, skipped: 2 } });
  });

  it("eq is exact: with 'north' too, 9 rows and 1,974.98, average 282.14", async () => {
    const w = await both({ where: { all: [{ field: "region", op: "in", value: ["North", "north"] }, { field: "status", op: "eq", value: "paid" }] }, sum: "amount" });
    expect(w).toMatchObject({ count: 9, sum: { total: 1974.98, average: 282.14, values: 7, skipped: 2 } });
  });

  it("refunded, any region: 5 rows, 713.48", async () => {
    const w = await both({ where: { field: "status", op: "eq", value: "refunded" }, sum: "amount" });
    expect(w).toMatchObject({ count: 5, sum: { total: 713.48, values: 5, skipped: 0 } });
  });
});

describe("profile a Parquet or JSON file with topValues (support_tickets)", () => {
  // Parquet with INTEGER and DATE columns, JSON with numeric ticket IDs.
  for (const f of ["formats/support_tickets.parquet", "formats/support_tickets.json", "support_tickets.csv"]) {
    it(`${f}: 20 rows, 7 columns, 1 blank priority, top values, emails withheld`, async () => {
      const p = await profileTable(at(f), {}, { topValues: 5 });
      expect([p.rows, p.columns]).toEqual([20, 7]);
      expect(p.blanks.priority).toBe(1);
      const v = p.values!;
      expect(v.status.top).toEqual([{ value: "closed", rows: 12 }, { value: "open", rows: 6 }, { value: "pending", rows: 2 }]);
      expect(v.channel).toMatchObject({ distinct: 4, onlyOnce: 1, top: [{ value: "chat", rows: 8 }, { value: "email", rows: 8 }, { value: "phone", rows: 3 }] });
      expect(v.category).toMatchObject({ distinct: 5, onlyOnce: 1, top: [{ value: "billing", rows: 8 }, { value: "delivery", rows: 4 }, { value: "login", rows: 4 }, { value: "refund", rows: 3 }] });
      expect(v.priority.top).toEqual([{ value: "low", rows: 7 }, { value: "medium", rows: 7 }, { value: "high", rows: 5 }]);
      expect(v.ticket_id).toMatchObject({ distinct: 20, onlyOnce: 20, top: [] });
      expect(v.opened.top[0]).toEqual({ value: "2026-11-02", rows: 2 });
      expect(v.customer_email).toMatchObject({ distinct: 18, onlyOnce: 16, top: [] });
      expect(v.customer_email.withheld).toBeTruthy();
    });
  }

  it("the DuckDB engine reads the Parquet file the same way", async () => {
    const mem = await profileTable(at("formats/support_tickets.parquet"), {}, { topValues: 5 });
    const duck = await duckProfile({ type: "file", path: at("formats/support_tickets.parquet") }, {}, { topValues: 5 });
    expect(duck.values).toEqual(mem.values);
    expect(duck.blanks).toEqual(mem.blanks);
  });
});

describe("count a database table, read-only (saas_subscriptions in a DuckDB file)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-guides-formats-"));
  const dbFile = join(dir, "billing.duckdb");
  beforeAll(async () => {
    // Typed columns, the way a real table holds them.
    await withDuck(async (run) => {
      await run(`ATTACH '${dbFile}' AS b`);
      await run(`CREATE TABLE b.subscriptions AS SELECT * FROM read_csv('${at("saas_subscriptions.csv")}', header = true, columns = {'account_id': 'VARCHAR', 'plan': 'VARCHAR', 'status': 'VARCHAR', 'mrr': 'DECIMAL(10,2)', 'country': 'VARCHAR', 'started': 'DATE'})`);
      await run("DETACH b");
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const src = (): Source => ({ type: "duckdb", path: dbFile, table: "subscriptions" });
  const PRO = { where: { all: [{ field: "status", op: "eq" as const, value: "active" }, { field: "plan", op: "eq" as const, value: "Pro" }] }, sum: "mrr" };

  it("active Pro: 7 of 20 accounts, MRR 594.00 from 6, 1 blank, average 99.00; same as the CSV", async () => {
    const w = (await duckCount(src(), {}, PRO)).where!;
    expect(w).toMatchObject({ count: 7, of: 20, sum: { total: 594, average: 99, values: 6, skipped: 1 } });
    expect(countFile(at("saas_subscriptions.csv"), {}, PRO).where).toEqual(w);
  });

  it("all active: 13 accounts, MRR 1,378.00", async () => {
    const w = (await duckCount(src(), {}, { where: { field: "status", op: "eq", value: "active" }, sum: "mrr" })).where!;
    expect(w).toMatchObject({ count: 13, sum: { total: 1378, average: 114.83, values: 12, skipped: 1 } });
  });

  it("refuses anything but one SELECT, a password in the call, and live databases until allowed", async () => {
    await expect(duckCount({ type: "duckdb", path: dbFile, query: "DELETE FROM subscriptions" })).rejects.toThrow(/SELECT/);
    // A password in the call is refused: with databases off, as off; with them on, as not env:NAME.
    await expect(duckCount({ type: "postgres", connection: "postgres://me:pw@db/billing", table: "x" } as any)).rejects.toThrow(/SIFT_ALLOW_DATABASES=1/);
    process.env.SIFT_ALLOW_DATABASES = "1";
    try {
      await expect(duckCount({ type: "postgres", connection: "postgres://me:pw@db/billing", table: "x" } as any)).rejects.toThrow(/env:NAME/);
    } finally {
      delete process.env.SIFT_ALLOW_DATABASES;
    }
    process.env.SIFT_TEST_BILLING_DB = "postgres://localhost/none";
    const was = process.env.SIFT_ALLOW_DATABASES;
    delete process.env.SIFT_ALLOW_DATABASES;
    try {
      await expect(duckCount({ type: "postgres", connection: "env:SIFT_TEST_BILLING_DB", table: "public.subscriptions" })).rejects.toThrow(/SIFT_ALLOW_DATABASES=1/);
    } finally {
      delete process.env.SIFT_TEST_BILLING_DB;
      if (was !== undefined) process.env.SIFT_ALLOW_DATABASES = was;
    }
  });
});
