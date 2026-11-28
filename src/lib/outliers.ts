import type { ColumnProfile, Dataset } from "./types";
import {
  expandScientific,
  isBlank,
  isBlankToken,
  isCountry,
  isEmail,
  isEmailish,
  isNameishColumn,
  isNumberLike,
  isScientificNotation,
  looksGarbled,
  looksLikePhone,
  looksLikePostcode,
  parseDate,
} from "./normalize";

// The outliers log: values that don't fit the type their column otherwise holds.
// Pure audit — Sift never auto-deletes these, it just surfaces them so you can
// eyeball the rows that are probably wrong (an invalid date, a phone number in
// an email column, text where everything else is a number).

export type Outlier = {
  colIndex: number;
  colName: string;
  rowIndex: number;
  value: string;
  reason: string;
};

export function findOutliers(ds: Dataset, profiles: ColumnProfile[]): Outlier[] {
  const out: Outlier[] = [];

  // Excel-mangled scientific notation is flagged in EVERY column, typed or not:
  // an ID column full of "4.47911E+11" infers as plain text, which is exactly
  // when it most needs surfacing. Fully-specified values also get the
  // expand_scientific fix; truncated ones are review-only, digits are gone.
  for (const p of profiles) {
    ds.rows.forEach((row, rowIndex) => {
      const v = row[p.index] ?? "";
      if (isBlank(v) || isBlankToken(v) || !isScientificNotation(v)) return;
      const reason =
        expandScientific(v) !== null
          ? "Excel scientific notation (fully specified, safe to re-expand)"
          : "Excel scientific notation (cannot be safely re-expanded)";
      out.push({ colIndex: p.index, colName: p.name, rowIndex, value: v, reason });
    });
  }

  for (const p of profiles) {
    const typed =
      p.inferredType === "number" ||
      p.inferredType === "date" ||
      p.inferredType === "email" ||
      p.inferredType === "phone" ||
      p.inferredType === "country" ||
      p.inferredType === "postcode";
    const cells = ds.rows.map((r) => r[p.index] ?? "");
    // Name-ish text columns get garbled-value detection (KKeevvin, Tho8mas).
    const nameish = p.inferredType === "text" && isNameishColumn(cells);
    // Email-ish text columns still get the invalid-email check: a broken enough
    // email column infers as "text", which is exactly when its unrepairable
    // addresses ("dave@") most need surfacing.
    const emailish = p.inferredType === "text" && !nameish && isEmailish(cells);
    if (!typed && !nameish && !emailish) continue;

    ds.rows.forEach((row, rowIndex) => {
      const v = row[p.index] ?? "";
      if (isBlank(v) || isBlankToken(v)) return; // missing, not an outlier
      if (isScientificNotation(v)) return; // already flagged with a specific reason above

      let fits = true;
      let reason = "";
      if (p.inferredType === "number") {
        fits = isNumberLike(v);
        reason = "not a number";
      } else if (p.inferredType === "email") {
        fits = isEmail(v);
        reason = "not a valid email";
      } else if (p.inferredType === "date") {
        fits = parseDate(v, true) !== null;
        reason = "not a valid date";
      } else if (p.inferredType === "phone") {
        fits = looksLikePhone(v);
        reason = "not a valid phone number";
      } else if (p.inferredType === "country") {
        fits = isCountry(v);
        reason = "not a recognised country";
      } else if (p.inferredType === "postcode") {
        fits = looksLikePostcode(v);
        reason = "not a valid postcode";
      } else if (emailish) {
        fits = isEmail(v);
        reason = "not a valid email";
      } else if (nameish) {
        fits = !looksGarbled(v);
        reason = "looks garbled (repeated characters or digits in a name)";
      }
      if (!fits) {
        out.push({ colIndex: p.index, colName: p.name, rowIndex, value: v, reason });
      }
    });
  }

  return out;
}
