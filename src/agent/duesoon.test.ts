// due_within_days: the forward-looking date condition (renewals due soon).
// renewals_due.csv is small enough to check by eye; "today" is 2026-11-01.
// 0 to 30 days after as_of: M-01 (on the day), M-07 (+10), M-02 (+30) = 3,
// fees 480 + 120 + 240 = 840. M-03 (+31) and M-04 (yesterday) are out,
// M-05 is blank and M-06 ("soon") is not a date. Both engines.
import { describe, expect, it } from "vitest";
import { countFile } from "./count";
import { duckCount } from "./duck";
import { matchFiles } from "./match";
import { at } from "./answerkey.testutil";

const FILE = at("renewals_due.csv");
const DUE = { field: "renewal_date", op: "due_within_days" as const, value: 30 };

async function both(where: any, sum?: string) {
  const req = { where, asOf: "2026-11-01", ...(sum ? { sum } : {}) };
  const mem = countFile(FILE, {}, req).where!;
  const duck = (await duckCount({ type: "file", path: FILE }, {}, req)).where!;
  expect(duck.count).toBe(mem.count);
  expect(duck.sum).toEqual(mem.sum);
  return mem;
}

describe("due_within_days", () => {
  it("3 renewals due in the next 30 days, as_of day included, worth 840", async () => {
    const r = await both(DUE, "annual_fee");
    expect(r).toMatchObject({ count: 3, of: 8, sum: { total: 840 } });
  });

  it("a date already past is not due; day 31 is not within 30", async () => {
    expect((await both({ field: "renewal_date", op: "due_within_days", value: 0 })).count).toBe(1);
    expect((await both({ field: "renewal_date", op: "due_within_days", value: 31 })).count).toBe(4);
  });

  it("does not change the look-back ops: within_days 30 finds only the two dates on or before as_of", async () => {
    expect((await both({ field: "renewal_date", op: "within_days", value: 30 })).count).toBe(2);
  });

  it("needs asOf, like every date check", () => {
    expect(() => countFile(FILE, {}, { where: DUE })).toThrow(/asOf/);
  });

  it("works across a join too", () => {
    const m = matchFiles({
      left: { file: FILE, key: "member_id" }, right: { file: FILE, key: "member_id" }, asOf: "2026-11-01",
      checks: [{ name: "due", rows: "left", where: { field: "left.renewal_date", op: "due_within_days", value: 30 } }],
    });
    expect(m.checks[0].count).toBe(3);
  });
});
