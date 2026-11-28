import { describe, expect, it } from "vitest";
import { personaTemplates, applyScoring } from "./scoring";
import { buildHygieneReportHtml } from "./report";
import type { Dataset } from "./types";
import type { Scorecard } from "./profile";
import type { Outlier } from "./outliers";

// Tests for the batch-4 build: persona templates and the report outlier cap.

describe("persona templates", () => {
  const cols = {
    title: "job_title",
    company: "company",
    industry: "industry",
    numeric: "deal_value",
    date: "signup_date",
  };

  it("returns ready-to-use personas pointed at the given columns", () => {
    const templates = personaTemplates(cols);
    expect(templates.length).toBeGreaterThanOrEqual(3);
    for (const t of templates) {
      expect(t.name).toBeTruthy();
      expect(t.rules.length).toBeGreaterThan(0);
      // Every rule targets one of the columns we passed in.
      for (const r of t.rules) {
        expect(Object.values(cols)).toContain(r.column);
      }
    }
  });

  it("a template actually scores a matching lead above a non-matching one", () => {
    const saas = personaTemplates(cols).find((t) => t.name === "B2B SaaS buyer")!;
    const ds: Dataset = {
      columns: ["job_title", "company", "industry", "deal_value", "signup_date"],
      rows: [
        ["VP of Revenue Operations", "Acme", "Software", "50000", "2026-06-01"],
        ["Intern", "Acme", "Retail", "0", "2026-06-01"],
      ],
    };
    const res = applyScoring(ds, saas.rules, undefined, undefined, Date.parse("2026-07-02"));
    expect(res.scores[0]).toBeGreaterThan(res.scores[1]);
    expect(res.scores[0]).toBeGreaterThan(0);
    // A reasons column is appended with a human-readable explanation.
    const reasons = res.dataset.rows[0][res.dataset.columns.length - 1];
    expect(reasons.length).toBeGreaterThan(0);
  });
});

describe("hygiene report outlier cap", () => {
  const scorecard: Scorecard = {
    score: 40,
    grade: "D",
    rows: 100000,
    columns: 5,
    emptyRows: 0,
    duplicateRows: 0,
    totalIssues: 0,
    flaggedCells: 0,
    totalCells: 500000,
  };
  const many: Outlier[] = Array.from({ length: 12000 }, (_, i) => ({
    colIndex: 0,
    colName: "email",
    rowIndex: i,
    value: `bad${i}@`,
    reason: "not a valid email",
  }));

  it("caps embedded outliers and notes the full count", () => {
    const html = buildHygieneReportHtml({
      fileName: "big.csv",
      generatedAt: "now",
      scorecard,
      summary: "messy",
      profiles: [],
      outliers: many,
      suggestions: [],
    });
    // Not every one of 12,000 rows is embedded.
    const bodyRowCount = (html.match(/not a valid email/g) || []).length;
    expect(bodyRowCount).toBeLessThan(12000);
    expect(bodyRowCount).toBeLessThanOrEqual(600);
    // The full count is still disclosed.
    expect(html).toContain("12,000");
    // The stat block still reports the true total.
    expect(html).toContain(">12000<");
  });
});
