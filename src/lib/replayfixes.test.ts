// Replays of real usage (anonymous analytics, Sep to Nov 2026: counts only,
// never file contents, so every file here is made up) turned up "safe" fixes
// that changed data wrongly. Each case here is one of them.
import { describe, expect, it } from "vitest";
import { autoMap } from "./mapping";
import { applyOps } from "./fixes";
import { profileDataset } from "./profile";
import { suggestFixesDeep } from "./suggest";
import type { Dataset } from "./types";

const ds = (columns: string[], rows: string[][]): Dataset => ({ columns, rows });
const suggest = (d: Dataset) => suggestFixesDeep(d, profileDataset(d));

describe("replay: safe fixes that changed data wrongly", () => {
  it("a State column of CA is never turned into Canada", () => {
    const d = ds(["City", "State", "Zip"], Array.from({ length: 6 }, () => ["San Francisco", "CA", "94105"]));
    expect(suggest(d).some((s) => /country/i.test(s.title))).toBe(false);
  });
  it("casing outside a name column is opt-in, and never touches websites", () => {
    const d = ds(["City", "Notes", "Website", "First Name"], [
      ["NYC", "call back", "Acme.com", "ADA"],
      ["nyc", "VIP", "acme.com", "BEN"],
      ["Leeds", "TBD", "globex.com", "CY"],
    ]);
    const s = suggest(d);
    const casing = s.filter((x) => /casing/i.test(x.title));
    for (const c of casing) {
      if (/First Name/.test(c.title)) expect(c.optIn).toBeFalsy();
      else expect(c.optIn).toBe(true);
    }
    expect(casing.some((c) => /Website/.test(c.title))).toBe(false);
  });
  it("€12,50 (a decimal comma) is not converted to 1250", () => {
    const d = ds(["Price"], [["$1,234.50"], ["€12,50"], ["$10.00"], ["$3.00"]]);
    const fix = suggest(d).find((s) => s.op.type === "strip_currency");
    if (fix) {
      const out = applyOps(d, [fix.op]).dataset.rows.map((r) => r[0]);
      expect(out).not.toContain("1250");
      expect(out[1]).toBe("€12,50");
    }
  });
  it("the date fix keeps a time of day", () => {
    const d = ds(["Create Date"], [["2023-02-02 10:01"], ["03/02/2023"], ["2023-02-04"], ["25/02/2023"]]);
    const fix = suggest(d).find((s) => s.op.type === "normalize_dates");
    expect(fix).toBeTruthy();
    const out = applyOps(d, [fix!.op]).dataset.rows.map((r) => r[0]);
    expect(out[0]).toBe("2023-02-02 10:01");
    expect(out[1]).toBe("2023-02-03");
  });
  it("merge duplicates by email never merges cut-off or invalid emails", () => {
    const d = ds(["Name", "Email"], [
      ["James Brown", "james..."],
      ["James Walker", "james..."],
      ["Ada Lovelace", "ada@example.com"],
      ["Ada L", "ADA@example.com"],
      ["Connor Green", "connor@..."],
      ["Connor Hill", "connor@..."],
      ["Bea Ray", "bea@example.com"],
      ["Cy Ode", "cy@example.com"],
    ]);
    const fix = suggest(d).find((s) => s.op.type === "dedupe_by_key");
    expect(fix).toBeTruthy();
    const kept = applyOps(d, [fix!.op]).dataset.rows.map((r) => r[0]);
    expect(kept).toEqual(["James Brown", "James Walker", "Ada Lovelace", "Connor Green", "Connor Hill", "Bea Ray", "Cy Ode"]);
  });
});

describe("replay: mapping a full name", () => {
  it("'name' is never mapped to Last name; Zip maps to Salesforce's Mailing Zip/Postal Code", () => {
    const m = autoMap(["name", "email", "Zip"], ["First Name", "Last Name", "Email", "Mailing Zip/Postal Code"]);
    const by = Object.fromEntries(m.map((x) => [x.targetName, x.sourceIndex]));
    expect(by["Last Name"]).toBeNull();
    expect(by["First Name"]).toBeNull();
    expect(by["Email"]).toBe(1);
    expect(by["Mailing Zip/Postal Code"]).toBe(2);
  });
});

describe("re-check: a full name never vanishes quietly", () => {
  it("HubSpot with a 'name' column and no first/last mapped warns, and is not 'import ready'", async () => {
    const { CRM_PRESETS } = await import("./crmPresets");
    const { buildTargetSchema, checkReadiness } = await import("./readiness");
    const p = CRM_PRESETS.find((x) => x.id === "hubspot-contacts")!;
    const src = ds(["name", "email"], [["Olivia Smith", "olivia@example.com"], ["Ben Ode", "ben@example.com"]]);
    const map = p.columns.map((c) => (c === "Email" ? 1 : null));
    const r = checkReadiness(src, buildTargetSchema(null, p.columns), map, false);
    expect(r.warnings).toBe(1);
    expect(r.issues[0]).toMatchObject({ kind: "unmapped_name", targetName: "First name, Last name" });
  });
  it("merging near-duplicate values is opt-in", () => {
    const d = ds(["Status"], [["Prospect"], ["PROSPECT"], ["PROSPECT"], ["prospect."], ["Lead"], ["Lead"]]);
    const fix = suggest(d).find((s) => s.op.type === "cluster_values");
    if (fix) expect(fix.optIn).toBe(true);
  });
});
