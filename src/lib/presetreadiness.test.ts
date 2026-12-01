// CRM presets enforce their required fields; email columns warn on repeats and
// stray spaces. Small files, answers by eye.
import { describe, expect, it } from "vitest";
import { CRM_PRESETS } from "./crmPresets";
import { buildTargetSchema, checkReadiness } from "./readiness";
import type { Dataset } from "./types";

const preset = (id: string) => CRM_PRESETS.find((p) => p.id === id)!;
const ds = (columns: string[], rows: string[][]): Dataset => ({ columns, rows } as Dataset);

describe("CRM preset required fields", () => {
  it("Salesforce Contacts with nothing mapped to Last Name is blocked, not ready", () => {
    const p = preset("salesforce-contacts");
    const src = ds(["Company", "City", "Title"], [["Acme", "Leeds", "CEO"], ["Beta", "York", "CTO"]]);
    const map = p.columns.map((c) => (c === "Title" ? 2 : null));
    const r = checkReadiness(src, buildTargetSchema(null, p.columns), map, false);
    expect(r.ready).toBe(false);
    expect(r.issues).toContainEqual(expect.objectContaining({ targetName: "Last Name", kind: "required", blocker: true, count: 2 }));
  });

  it("Salesforce Leads: 1 of 3 rows has no Company", () => {
    const p = preset("salesforce-leads");
    const src = ds(["last", "company"], [["Test", "Acme"], ["Test", ""], ["Test", "Beta"]]);
    const map = p.columns.map((c) => (c === "Last Name" ? 0 : c === "Company" ? 1 : null));
    const r = checkReadiness(src, buildTargetSchema(null, p.columns), map, false);
    expect(r.issues).toEqual([expect.objectContaining({ targetName: "Company", kind: "required", count: 1, blocker: true })]);
  });

  it("HubSpot: a row with no first name, last name or email is blocked; one of them is enough", () => {
    const p = preset("hubspot-contacts");
    const src = ds(["first", "email", "phone"], [["Ada", "", "1"], ["", "b@example.com", "2"], ["", "", "3"]]);
    const map = p.columns.map((c) => (c === "First name" ? 0 : c === "Email" ? 1 : c === "Phone number" ? 2 : null));
    const r = checkReadiness(src, buildTargetSchema(null, p.columns), map, false);
    expect(r.blockers).toBe(1);
    expect(r.issues[0]).toMatchObject({ kind: "required", count: 1, targetName: "First name, Last name, Email" });
  });

  it("every preset names required fields that are among its own columns", () => {
    for (const p of CRM_PRESETS) {
      for (const c of [...p.required, ...(p.oneOf ?? [])]) expect(p.columns).toContain(c);
      expect(p.required.length + (p.oneOf?.length ?? 0)).toBeGreaterThan(0);
    }
  });

  it("a custom header-only template still requires nothing", () => {
    const schema = buildTargetSchema(null, ["Guest", "Email"]);
    expect(schema.every((c) => !c.required)).toBe(true);
  });
});

describe("email columns: repeats and stray spaces are warnings", () => {
  it("Mailchimp: 4 rows, 1 repeat ignoring case and spaces, 1 value with spaces", () => {
    const p = preset("mailchimp-audience");
    const src = ds(["email"], [["ada@example.com"], [" ADA@example.com "], ["ben@example.com"], ["cy@example.com"]]);
    const map = p.columns.map((c) => (c === "Email Address" ? 0 : null));
    const r = checkReadiness(src, buildTargetSchema(null, p.columns), map, false);
    expect(r.ready).toBe(true);
    expect(r.warnings).toBe(2);
    expect(r.issues).toContainEqual(expect.objectContaining({ kind: "duplicate", count: 1 }));
    expect(r.issues).toContainEqual(expect.objectContaining({ kind: "spacing", count: 1 }));
  });
});

describe("auto-map only maps what can't be doubted", () => {
  const allowed = ["Lead", "Customer", "Subscriber", "Active"];
  it("never flips a meaning", async () => {
    const { buildEnumFixMapping } = await import("./readiness");
    expect(buildEnumFixMapping(["Unsubscribed", "Former customer", "Not a lead", "Prospect"], allowed)).toEqual({});
  });
  it("case and spacing, an abbreviation, a one-letter typo", async () => {
    const { buildEnumFixMapping } = await import("./readiness");
    expect(buildEnumFixMapping(["customer ", "cust", "Actve", "SUBSCRIBER"], allowed)).toEqual({
      "customer ": "Customer",
      cust: "Customer",
      Actve: "Active",
      SUBSCRIBER: "Subscriber",
    });
  });
});
