// Counts with conditions on one file (sift_count where and sum). Numbers on
// the answer-key files come from test-data/ANSWERS.md, worked out separately
// with Python's csv module, and are not adjusted. Both engines must agree.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRules } from "./rules";
import { countFile, countTable, type CountRequest, type CountResult } from "./count";
import { duckCount, type Source } from "./duck";
import { at, RULES_PATH } from "./answerkey.testutil";

const rules = loadRules(RULES_PATH);
const CRM = at("crm_companies.csv");
const PRODUCT = at("product_accounts.csv");

const dir = mkdtempSync(join(tmpdir(), "sift-where-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A small file with the awkward cases: money with commas and a pound sign,
// text in a number column, a blank, an unreadable date.
const SMALL = join(dir, "small.csv");
writeFileSync(SMALL, [
  "id,price,when,status",
  "1,10.50,2026-10-30,open",
  '2,"1,200",not a date,closed',
  "3,,2026-01-01,open",
  "4,abc,,open",
  "5,£5.25,2026-04-03,closed",
  "",
].join("\n"));

/** Run a request on both engines and require the same answer. */
async function both(file: string, request: CountRequest, r = rules): Promise<NonNullable<CountResult["where"]>> {
  const mem = countFile(file, r, request);
  const src: Source = { type: "file", path: file };
  const duck = await duckCount(src, r, request);
  expect(duck.where).toEqual(mem.where);
  return mem.where!;
}

describe("where on the CRM file", () => {
  it("534 of 1,200 rows are Paying, 44.5%", async () => {
    const w = await both(CRM, { where: { field: "status", op: "eq", value: "Paying" } });
    expect(w.count).toBe(534);
    expect(w.of).toBe(1200);
    expect(w.share).toBe(0.445);
    expect(w.sharePct).toBe("44.5%");
    expect(w.warnings).toEqual([]);
  });

  it("353 Paying rows with no activity for more than 90 days before as_of", async () => {
    const w = await both(CRM, {
      where: { all: [
        { field: "status", op: "eq", value: "Paying" },
        { field: "last_activity_date", op: "older_than_days", value: 90 },
      ] },
    });
    expect(w.count).toBe(353);
    expect(w.asOf).toBe("2026-11-01");
  });

  it("370 rows are Paused or Cancelled, or have no owner", async () => {
    const w = await both(CRM, {
      where: { any: [
        { field: "status", op: "in", value: ["Paused", "Cancelled"] },
        { field: "owner", op: "blank" },
      ] },
    });
    expect(w.count).toBe(370);
  });

  it("not flips it: 666 rows are not Paying", async () => {
    const w = await both(CRM, { where: { not: { field: "status", op: "eq", value: "Paying" } } });
    expect(w.count).toBe(666);
  });

  it("leaves the usual counts as they were", () => {
    const plain = countFile(CRM, rules);
    const withWhere = countFile(CRM, rules, { where: { field: "status", op: "eq", value: "Paying" } });
    const { where, ...rest } = withWhere;
    expect(where).toBeDefined();
    expect(rest).toEqual(plain);
    expect("where" in plain).toBe(false);
  });
});

describe("where and sum on the product file", () => {
  it("860 accounts have ordered, worth 5,702,327.58, average 6,630.61", async () => {
    const w = await both(PRODUCT, { where: { field: "order_count", op: "gt", value: 0 }, sum: "total_value" }, {});
    expect(w.count).toBe(860);
    expect(w.of).toBe(1150);
    expect(w.sum).toEqual({ field: "total_value", total: 5702327.58, average: 6630.61, values: 860, skipped: 0 });
  });

  it("sum with no where adds every row", async () => {
    const w = await both(PRODUCT, { sum: "total_value" }, {});
    expect(w.condition).toBeNull();
    expect(w.count).toBe(1150);
    expect(w.sum?.total).toBe(5702327.58);
  });

  it("184 accounts placed a first order within 30 days of signing up", async () => {
    const w = await both(PRODUCT, {
      where: { days_between: ["signup_date", "first_order_date"], op: "lte", value: 30 },
    }, {});
    expect(w.count).toBe(184);
  });

  it("Parquet gives the same answer as the CSV", async () => {
    const req: CountRequest = { where: { field: "order_count", op: "gt", value: 0 }, sum: "total_value" };
    const csv = countFile(PRODUCT, {}, req).where;
    const pq = (await countTable(at("formats/product_accounts.parquet"), {}, req)).where;
    expect(pq).toEqual(csv);
  });
});

describe("where on awkward values", () => {
  it("numbers with commas and a pound sign count, as in a sum; text is said", async () => {
    const w = await both(SMALL, { where: { field: "price", op: "gt", value: 5 } }, {});
    expect(w.count).toBe(3); // 10.50, 1,200 and £5.25
    expect(w.warnings).toEqual([expect.stringMatching(/^price: 1 value\(s\) are not numbers Sift can read/)]); // abc
  });

  it("sum skips blanks and text, never counts them as 0", async () => {
    const w = await both(SMALL, { sum: "price" }, {});
    expect(w.sum).toEqual({ field: "price", total: 1215.75, average: 405.25, values: 3, skipped: 2 });
    expect(w.warnings.join(" ")).toMatch(/2 value\(s\) in price were blank or not numbers/);
  });

  it("an unreadable date is not met, and is reported", async () => {
    const w = await both(SMALL, { where: { field: "when", op: "within_days", value: 7 }, asOf: "2026-11-01" }, {});
    expect(w.count).toBe(1);
    expect(w.warnings).toEqual([
      "when: 1 value(s) are not readable dates, so a date condition on them counts as not met.",
      'when: 1 value(s) are blank. A blank date never passes a date test itself, so those rows are left out of a plain date test and counted under a "not". To decide them on purpose, use { "field": "when", "op": "blank" } or "not_blank".',
    ]);
  });

  it("all and not_blank combine", async () => {
    const w = await both(SMALL, {
      where: { all: [{ field: "status", op: "eq", value: "open" }, { field: "when", op: "not_blank" }] },
    }, {});
    expect(w.count).toBe(2);
    expect(w.share).toBe(0.4);
  });
});

describe("where: safety", () => {
  it("hands back counts, never rows", async () => {
    const w = await both(CRM, { where: { field: "email", op: "not_blank" } });
    expect(JSON.stringify(w)).not.toMatch(/@|CRM-1/);
  });

  it("names a column the file does not have instead of guessing", () => {
    expect(() => countFile(CRM, rules, { where: { field: "statuses", op: "eq", value: "Paying" } }))
      .toThrow(/no column called statuses/);
    expect(() => countFile(CRM, rules, { where: { field: "status", op: "eq", value: "x" }, sum: "revenue" }))
      .toThrow(/no column called revenue/);
    expect(() => countFile(CRM, rules, { where: { days_between: ["created_date", "closed"], op: "lte", value: 3 } }))
      .toThrow(/no column called closed/);
  });

  it("rejects matched, which needs two files", async () => {
    expect(() => countFile(CRM, rules, { where: { matched: true } })).toThrow(/sift_match/);
    await expect(duckCount({ type: "file", path: CRM }, rules, { where: { matched: true } })).rejects.toThrow(/sift_match/);
  });

  it("rejects a bad op or a missing value", () => {
    expect(() => countFile(CRM, rules, { where: { field: "status", op: "like" as never, value: "A" } })).toThrow(/op must be one of/);
    expect(() => countFile(CRM, rules, { where: { field: "status", op: "eq" } })).toThrow(/value is required/);
  });

  it("a date condition with no as_of fails rather than using the clock", () => {
    expect(() => countFile(SMALL, {}, { where: { field: "when", op: "within_days", value: 7 } }))
      .toThrow(/never uses the clock/);
  });

  it("the same request gives the same answer every time", () => {
    const req: CountRequest = { where: { field: "status", op: "eq", value: "Paying" } };
    expect(countFile(CRM, rules, req)).toEqual(countFile(CRM, rules, req));
  });
});
