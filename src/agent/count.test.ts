// Slice 2: count. Numbers come from test-data/ANSWERS.md and are not adjusted.
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadRules } from "./rules";
import { countFile } from "./count";

const CRM = fileURLToPath(new URL("../../test-data/crm_companies.csv", import.meta.url));
const RULES = fileURLToPath(new URL("../../rules.companies.json", import.meta.url));
const rules = loadRules(RULES);

describe("count: duplicates on email", () => {
  it("27 duplicate rows comparing email exactly", () => {
    const c = countFile(CRM, rules, { duplicates: { fields: ["email"], normalise: [] } });
    expect(c.duplicates?.exact.duplicateRows).toBe(27);
    expect(c.duplicates?.normalised).toBeNull();
  });

  it("37 duplicate rows once email is trimmed and lowercased, 10 more than exact", () => {
    const c = countFile(CRM, rules, {
      duplicates: { fields: ["email"], normalise: ["trim", "lowercase"] },
    });
    expect(c.duplicates?.exact.duplicateRows).toBe(27);
    expect(c.duplicates?.normalised?.duplicateRows).toBe(37);
    expect(c.duplicates!.normalised!.duplicateRows - c.duplicates!.exact.duplicateRows).toBe(10);
  });

  it("defaults to the rules file's duplicate settings", () => {
    const c = countFile(CRM, rules);
    expect(c.duplicates?.fields).toEqual(["email"]);
    expect(c.duplicates?.normalise).toEqual(["trim", "lowercase"]);
    expect(c.duplicates?.exact.duplicateRows).toBe(27);
    expect(c.duplicates?.normalised?.duplicateRows).toBe(37);
  });

  it("a duplicate is a row whose value already appeared on an earlier row", () => {
    const c = countFile(CRM, rules);
    // 1,200 rows minus 37 repeats leaves the number of distinct normalised emails.
    expect(c.duplicates?.normalised?.distinctValues).toBe(1200 - 37);
    expect(c.duplicates?.exact.distinctValues).toBe(1200 - 27);
  });
});

describe("count: missing key fields", () => {
  it("blank customer_id 112, owner 45, status 9, email 0", () => {
    const c = countFile(CRM, rules);
    expect(c.missing).toEqual({ customer_id: 112, owner: 45, status: 9, email: 0 });
  });
});

describe("count: invalid values against an allowed list", () => {
  it("9 status values not in Trial, Paying, Paused or Cancelled", () => {
    const c = countFile(CRM, rules);
    const status = c.invalid.status;
    expect(status.allowed).toEqual(["Trial", "Paying", "Paused", "Cancelled"]);
    expect(status.invalid).toBe(9);
    // Blanks are counted under missing, not here, so the two never double up.
    expect(status.blank).toBe(9);
    expect(status.invalid + status.blank + status.valid).toBe(1200);
    expect(status.values.reduce((n, v) => n + v.count, 0)).toBe(9);
  });

  it("accepts an explicit allowed list for any field", () => {
    const c = countFile(CRM, rules, {
      invalid: [{ field: "owner", allowed: ["Pat Nolan", "Alex Reed", "Chris Doyle", "Sam Carter", "Jo Malik"] }],
    });
    expect(c.invalid.owner.invalid).toBe(0);
    expect(c.invalid.owner.blank).toBe(45);
  });
});

describe("count: safety", () => {
  it("hands back counts and the file path, never rows or emails", () => {
    const c = countFile(CRM, rules);
    const text = JSON.stringify(c);
    expect(c.file).toBe(CRM);
    expect(c.rows).toBe(1200);
    expect(text).not.toContain("@");
    expect(text).not.toContain("CRM-1");
  });

  it("names a field the file does not have instead of guessing", () => {
    expect(() => countFile(CRM, rules, { duplicates: { fields: ["e-mail"] } })).toThrow(/e-mail/);
    expect(() => countFile(CRM, rules, { missing: ["Owner Name"] })).toThrow(/Owner Name/);
  });
});
