// Standard-form checks. Each one is deterministic and answers three questions
// about a value: is it already standard, can it be fixed without guessing, and
// if fixed, what does it become. The profiler only counts; the fix slices apply.
//
// The rules file names a column and describes its standard form in plain
// English. The checker is picked from this fixed list by column name, never by
// interpreting the prose, so the same rules file always runs the same code.

export type FormatVerdict =
  | { status: "standard" }
  | { status: "fixable"; fixed: string }
  | { status: "flag"; reason: string };

export type FormatChecker = {
  /** Short name of the standard form, quoted back to the agent. */
  name: string;
  check: (value: string) => FormatVerdict;
};

// --- UK phone: +44 then 10 digits, no spaces --------------------------------
const UK_PHONE_STANDARD = /^\+44\d{10}$/;

export const ukPhone: FormatChecker = {
  name: "+44 then 10 digits, no spaces",
  check(value) {
    if (UK_PHONE_STANDARD.test(value)) return { status: "standard" };
    const digits = value.replace(/\D/g, "");
    // Two shapes carry the full number and only need re-formatting: a national
    // number with its leading 0 (020 7946 0338, 07700 900123) and an
    // international one written with spaces or no plus (+44 20 7946 0338).
    if (digits.length === 11 && digits.startsWith("0")) {
      return { status: "fixable", fixed: `+44${digits.slice(1)}` };
    }
    if (digits.length === 12 && digits.startsWith("44")) {
      return { status: "fixable", fixed: `+${digits}` };
    }
    if (digits.length < 10) {
      return { status: "flag", reason: `only ${digits.length} digits, too short to fix` };
    }
    return { status: "flag", reason: `${digits.length} digits, not a UK number shape` };
  },
};

// --- UK postcode: capitals, one space before the last three characters -------
const UK_POSTCODE_STANDARD = /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/;
const UK_POSTCODE_LOOSE = /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/;

export const ukPostcode: FormatChecker = {
  name: "capitals, one space before the last three characters",
  check(value) {
    const t = value.trim();
    if (UK_POSTCODE_STANDARD.test(t)) return { status: "standard" };
    if (UK_POSTCODE_LOOSE.test(t)) {
      const compact = t.replace(/\s+/g, "").toUpperCase();
      return { status: "fixable", fixed: `${compact.slice(0, -3)} ${compact.slice(-3)}` };
    }
    return { status: "flag", reason: "not a UK postcode shape" };
  },
};

// --- Company name: title case ---------------------------------------------
// The profiler flags a name written entirely in capitals. Re-casing a company
// name is a judgement call (LTD, PLC, ampersands, brand casing), so the count
// is report-only here; a fix is a later decision, not this slice's.
export const titleCaseName: FormatChecker = {
  name: "title case",
  check(value) {
    const t = value.trim();
    const hasLetters = /[A-Za-z]/.test(t);
    if (hasLetters && t === t.toUpperCase()) {
      return { status: "flag", reason: "all capitals" };
    }
    return { status: "standard" };
  },
};

/** Column name to checker. Lookup is case-insensitive on the column name. */
const CHECKERS: Record<string, FormatChecker> = {
  phone: ukPhone,
  postcode: ukPostcode,
  company_name: titleCaseName,
};

export function checkerFor(column: string): FormatChecker | null {
  return CHECKERS[column.toLowerCase()] ?? null;
}
