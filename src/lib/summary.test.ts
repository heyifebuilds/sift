import { describe, expect, it } from "vitest";
import type { Scorecard } from "./profile";
import { buildAuditSummary, count } from "./summary";
import type { FixSuggestion } from "./types";

const card = (rows: number, columns: number) => ({ rows, columns, grade: "B", score: 80 }) as unknown as Scorecard;
const fix = (scope: "row" | "cell", affected: number) =>
  ({ id: `${scope}${affected}`, title: "Remove duplicate rows", scope, affected }) as unknown as FixSuggestion;

describe("audit summary counts", () => {
  it("says 1 row, 1 cell and 1 column, not 1 rows", () => {
    const s = buildAuditSummary(card(1, 1), [], [fix("row", 1), fix("cell", 1)], 0);
    expect(s).toContain("1 row across 1 column");
    expect(s).toContain("tidy up to 1 cell and drop around 1 row.");
    expect(s).not.toMatch(/\b1 (rows|cells|columns)\b/);
  });
  it("keeps the plural for anything else", () => {
    expect(count(0, "row")).toBe("0 rows");
    expect(count(2000, "row")).toBe(`${(2000).toLocaleString()} rows`);
  });
});
