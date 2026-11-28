import { describe, expect, it } from "vitest";
import { expandScientific, isScientificNotation, normalizePhone } from "./normalize";
import { profileDataset } from "./profile";
import { applyOps, suggestFixes } from "./fixes";
import { findOutliers } from "./outliers";
import type { Dataset } from "./types";

// Excel-mangled scientific notation ("4.47911E+11" where a phone or ID used to
// be). Detection is broad; re-expansion is narrow: only when the mantissa
// spells out every digit, so Sift never invents data.

describe("isScientificNotation", () => {
  it("matches Excel's exponent forms", () => {
    expect(isScientificNotation("4.47911E+11")).toBe(true);
    expect(isScientificNotation("4.47911123456E+11")).toBe(true);
    expect(isScientificNotation("1E+15")).toBe(true);
    expect(isScientificNotation("-2.5e+3")).toBe(true);
    expect(isScientificNotation("5E-05")).toBe(true); // broken-formula artifact
    expect(isScientificNotation("  1.5E+3  ")).toBe(true); // whitespace tolerated
  });
  it("rejects ordinary values", () => {
    expect(isScientificNotation("447911123456")).toBe(false);
    expect(isScientificNotation("1,000")).toBe(false);
    expect(isScientificNotation("E+11")).toBe(false);
    expect(isScientificNotation("4.5.1E+11")).toBe(false);
    expect(isScientificNotation("1E+1234")).toBe(false); // absurd exponent
    expect(isScientificNotation("")).toBe(false);
    expect(isScientificNotation("Evie")).toBe(false);
  });
});

describe("expandScientific", () => {
  it("expands only when every digit is explicit (fraction length == exponent)", () => {
    expect(expandScientific("4.47911123456E+11")).toBe("447911123456");
    expect(expandScientific("1.5E+1")).toBe("15");
    expect(expandScientific("9E+0")).toBe("9");
    expect(expandScientific("-1.23E+2")).toBe("-123");
    expect(expandScientific("4.47911123456e+11")).toBe("447911123456"); // lowercase e
    expect(expandScientific("1.5E1")).toBe("15"); // missing plus sign
  });
  it("refuses display-truncated values, digits are unknowable", () => {
    expect(expandScientific("4.47911E+11")).toBeNull(); // 6 digits given, 12 needed
    expect(expandScientific("1E+15")).toBeNull();
    expect(expandScientific("1.2E+3")).toBeNull();
  });
  it("refuses non-integers, negative exponents, zero lead, and >15 digits", () => {
    expect(expandScientific("1.25E+1")).toBeNull(); // 12.5, a real decimal
    expect(expandScientific("5E-05")).toBeNull();
    expect(expandScientific("0.5E+1")).toBeNull(); // Excel never writes a 0 lead
    expect(expandScientific("1.234567890123456E+15")).toBeNull(); // 16 digits
    expect(expandScientific("1.23456789012345E+14")).toBe("123456789012345"); // 15 is fine
    expect(expandScientific("447911123456")).toBeNull(); // not scientific at all
  });
});

// A phone column that round-tripped through Excel: one value fully specified
// (recoverable), one display-truncated (not), plus untouched real phones.
const MANGLED_PHONES: Dataset = {
  columns: ["Name", "Phone"],
  rows: [
    ["Maria", "+44 7911 123456"],
    ["Bob", "4.47911123456E+11"],
    ["Sue", "4.47911E+11"],
    ["Tom", "(415) 555-0142"],
  ],
};

describe("expand_scientific fix on a mangled phone column", () => {
  it("suggests the fix counting only safely expandable cells", () => {
    const profiles = profileDataset(MANGLED_PHONES);
    const sugg = suggestFixes(MANGLED_PHONES, profiles);
    const sci = sugg.filter((s) => s.op.type === "expand_scientific");
    expect(sci).toHaveLength(1);
    expect(sci[0].op.columnIndex).toBe(1);
    expect(sci[0].affected).toBe(1); // only Bob's row is lossless
  });

  it("expands the lossless value, leaves the truncated one untouched", () => {
    const profiles = profileDataset(MANGLED_PHONES);
    const sugg = suggestFixes(MANGLED_PHONES, profiles);
    const ops = sugg.filter((s) => s.op.type === "expand_scientific").map((s) => s.op);
    const res = applyOps(MANGLED_PHONES, ops);
    expect(res.dataset.rows[1][1]).toBe("447911123456");
    expect(res.dataset.rows[2][1]).toBe("4.47911E+11"); // never invent digits
    expect(res.cellChanges).toHaveLength(1);
    expect(res.cellChanges[0].before).toBe("4.47911123456E+11");
    // The expanded digits are now a normal phone the phone fix can pick up.
    expect(normalizePhone("447911123456")).not.toBe("");
  });

  it("flags both values as outliers with distinct reasons, once each", () => {
    const outliers = findOutliers(MANGLED_PHONES, profileDataset(MANGLED_PHONES));
    const bob = outliers.filter((o) => o.value === "4.47911123456E+11");
    const sue = outliers.filter((o) => o.value === "4.47911E+11");
    expect(bob).toHaveLength(1); // no double-flag from the phone type check
    expect(sue).toHaveLength(1);
    expect(bob[0].reason).toContain("safe to re-expand");
    expect(sue[0].reason).toContain("cannot be safely re-expanded");
  });

  it("after the fix, only the unrecoverable value stays in the outliers log", () => {
    const profiles = profileDataset(MANGLED_PHONES);
    const ops = suggestFixes(MANGLED_PHONES, profiles)
      .filter((s) => s.op.type === "expand_scientific")
      .map((s) => s.op);
    const res = applyOps(MANGLED_PHONES, ops);
    const after = findOutliers(res.dataset, profileDataset(res.dataset));
    expect(after.some((o) => o.value === "4.47911123456E+11")).toBe(false);
    expect(after.some((o) => o.value === "4.47911E+11")).toBe(true);
  });
});

// An ID column broken enough to infer as plain text: the sci pass must still
// catch it (typed-column checks alone would skip it).
const MANGLED_IDS: Dataset = {
  columns: ["Account", "External ID"],
  rows: [
    ["Acme", "ACC-0042"],
    ["Globex", "ACC-0043"],
    ["Initech", "1.00542E+11"],
    ["Umbrella", "ACC-0044"],
  ],
};

describe("scientific notation in an untyped text/ID column", () => {
  it("is flagged even though the column is not phone/number typed", () => {
    const profiles = profileDataset(MANGLED_IDS);
    const outliers = findOutliers(MANGLED_IDS, profiles);
    const hit = outliers.find((o) => o.value === "1.00542E+11");
    expect(hit).toBeDefined();
    expect(hit!.colName).toBe("External ID");
    expect(hit!.reason).toContain("cannot be safely re-expanded");
  });
  it("offers no expand fix when nothing is safely expandable", () => {
    const sugg = suggestFixes(MANGLED_IDS, profileDataset(MANGLED_IDS));
    expect(sugg.some((s) => s.op.type === "expand_scientific")).toBe(false);
  });
});
