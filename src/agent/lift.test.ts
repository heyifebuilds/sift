// Hold-out and lift. Numbers from test-data/lift/lift-key.json, worked out in
// plain Python by test-data/lift/answer_key_lift.py, never adjusted here.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { at } from "./answerkey.testutil";
import { measureLift, pickHoldout, type LiftRequest } from "./holdout";

const KEY = JSON.parse(readFileSync(at("lift/lift-key.json"), "utf8"));
const dir = mkdtempSync(join(tmpdir(), "sift-lift-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lift = (over: Partial<LiftRequest> = {}): LiftRequest => ({
  holdout: { file: at("lift/lift_holdout.csv") },
  customers: { file: at("lift/lift_customers.csv"), key: "customer_id", signupDate: "signup_date" },
  orders: { file: at("lift/lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
  sends: { file: at("lift/lift_sends.csv"), key: "customer_id", date: "sent_date" },
  start: "2026-07-01",
  end: "2026-10-01",
  outcome: "ordered",
  ...over,
});

describe("sift_holdout picks the hold-out", () => {
  it("matches the answer key and writes the list the key wrote, byte for byte", () => {
    const r = pickHoldout({ file: at("lift/lift_customers.csv"), key: "customer_id", share: 0.15, seed: "lift-2026-07", outputDir: dir });
    expect(r).toMatchObject({ eligible: KEY.pick.eligible, heldOut: KEY.pick.heldOut, messaged: KEY.pick.messaged, fingerprint: KEY.pick.fingerprint });
    expect(readFileSync(r.holdoutPath, "utf8")).toBe(readFileSync(at("lift/lift_holdout.csv"), "utf8"));
    expect(r.filesWritten).toEqual([r.holdoutPath]);
  });

  it("is repeatable, whatever order the rows come in", () => {
    const lines = readFileSync(at("lift/lift_customers.csv"), "utf8").trim().split("\n");
    const shuffled = join(dir, "shuffled.csv");
    writeFileSync(shuffled, [lines[0], ...lines.slice(1).reverse()].join("\n") + "\n");
    const r = pickHoldout({ file: shuffled, key: "customer_id", share: 0.15, seed: "lift-2026-07", outputDir: dir });
    expect(r.fingerprint).toBe(KEY.pick.fingerprint);
    const other = pickHoldout({ file: shuffled, key: "customer_id", share: 0.15, seed: "another seed", outputDir: dir });
    expect(other.fingerprint).not.toBe(KEY.pick.fingerprint);
  });

  it("tops up with new customers by the same rule, and never moves anyone", () => {
    const r = pickHoldout({
      file: at("lift/lift_customers_dec.csv"), key: "customer_id", share: 0.15, seed: "lift-2026-07",
      existing: at("lift/lift_holdout.csv"), outputDir: dir,
    });
    expect(r).toMatchObject({ eligible: KEY.topUp.eligible, kept: KEY.topUp.kept, added: KEY.topUp.added, heldOut: KEY.topUp.heldOut, fingerprint: KEY.topUp.fingerprint });
    const before = new Set(readFileSync(at("lift/lift_holdout.csv"), "utf8").trim().split("\n").slice(1));
    const after = readFileSync(r.holdoutPath, "utf8").trim().split("\n").slice(1);
    expect([...before].every((id) => after.includes(id))).toBe(true);
  });

  it("refuses a top-up made with a different seed or share", () => {
    expect(() => pickHoldout({
      file: at("lift/lift_customers_dec.csv"), key: "customer_id", share: 0.15, seed: "a different seed",
      existing: at("lift/lift_holdout.csv"), outputDir: dir,
    })).toThrow(/different seed or share/);
  });

  it("needs a seed and a sensible share", () => {
    const base = { file: at("lift/lift_customers.csv"), key: "customer_id", outputDir: dir };
    expect(() => pickHoldout({ ...base, share: 0.15, seed: "" })).toThrow(/seed/);
    expect(() => pickHoldout({ ...base, share: 0.8, seed: "x" })).toThrow(/share/);
    expect(() => pickHoldout({ ...base, share: 0, seed: "x" })).toThrow(/share/);
  });
});

describe("sift_lift reads lift against the hold-out", () => {
  const L = KEY.lift;

  it("splits the customers as the key does, and counts what it left out", () => {
    const r = measureLift(lift());
    expect(r.groups).toEqual({ messaged: L.messaged, holdout: L.holdout });
    expect(r.beforeStart).toBe(L.beforeStart);
    expect(r.skipped).toMatchObject({
      ordersUnknownCustomer: L.skipped.unknownCustomer, ordersBadDate: L.skipped.badDate, ordersBadValue: L.skipped.badValue,
      signedUpOnOrAfterStart: L.signedUpAfterStart,
    });
    expect(r.holdoutFingerprint).toBe(KEY.pick.fingerprint);
  });

  for (const outcome of ["ordered", "revenue", "orders"] as const) {
    it(`${outcome}: both groups, the lift and its range, in the window and before it`, () => {
      const r = measureLift(lift({ outcome }));
      expect(r.in).toEqual(L[outcome].in);
      expect(r.before).toEqual(L[outcome].before);
    });
  }

  it("says a lift clear of zero plainly, and how much it adds up to", () => {
    const r = measureLift(lift());
    expect(r.verdict).toBe("higher");
    expect(r.words).toBe("Messaged customers ordered at 37.7%, the hold-out at 28.9%: 8.7 points higher (range 4.6 to 12.6), clear of zero.");
    expect(r.beforeAlike).toBe(true);
    expect(r.extra).toEqual({
      value: Math.round(L.ordered.in.lift * L.messaged),
      low: Math.round(L.ordered.in.low * L.messaged),
      high: Math.round(L.ordered.in.high * L.messaged),
    });
  });

  it("says when it can't be told apart from no lift", () => {
    // Before the start nothing was sent, so the two groups should look alike.
    const r = measureLift(lift({ start: L.beforeStart, end: "2026-07-01" }));
    expect(r.verdict).toBe("no clear difference");
    expect(r.words).toMatch(/can't be told apart from no lift\.$/);
  });

  it("revenue is in money, with two decimals", () => {
    const r = measureLift(lift({ outcome: "revenue" }));
    expect(r.words).toBe("Revenue per customer was 75.26 messaged and 53.06 held out: 22.20 higher (range 13.31 to 31.09), clear of zero.");
  });

  it("counts held-out customers who were messaged anyway, and keeps them in the hold-out", () => {
    const r = measureLift(lift());
    expect(r.leaks).toEqual({ holdoutMessaged: L.leaked, messagedReached: L.messagedReached });
    expect(r.warnings.some((w) => w.includes(`${L.leaked} held-out customers got a message`))).toBe(true);
    expect(r.groups.holdout).toBe(L.holdout);
  });

  it("too few in a group gives no range", () => {
    const tiny = join(dir, "tiny_holdout.csv");
    writeFileSync(tiny, "customer_id\n" + readFileSync(at("lift/lift_holdout.csv"), "utf8").trim().split("\n").slice(1, 21).join("\n") + "\n");
    const r = measureLift(lift({ holdout: { file: tiny } }));
    expect(r.verdict).toBe("too few");
    expect(r.in.low).toBeNull();
    expect(r.words).toMatch(/too few/);
  });

  it("refuses a window that isn't one", () => {
    expect(() => measureLift(lift({ end: "2026-07-01" }))).toThrow(/before end/);
    expect(() => measureLift(lift({ start: "July" }))).toThrow(/ISO date/);
  });

  it("adds each read to a history only once", () => {
    const history = join(dir, "lift-history.jsonl");
    const first = measureLift(lift({ history, label: "H-001" }));
    expect(first.history).toMatchObject({ recorded: true });
    const again = measureLift(lift({ history, label: "H-001" }));
    expect(again.history).toMatchObject({ recorded: false });
    measureLift(lift({ history, label: "H-001", outcome: "revenue" }));
    const lines = readFileSync(history, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.outcome)).toEqual(["ordered", "revenue"]);
    expect(lines[0]).toMatchObject({ label: "H-001", start: "2026-07-01", end: "2026-10-01", verdict: "higher", holdout_fingerprint: KEY.pick.fingerprint });
    expect(JSON.stringify(lines)).not.toMatch(/CUS-L/); // counts only, never IDs
  });

  it("never writes next to the inputs unless asked", () => {
    const copy = join(dir, "orders_copy.csv");
    copyFileSync(at("lift/lift_orders.csv"), copy);
    const r = measureLift(lift({ orders: { file: copy, key: "customer_id", date: "order_date", value: "value" } }));
    expect(r.history).toBeNull();
  });
});

describe("found by the end-to-end run", () => {
  it("sift_holdout warns about blank and repeated IDs", () => {
    const r = pickHoldout({ file: at("lift/lift_customers.csv"), key: "customer_id", share: 0.15, seed: "lift-2026-07", outputDir: dir });
    expect(r.warnings).toContain("1 row(s) have no customer ID, so they can't be placed in either group.");
    expect(r.warnings).toContain("1 row(s) repeat a customer ID already in the file. Each customer is placed once.");
  });

  it("held-out customers who signed up after the start are counted apart, not as missing", () => {
    const r = measureLift(lift({
      holdout: { file: at("lift/lift_holdout_dec.csv") },
      customers: { file: at("lift/lift_customers_dec.csv"), key: "customer_id", signupDate: "signup_date" },
    }));
    expect(r.skipped).toMatchObject({ holdoutSignedUpOnOrAfterStart: KEY.topUp.added, holdoutNotInCustomers: 0 });
    expect(r.warnings.some((w) => w.includes("aren't in the customers file"))).toBe(false);
    expect(r.groups).toEqual({ messaged: KEY.lift.messaged, holdout: KEY.lift.holdout });
  });

  it("the history keeps the read's warnings", () => {
    const history = join(dir, "lift-history-warnings.jsonl");
    measureLift(lift({ history, label: "H-001" }));
    const line = JSON.parse(readFileSync(history, "utf8").trim());
    expect(line.warnings.some((w: string) => w.includes("7 held-out customers got a message"))).toBe(true);
  });
});
