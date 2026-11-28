import { describe, expect, it } from "vitest";
import { profileDataset } from "./profile";
import { applyOps, suggestFixes } from "./fixes";
import { repairMojibake, hasMojibake } from "./normalize";
import { tidyHeaders } from "./reshape";
import { fuzzyDedupe, reviewDedupe } from "./dedupe";
import { CRM_PRESETS } from "./crmPresets";
import type { Dataset } from "./types";

// Tests for the batch-3 features: mojibake repair, header tidy, merge review
// with per-field overrides, uniform-date conversion, CRM presets.

describe("mojibake repair", () => {
  it("decodes classic UTF-8-as-Latin-1 damage and leaves lookalikes alone", () => {
    expect(repairMojibake("JosÃ©")).toBe("José");
    expect(repairMojibake("MÃ¼ller")).toBe("Müller");
    expect(repairMojibake("Oâ€™Brien")).toBe("O’Brien");
    // Legitimate text that merely contains the marker chars must survive:
    // "SÃO" is real Portuguese all-caps, and its bytes don't decode as UTF-8.
    expect(repairMojibake("SÃO PAULO")).toBe("SÃO PAULO");
    expect(repairMojibake("plain text")).toBe("plain text");
    expect(hasMojibake("JosÃ©")).toBe(true);
    expect(hasMojibake("SÃO PAULO")).toBe(false);
  });

  it("is suggested and applies on a damaged column", () => {
    const ds: Dataset = {
      columns: ["name"],
      rows: [["JosÃ© GarcÃ­a"], ["Anne"], ["MÃ¼ller"]],
    };
    const fix = suggestFixes(ds, profileDataset(ds)).find((s) => s.op.type === "fix_mojibake");
    expect(fix).toBeDefined();
    expect(fix!.affected).toBe(2);
    const res = applyOps(ds, [fix!.op]);
    expect(res.dataset.rows.map((r) => r[0])).toEqual(["José García", "Anne", "Müller"]);
  });
});

describe("tidyHeaders", () => {
  it("trims, names blanks, and suffixes duplicates", () => {
    const ds: Dataset = {
      columns: ["  First Name ", "Email", "", "email", "Notes"],
      rows: [["a", "b", "c", "d", "e"]],
    };
    const { dataset, changes } = tidyHeaders(ds);
    expect(dataset.columns).toEqual(["First Name", "Email", "Column 3", "email (2)", "Notes"]);
    expect(changes).toHaveLength(3);
    expect(dataset.rows).toEqual(ds.rows); // rows untouched
  });

  it("reports nothing on already-clean headers", () => {
    const ds: Dataset = { columns: ["A", "B"], rows: [] };
    expect(tidyHeaders(ds).changes).toHaveLength(0);
  });
});

describe("uniform-format date conversion", () => {
  it("converts a single-format non-ISO column, not only mixed ones", () => {
    const ds: Dataset = {
      columns: ["signup_date"],
      rows: [["14/03/2026"], ["15/03/2026"], ["16/03/2026"], ["17/03/2026"]],
    };
    const fix = suggestFixes(ds, profileDataset(ds)).find((s) => s.op.type === "normalize_dates");
    expect(fix).toBeDefined();
    expect(fix!.affected).toBe(4);
    const res = applyOps(ds, [fix!.op]);
    expect(res.dataset.rows[0][0]).toBe("2026-03-14");
  });

  it("suggests nothing when a column is already ISO", () => {
    const ds: Dataset = {
      columns: ["signup_date"],
      rows: [["2026-03-14"], ["2026-03-15"], ["2026-03-16"]],
    };
    const fix = suggestFixes(ds, profileDataset(ds)).find((s) => s.op.type === "normalize_dates");
    expect(fix).toBeUndefined();
  });
});

describe("merge review and overrides", () => {
  const DS: Dataset = {
    columns: ["email", "title", "city"],
    rows: [
      ["ann@x.com", "VP of Sales", "London"],
      ["ann@x.com", "CRO", "London"],
      ["bo@x.com", "CEO", "Paris"],
    ],
  };
  const OPTS = {
    keyIndex: 0,
    mode: "email" as const,
    survivor: "most_complete" as const,
    mergeFields: true,
  };

  it("lists only the fields the duplicate rows disagree on", () => {
    const conflicts = reviewDedupe(DS, OPTS);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].rowCount).toBe(2);
    expect(conflicts[0].fields).toHaveLength(1); // title only; city agrees
    expect(conflicts[0].fields[0].col).toBe(1);
    expect(conflicts[0].fields[0].values.sort()).toEqual(["CRO", "VP of Sales"]);
  });

  it("applies a human per-field pick over the automatic rule", () => {
    const key = "ann@x.com";
    const overrides = new Map([[key, new Map([[1, "CRO"]])]]);
    const res = fuzzyDedupe(DS, { ...OPTS, overrides });
    expect(res.dataset.rows).toHaveLength(2);
    const ann = res.dataset.rows.find((r) => r[0] === "ann@x.com")!;
    expect(ann[1]).toBe("CRO");
  });
});

describe("CRM presets", () => {
  it("cover the major CRMs with plausible contact headers", () => {
    expect(CRM_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const p of CRM_PRESETS) {
      expect(p.columns.length).toBeGreaterThanOrEqual(5);
      expect(p.columns.some((c) => /email/i.test(c))).toBe(true);
      expect(new Set(p.columns).size).toBe(p.columns.length); // no duplicate headers
    }
  });
});
