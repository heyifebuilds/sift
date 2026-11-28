import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  canonicalCountry,
  canonicalizeName,
  stripCitations,
  fingerprint,
  isEmail,
  normalizeNumber,
  repairEmail,
  toTitleCase,
  trimValue,
} from "./normalize";
import { profileDataset, scoreDataset } from "./profile";
import { applyOps, suggestFixes } from "./fixes";
import { conform } from "./mapping";
import type { Dataset } from "./types";

// A pool of nasty cell values mixed with arbitrary strings, so generated data
// looks like real mess rather than random noise.
const cellArb = fc.oneof(
  fc.string(),
  fc.constantFrom(
    "",
    " x ",
    "N/A",
    "none",
    "US",
    "United States",
    "UK",
    "1,000",
    "1,250.50",
    "a@@b.com",
    "x AT y.com",
    "kowals...",
    "2024-02-30",
    "09/03/2024",
    "John Smith",
    "JOHN",
    "o'brien",
    "Acme, Inc.",
  ),
);

function datasetArb(): fc.Arbitrary<Dataset> {
  return fc.integer({ min: 1, max: 5 }).chain((width) =>
    fc.record({
      columns: fc.array(fc.string({ minLength: 1, maxLength: 12 }), {
        minLength: width,
        maxLength: width,
      }),
      rows: fc.array(fc.array(cellArb, { minLength: width, maxLength: width }), {
        maxLength: 30,
      }),
    }),
  );
}

describe("engine invariants (property-based)", () => {
  it("suggestFixes and applyOps never throw on arbitrary data", () => {
    fc.assert(
      fc.property(datasetArb(), (ds) => {
        const profiles = profileDataset(ds);
        const ops = suggestFixes(ds, profiles).map((s) => s.op);
        expect(() => applyOps(ds, ops)).not.toThrow();
      }),
      { numRuns: 300 },
    );
  });

  it("cleaning never adds rows or changes the column set", () => {
    fc.assert(
      fc.property(datasetArb(), (ds) => {
        const ops = suggestFixes(ds, profileDataset(ds)).map((s) => s.op);
        const res = applyOps(ds, ops);
        expect(res.dataset.rows.length).toBeLessThanOrEqual(ds.rows.length);
        expect(res.dataset.columns).toEqual(ds.columns);
        // every kept row has the right width
        for (const row of res.dataset.rows) expect(row.length).toBe(ds.columns.length);
      }),
      { numRuns: 300 },
    );
  });

  it("the hygiene score is always between 0 and 100", () => {
    fc.assert(
      fc.property(datasetArb(), (ds) => {
        const p = profileDataset(ds);
        const score = scoreDataset(ds, p, suggestFixes(ds, p)).score;
        expect(score).toBeGreaterThanOrEqual(0);
        expect(score).toBeLessThanOrEqual(100);
      }),
      { numRuns: 300 },
    );
  });

  it("conform always produces exactly the target columns", () => {
    fc.assert(
      fc.property(
        datasetArb(),
        fc.array(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 6 }),
        (ds, target) => {
          const sft = target.map((_, i) => (i < ds.columns.length ? i : null));
          const out = conform(ds, target, sft);
          expect(out.columns).toEqual(target);
          expect(out.rows.length).toBe(ds.rows.length);
          for (const row of out.rows) expect(row.length).toBe(target.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("value-transform idempotence (f(f(x)) === f(x))", () => {
  it("holds for every pure cleaning function", () => {
    fc.assert(
      fc.property(cellArb, (s) => {
        expect(trimValue(trimValue(s))).toBe(trimValue(s));
        expect(toTitleCase(toTitleCase(s))).toBe(toTitleCase(s));
        expect(fingerprint(fingerprint(s))).toBe(fingerprint(s));
        expect(normalizeNumber(normalizeNumber(s))).toBe(normalizeNumber(s));
        expect(repairEmail(repairEmail(s))).toBe(repairEmail(s));
        expect(canonicalizeName(canonicalizeName(s))).toBe(canonicalizeName(s));
        expect(stripCitations(stripCitations(s))).toBe(stripCitations(s));
        const country = (x: string) => canonicalCountry(x) ?? x;
        expect(country(country(s))).toBe(country(s));
      }),
      { numRuns: 500 },
    );
  });

  it("a repaired email, once valid, stays valid when repaired again", () => {
    fc.assert(
      fc.property(cellArb, (s) => {
        const once = repairEmail(s);
        if (isEmail(once)) expect(isEmail(repairEmail(once))).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});
