// Slice 1: profile. Every number here comes from test-data/ANSWERS.md and must
// not be adjusted to make a test pass. If a number does not match, the code is
// wrong, not the key.
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { loadRules } from "./rules";
import { profileFile } from "./profile";

const CRM = fileURLToPath(new URL("../../test-data/crm_companies.csv", import.meta.url));
const RULES = fileURLToPath(new URL("../../rules.companies.json", import.meta.url));

describe("profile: crm_companies.csv against the answer key", () => {
  const rules = loadRules(RULES);
  const p = profileFile(CRM, rules);

  it("counts rows and columns", () => {
    expect(p.rows).toBe(1200);
    expect(p.columns).toBe(10);
    expect(p.columnNames).toEqual([
      "record_id", "company_name", "customer_id", "owner", "status",
      "email", "phone", "postcode", "created_date", "last_activity_date",
    ]);
  });

  it("counts blanks per column", () => {
    expect(p.blanks.customer_id).toBe(112);
    expect(p.blanks.owner).toBe(45);
    expect(p.blanks.status).toBe(9);
    expect(p.blanks.record_id).toBe(0);
    expect(p.blanks.email).toBe(0);
  });

  it("phone: +44 then 10 digits, no spaces", () => {
    const f = p.formats.phone;
    expect(f.standard).toBe(925);
    expect(f.notStandard).toBe(275);
    expect(f.fixable).toBe(260);
    expect(f.flagOnly).toBe(15);
    expect(f.standard + f.notStandard).toBe(1200);
  });

  it("postcode: capitals, one space before the last three characters", () => {
    expect(p.formats.postcode.notStandard).toBe(140);
    expect(p.formats.postcode.standard).toBe(1060);
  });

  it("company_name: all capitals is not title case", () => {
    expect(p.formats.company_name.notStandard).toBe(80);
  });

  it("hands back the file path and never the rows", () => {
    expect(p.file).toBe(CRM);
    expect(JSON.stringify(p)).not.toContain("Elston Restaurants");
    expect(JSON.stringify(p)).not.toContain("@");
  });
});

describe("profile: no rules file", () => {
  it("still reports rows, columns and blanks", () => {
    const p = profileFile(CRM);
    expect(p.rows).toBe(1200);
    expect(p.blanks.owner).toBe(45);
    expect(Object.keys(p.formats)).toEqual([]);
  });
});
