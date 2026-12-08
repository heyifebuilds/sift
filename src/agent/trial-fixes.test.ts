// Two ways a check could mislead without a word, found in a real-world trial:
// a rules setting Sift didn't know was skipped, so the check it asked for
// never ran; and a history compared against a half-built earlier file. All
// data here is made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRules } from "./rulescheck";
import { bigMoves, checkSource } from "./check";

const dir = mkdtempSync(join(tmpdir(), "sift-trial-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("rules settings Sift doesn't know are refused", () => {
  it("refuses an invented allowed-values setting and says how to write it", () => {
    const rules = { allowed_values: { box: ["A", "B"], state: ["live", "paused"] } };
    expect(() => checkRules(rules)).toThrow(/doesn't know: "allowed_values"/);
    expect(() => checkRules(rules)).toThrow(/"op": "in"/);
    expect(() => checkRules(rules)).toThrow(/would never run/);
  });

  it("names every unknown setting at once", () => {
    expect(() => checkRules({ allowed_values: {}, required: ["email"] })).toThrow(/"allowed_values", "required"/);
  });

  it("points required-style names at key_fields", () => {
    expect(() => checkRules({ required_fields: ["email"] })).toThrow(/use key_fields/);
  });

  it("refuses a comment setting and says where a note goes", () => {
    expect(() => checkRules({ _comment: "morning feed" })).toThrow(/row rule's note/);
  });

  it("refuses a misspelt guardrail, which would leave rows unprotected", () => {
    expect(() => checkRules({ guardrails: { never_delete_row: true } })).toThrow(/rules\.guardrails has a setting Sift doesn't know: "never_delete_row"/);
  });

  it("refuses an unknown limits group", () => {
    expect(() => checkRules({ limits: { blank: { email: 0.1 } } })).toThrow(/rules\.limits has a setting Sift doesn't know: "blank"/);
  });

  it("refuses an unknown key inside duplicates, after the match_on hint", () => {
    expect(() => checkRules({ duplicates: { match_on: ["email"], ignore_case: true } })).toThrow(/rules\.duplicates has a setting Sift doesn't know: "ignore_case"/);
    expect(() => checkRules({ duplicates: { fields: ["email"] } })).toThrow(/with match_on, not fields/);
  });

  it("still takes every setting Sift knows", () => {
    const rules = {
      record_type: "stores", keep_capitals: ["UK"], as_of: "2026-12-01", row_id_field: "id", customer_id_field: "id",
      key_fields: ["store"], allowed_stages: ["open", "closed"], duplicates: { match_on: ["store"], normalise: ["trim"], action: "flag" },
      formats: {}, hands_off: ["id"], value_maps: {}, date_order: "day_first", mappings: {}, definitions: {}, row_rules: [],
      limits: { duplicates: 0, missing: {}, invalid: {}, not_standard: {}, row_rules: {} },
      guardrails: { never_delete_rows: true, never_edit_hands_off_fields: true, stop_if_share_of_rows_changed_over: 0.2, report_only_on_first_run: true },
    };
    expect(() => checkRules(rules)).not.toThrow();
  });

  it("the row rule the hint suggests checks allowed values on any column", async () => {
    const file = join(dir, "stores.csv");
    writeFileSync(file, "store,box\nLeeds,A\nYork,B\nHull,C\nBath,A\n");
    const rules = checkRules({ row_rules: [{ name: "box allowed", must: { field: "box", op: "in", value: ["A", "B"] } }] });
    const r = await checkSource({ file }, rules);
    expect(r.status).toBe("fail");
    expect(r.limits.find((l) => l.name === "rule.box allowed")?.count).toBe(1);
  });
});

describe("a big swing since the last run is called out", () => {
  it("flags a count that grew by half or more", () => {
    const w = bigMoves([{ name: "rule.activated", before: 250, after: 378 }], "2026-12-02T08:00:00Z");
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/rule\.activated went from 250 to 378 \(\+51\.2%\)/);
    expect(w[0]).toMatch(/partial or wrong version/);
  });

  it("flags rows moving by a fifth or more, either way", () => {
    expect(bigMoves([{ name: "rows", before: 1000, after: 790 }], "t")[0]).toMatch(/rows went from 1000 to 790 \(-21\.0%\)/);
    expect(bigMoves([{ name: "rows", before: 1000, after: 1100 }], "t")).toEqual([]);
  });

  it("leaves small or ordinary moves alone", () => {
    expect(bigMoves([{ name: "missing.email", before: 4, after: 9 }], "t")).toEqual([]);
    expect(bigMoves([{ name: "rule.open", before: 377, after: 382 }], "t")).toEqual([]);
  });

  it("flags a count that appears from none", () => {
    expect(bigMoves([{ name: "duplicates", before: 0, after: 12 }], "t")[0]).toMatch(/from 0 to 12 \(from none\)/);
  });

  it("a check against a half-built earlier file says so, and still passes", async () => {
    const file = join(dir, "feed.csv");
    const history = join(dir, "feed-runs.jsonl");
    const rowsOf = (n: number) => "store,state\n" + Array.from({ length: n }, (_, i) => `S${i},live`).join("\n") + "\n";
    const rules = checkRules({ row_rules: [{ name: "state live", must: { field: "state", op: "eq", value: "live" } }] });
    writeFileSync(file, rowsOf(40));
    await checkSource({ file, history }, rules);
    writeFileSync(file, rowsOf(100));
    const r = await checkSource({ file, history }, rules);
    expect(r.status).toBe("pass");
    expect(r.sincePrevious?.changes).toContainEqual({ name: "rows", before: 40, after: 100 });
    expect(r.warnings.some((w) => /^history: rows went from 40 to 100/.test(w))).toBe(true);
  });
});
