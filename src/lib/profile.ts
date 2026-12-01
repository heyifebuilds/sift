import type { ColumnProfile, Dataset, FixSuggestion, InferredType } from "./types";
import {
  isBlank,
  isBlankToken,
  isEmail,
  isNumberLike,
  isBooleanLike,
  isCountry,
  looksLikePhone,
  looksLikePostcode,
  needsTrim,
  parseDate,
} from "./normalize";
import { hygieneStats } from "./fixes";

// Decide whether a numeric date column reads day-first by looking for any value
// whose first component is > 12 (only a day can be). Defaults to day-first (UK).
function detectDayFirst(values: string[]): boolean {
  let dayFirstHits = 0;
  let monthFirstHits = 0;
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{2,4}$/);
    if (!m) continue;
    const a = +m[1];
    const b = +m[2];
    if (a > 12 && b <= 12) dayFirstHits++;
    else if (b > 12 && a <= 12) monthFirstHits++;
  }
  if (monthFirstHits > dayFirstHits) return false;
  return true;
}

function inferType(nonBlank: string[], name: string): InferredType {
  if (nonBlank.length === 0) return "empty";
  const sample = nonBlank.slice(0, 200);
  // On a small column one odd value is a big share: 3 numbers and "abc" is
  // 75%, under the 80% line, so the column read as text and "abc" stopped
  // being flagged, often right after a dedupe took the column under 5 rows.
  // With 10 values or fewer, one value that doesn't fit is allowed.
  const frac = (pred: (v: string) => boolean) => {
    const hits = sample.filter(pred).length;
    if (sample.length <= 10 && hits >= 2 && sample.length - hits <= 1) return 1;
    return hits / sample.length;
  };

  if (frac(isEmail) >= 0.8) return "email";
  if (frac((v) => parseDate(v, true) !== null) >= 0.8) return "date";
  // Phone before number: bare 10-digit phones are number-like, but a column of
  // mixed +/()/-/x formats reads as phones. Date is checked first so ISO dates
  // (which also parse as phone-ish digit strings) never land here.
  // Barcodes, SKUs and other codes are long digit strings too. A column named
  // like one is never phones: "0012345678905" must not become "+12345678905".
  const codeName = /barcode|\bean\b|\bupc\b|gtin|isbn|\bsku\b|\bid\b|_id\b|\bcode\b|account\s*(no|number)|order\s*(no|number)|invoice/i.test(name);
  if (!codeName && frac(looksLikePhone) >= 0.7) return "phone";
  // Postcode is gated on a name hint, so a plain 5-digit number column (counts,
  // IDs) is never mistaken for ZIP codes.
  if (/postal?\s*code|postcode|zip/i.test(name) && frac(looksLikePostcode) >= 0.6) {
    return "postcode";
  }
  if (frac(isNumberLike) >= 0.8) return "number";
  if (frac(isBooleanLike) >= 0.9) return "boolean";
  if (frac(isCountry) >= 0.7) return "country";
  return "text";
}

export function profileColumn(ds: Dataset, index: number): ColumnProfile {
  const name = ds.columns[index] ?? `Column ${index + 1}`;
  const cells = ds.rows.map((r) => r[index] ?? "");
  const total = cells.length;

  const missing = cells.filter((c) => isBlank(c) || isBlankToken(c)).length;
  const nonBlank = cells.filter((c) => !isBlank(c) && !isBlankToken(c));
  const inferredType = inferType(nonBlank, name);

  const distinct = new Set(nonBlank.map((v) => v.trim())).size;
  const whitespaceCount = cells.filter(needsTrim).length;
  const blankTokenCount = cells.filter((c) => !isBlank(c) && isBlankToken(c)).length;

  // Case variants: same value differing only by casing.
  const caseGroups = new Map<string, Set<string>>();
  for (const v of nonBlank) {
    const t = v.trim();
    if (t === "") continue;
    const key = t.toLowerCase();
    if (!caseGroups.has(key)) caseGroups.set(key, new Set());
    caseGroups.get(key)!.add(t);
  }
  let caseVariantCount = 0;
  for (const set of caseGroups.values()) {
    if (set.size > 1) {
      // count cells that aren't already the most common casing
      caseVariantCount += [...set].length - 1;
    }
  }

  // Date format spread.
  let dateFormatCount = 0;
  if (inferredType === "date") {
    const dayFirst = detectDayFirst(nonBlank);
    const shapes = new Set<string>();
    for (const v of nonBlank) {
      const p = parseDate(v, dayFirst);
      if (p) shapes.add(p.shape);
    }
    dateFormatCount = shapes.size;
  }

  return {
    index,
    name,
    inferredType,
    total,
    missing,
    missingPct: total === 0 ? 0 : Math.round((missing / total) * 100),
    distinct,
    whitespaceCount,
    caseVariantCount,
    blankTokenCount,
    dateFormatCount,
    samples: nonBlank.slice(0, 4),
  };
}

export function profileDataset(ds: Dataset): ColumnProfile[] {
  return ds.columns.map((_, i) => profileColumn(ds, i));
}

export type Scorecard = {
  score: number; // 0-100: share of cells with no detected issue
  grade: "A" | "B" | "C" | "D";
  rows: number;
  columns: number;
  emptyRows: number;
  duplicateRows: number;
  totalIssues: number; // count of fixable problems across all suggestions
  flaggedCells: number; // cells a fix would change (or in a dropped row)
  totalCells: number;
};

function countEmptyRows(ds: Dataset): number {
  return ds.rows.filter((r) => r.every((c) => isBlank(c))).length;
}

function countDuplicateRows(ds: Dataset): number {
  const seen = new Set<string>();
  let dupes = 0;
  for (const r of ds.rows) {
    const key = r.join("");
    if (seen.has(key)) dupes++;
    else seen.add(key);
  }
  return dupes;
}

export function scoreDataset(
  ds: Dataset,
  profiles: ColumnProfile[],
  suggestions: FixSuggestion[],
): Scorecard {
  const emptyRows = countEmptyRows(ds);
  const duplicateRows = countDuplicateRows(ds);

  // "Issues found" = total fixable problems the suggestions would address.
  const totalIssues = suggestions.reduce((sum, s) => sum + s.affected, 0);

  const { flaggedCells, totalCells, score } = hygieneStats(ds, suggestions, profiles);
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 55 ? "C" : "D";

  return {
    score,
    grade,
    rows: ds.rows.length,
    columns: ds.columns.length,
    emptyRows,
    duplicateRows,
    totalIssues,
    flaggedCells,
    totalCells,
  };
}
