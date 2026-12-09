import { isEmail } from "../lib/normalize";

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
  /** What kind of change a fix makes, in words, never quoting the value.
   * Without it, a dry run shows the value with its digits masked. */
  describeChange?: (from: string, to: string) => { from: string; to: string };
  /** For fixes that also act on blank cells (blank_to, set_if). Without it,
   * blanks are counted and skipped. */
  blanks?: boolean;
  /** For fixes that read the rest of the row (set_if). Used instead of check. */
  checkRow?: (value: string, row: string[]) => FormatVerdict;
  /** Extra counts for the dry run, such as how many rows a condition met. */
  report?: () => Record<string, number>;
};

// --- UK phone: +44 then 10 digits, no spaces --------------------------------
// Ten digits after +44, or one of the two shorter freephone shapes:
// 0800 and six digits, and 0800 1111.
const UK_PHONE_STANDARD = /^\+44(\d{10}|800\d{6}|8001111)$/;

export const ukPhone: FormatChecker = {
  name: "+44 then 10 digits, no spaces",
  check(value) {
    if (UK_PHONE_STANDARD.test(value)) return { status: "standard" };
    let digits = value.replace(/\D/g, "");
    // Written for dialling from abroad: 0044 for +44, and a 0 kept after the
    // country code, as in +44 (0)7911 123456 or +44 07911 123456.
    if (digits.startsWith("0044")) digits = digits.slice(2);
    if (digits.length === 13 && digits.startsWith("440")) digits = `44${digits.slice(3)}`;
    if (/^0800(\d{6}|1111)$/.test(digits)) return { status: "fixable", fixed: `+44${digits.slice(1)}` };
    if (/^44800(\d{6}|1111)$/.test(digits)) return { status: "fixable", fixed: `+${digits}` };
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
// Only fixes that cannot be wrong: case, spacing, a full stop or comma at the
// ends, and a letter O where the last part must start with a digit (NR28 ODS
// is NR28 0DS: the last three characters are always a digit and two letters).
// An Irish Eircode (A65 F4E2) is a real postcode, so it counts as standard.
const UK_POSTCODE_STANDARD = /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/;
const UK_POSTCODE_LOOSE = /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/;
const EIRCODE_STANDARD = /^(?:[AC-FHKNPRTV-Y]\d{2}|D6W) [0-9AC-FHKNPRTV-Y]{4}$/;
const EIRCODE_LOOSE = /^(?:[AC-FHKNPRTV-Y]\d{2}|D6W)\s*[0-9AC-FHKNPRTV-Y]{4}$/i;
const END_PUNCTUATION = /^[\s.,;:]+|[\s.,;:]+$/g;

function ukForm(t: string): string | null {
  if (!UK_POSTCODE_LOOSE.test(t)) return null;
  const compact = t.replace(/\s+/g, "").toUpperCase();
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

function postcodeCandidate(value: string): { fixed: string; zero: boolean } | null {
  const t = value.replace(END_PUNCTUATION, "");
  if (EIRCODE_LOOSE.test(t)) {
    const c = t.replace(/\s+/g, "").toUpperCase();
    return { fixed: `${c.slice(0, 3)} ${c.slice(3)}`, zero: false };
  }
  const uk = ukForm(t);
  if (uk) return { fixed: uk, zero: false };
  // The last part always starts with a digit, so an O there can only be a zero.
  const compact = t.replace(/\s+/g, "");
  if (compact.length >= 5 && compact.length <= 7 && /^[oO]$/.test(compact.at(-3)!)) {
    const swapped = ukForm(`${compact.slice(0, -3)}0${compact.slice(-2)}`);
    if (swapped) return { fixed: swapped, zero: true };
  }
  return null;
}

export const ukPostcode: FormatChecker = {
  name: "capitals, one space before the last three characters",
  check(value) {
    const t = value.trim();
    if (UK_POSTCODE_STANDARD.test(t) || EIRCODE_STANDARD.test(t)) return t === value ? { status: "standard" } : { status: "fixable", fixed: t };
    const c = postcodeCandidate(value);
    if (c) return { status: "fixable", fixed: c.fixed };
    return { status: "flag", reason: "not a UK postcode or Irish Eircode shape" };
  },
  describeChange(from) {
    const t = from.trim();
    const bare = t.replace(END_PUNCTUATION, "");
    const kinds: string[] = [];
    if (t !== from) kinds.push("spaces at the ends");
    if (bare !== t) kinds.push("a full stop or comma at the ends");
    if (postcodeCandidate(from)?.zero) kinds.push("a letter O for a zero");
    if (/[a-z]/.test(bare)) kinds.push("lowercase letters");
    const eir = EIRCODE_LOOSE.test(bare);
    if (!/\s/.test(bare) && bare.length > 0 && !(eir && bare.length === 8)) kinds.push("no space");
    else if (/\s{2,}/.test(bare) || (!eir && !/ \S[A-Za-z]{2}$/.test(bare))) kinds.push("the space in the wrong place");
    return { from: kinds.length ? kinds.join(", ") : "other spacing", to: "capitals, one space" };
  },
};

// --- Company name: title case ---------------------------------------------
// The profiler flags a name written entirely in capitals. Re-casing a company
// name is a judgement call (LTD, PLC, ampersands, brand casing): this says
// only whether a name is all capitals. companyNameCount adds what the fix
// would do with it.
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

// --- Company name: the fix -------------------------------------------------
// The fix re-cases only a name written entirely in capitals, and keeps a word
// in capitals wherever re-casing would be a guess: "&", a word with a digit
// (A1), a word with no vowels (HSBC), and any word on the rules file's
// keep_capitals list (UK). Legal endings take their usual form (Ltd, Limited,
// PLC, LLP). Small words (and, of, the) go lower case unless they come first.
// Spacing is kept exactly. Names in mixed or lower case are left alone.
const LEGAL_ENDINGS: Record<string, string> = {
  LTD: "Ltd", LIMITED: "Limited", PLC: "PLC", LLP: "LLP", CIC: "CIC", INC: "Inc",
};
const SMALL_WORDS = new Set(["and", "of", "the", "for", "in", "at", "on", "to"]);

function recaseWord(w: string, first: boolean, keep: Set<string>): string {
  if (keep.has(w) || w === "&") return w;
  if (LEGAL_ENDINGS[w]) return LEGAL_ENDINGS[w];
  if (/\d/.test(w) || !/[AEIOUY]/.test(w)) return w;
  if (!first && SMALL_WORDS.has(w.toLowerCase())) return w.toLowerCase();
  // A letter after a hyphen, apostrophe, slash, bracket or full stop starts a
  // word too: T/A, (Stafford 2310), O'Neill.
  return w.toLowerCase().replace(/(^|[-'/(\[.])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
}

export function recaseCompanyName(name: string, keep: string[] = []): string {
  const keepSet = new Set(keep);
  let i = 0;
  return name.replace(/\S+/g, (w) => recaseWord(w, i++ === 0, keepSet));
}

/** A short word in an all-capitals name that may be initials (AJS) or a real
 * word (OAK): re-casing it would be a guess, so the name is held for a person.
 * Two or three letters with a vowel, not a small word, a legal ending or on
 * keep_capitals. Single letters (T/A) and words with no vowel (BSS) are safe. */
export function possibleInitials(name: string, keep: string[] = []): string | null {
  const keepSet = new Set(keep);
  for (const w of name.split(/\s+/)) {
    if (!w || keepSet.has(w) || /\d/.test(w)) continue;
    for (const run of w.match(/[A-Za-z]+/g) ?? []) {
      if (run.length < 2 || run.length > 3 || keepSet.has(run)) continue;
      if (!/[AEIOUY]/i.test(run) || LEGAL_ENDINGS[run.toUpperCase()] || SMALL_WORDS.has(run.toLowerCase())) continue;
      return run;
    }
  }
  return null;
}

const initialsReason = (w: string) =>
  `${w} may be initials or a word, so re-casing it would be a guess: add ${w} to keep_capitals to keep it in capitals, or fix the name by hand`;

export function companyNameCase(keep: string[] = []): FormatChecker {
  return {
    name: "title case",
    check(value) {
      const t = value.trim();
      if (!(/[A-Za-z]/.test(t) && t === t.toUpperCase())) return { status: "standard" };
      const fixed = recaseCompanyName(value, keep);
      if (fixed === value) return { status: "standard" };
      const initials = possibleInitials(value, keep);
      return initials ? { status: "flag", reason: initialsReason(initials) } : { status: "fixable", fixed };
    },
    describeChange: () => ({ from: "all capitals", to: "title case" }),
  };
}

// --- Email: lowercase, no spaces, one @ and a dotted domain -------------------
// Fixes only mechanical damage, using the browser cleaner's own repair: stray
// spaces and capitals, a mailto: prefix, a name around the address, spaces
// around the @, a comma for a dot. Anything that would need a guess (no @, no
// dot in the domain, a space inside the address, a typo of a mail domain) is
// flagged for a person, never changed.

const MAIL_DOMAIN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmai.com": "gmail.com", "gmail.co": "gmail.com",
  "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "outlok.com": "outlook.com",
  "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com",
};

function emailCandidate(value: string): string {
  let c = value.trim();
  if (/^mailto:/i.test(c)) c = c.slice(7).trim();
  const named = /^.*<([^<>]+@[^<>]+)>\s*$/.exec(c);
  if (named) c = named[1].trim();
  if (!isEmail(c)) {
    // Only the repairs that need no guess: spaces around the @, and a comma
    // for a dot in the domain. A double @, "at"/"dot" spelled out, or a space
    // inside the address is flagged for a person instead.
    const at = c.indexOf("@");
    if (at !== -1 && at === c.lastIndexOf("@")) {
      const local = c.slice(0, at).trimEnd();
      // One comma in the domain reads as a dot; more than one is a guess.
      const rawDomain = c.slice(at + 1).trimStart();
      const domain = (rawDomain.match(/,/g) ?? []).length === 1 ? rawDomain.replace(",", ".") : rawDomain;
      const repaired = `${local}@${domain}`;
      if (isEmail(repaired)) c = repaired;
    }
  }
  return c.toLowerCase();
}

function emailProblem(value: string): string {
  const t = value.trim();
  const ats = (t.match(/@/g) ?? []).length;
  if (ats === 0) return "no @";
  if (ats > 1) return "more than one @";
  if (/^[=+\-@]/.test(t) || /[()"]/.test(t)) return "it looks like a spreadsheet formula";
  const [local, domain] = t.split("@");
  if (/\s/.test(local.trim()) || /\s/.test(domain.trim())) return "a space inside the address";
  if (!domain.includes(".")) return "the domain has no dot";
  return "not an email address shape";
}

export const email: FormatChecker = {
  name: "lowercase, no spaces, one @ and a dotted domain",
  check(value) {
    const c = emailCandidate(value);
    if (!isEmail(c)) return { status: "flag", reason: emailProblem(value) };
    const domain = c.slice(c.lastIndexOf("@") + 1);
    const typo = MAIL_DOMAIN_TYPOS[domain];
    if (typo) return { status: "flag", reason: `the domain ${domain} looks like a typo of ${typo}` };
    return c === value ? { status: "standard" } : { status: "fixable", fixed: c };
  },
  describeChange(from) {
    const kinds: string[] = [];
    const t = from.trim();
    if (t !== from) kinds.push("spaces at the ends");
    if (/^mailto:/i.test(t)) kinds.push("mailto: prefix");
    if (/<[^<>]+>\s*$/.test(t)) kinds.push("a name around the address");
    if (/\s@|@\s/.test(t)) kinds.push("spaces around the @");
    if (/@[^@]*,/.test(t)) kinds.push("a comma for a dot");
    if (/[A-Z]/.test(t.replace(/^mailto:/i, "").replace(/^.*</, ""))) kinds.push("capitals");
    return { from: kinds.length ? kinds.join(", ") : "other spacing", to: "lowercase address" };
  },
};

/** Company name, as profile counts it: a name all in capitals is fixable when
 * the company_name fix would re-case it, with the rules file's keep_capitals,
 * and flag-only when every word is one the fix leaves alone. So profile's
 * fixable count is the number of rows the fix would change. */
export function companyNameCount(keep: string[] = []): FormatChecker {
  return {
    name: "title case",
    check(value) {
      const flagged = titleCaseName.check(value);
      if (flagged.status !== "flag") return flagged;
      const fixed = recaseCompanyName(value, keep);
      if (fixed === value) return flagged;
      const initials = possibleInitials(value, keep);
      return initials ? { status: "flag", reason: initialsReason(initials) } : { status: "fixable", fixed };
    },
  };
}

/** Column name to checker. Lookup is case-insensitive on the column name. */
const CHECKERS: Record<string, FormatChecker> = {
  phone: ukPhone,
  postcode: ukPostcode,
  company_name: titleCaseName,
  email,
};

export function checkerFor(column: string, keepCapitals: string[] = []): FormatChecker | null {
  if (column.toLowerCase() === "company_name") return companyNameCount(keepCapitals);
  return CHECKERS[column.toLowerCase()] ?? null;
}
