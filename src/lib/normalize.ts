// Low-level, pure value transforms. Both the profiler (which detects problems)
// and the fixes (which apply changes) call into these, so what we flag and what
// we fix are guaranteed to be the same logic.

export const BLANK_TOKENS = new Set([
  "n/a",
  "na",
  "null",
  "nil",
  "none",
  "-",
  "--",
  "—",
  "?",
  "#n/a",
  "(blank)",
  "undefined",
]);

export function isBlank(v: string): boolean {
  return v.trim() === "";
}

export function isBlankToken(v: string): boolean {
  return BLANK_TOKENS.has(v.trim().toLowerCase());
}

/** Trim ends and collapse runs of internal whitespace to a single space. */
export function trimValue(v: string): string {
  return v.replace(/\s+/g, " ").trim();
}

export function needsTrim(v: string): boolean {
  return v !== "" && v !== trimValue(v);
}

// Domain must be real labels separated by dots, each with at least one
// non-dot character, so truncated junk like "tomh@a..." is rejected.
// One @. The local part can't start or end with a dot or hold two in a row.
// Each domain label is letters, digits or hyphens and can't start or end with
// a hyphen; the last label is at least two letters (or punycode, xn--).
// Unicode letters are allowed.
const EMAIL_RE =
  /^(?!\.)(?!.*\.\.)[^\s@]+(?<!\.)@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)$/iu;
const NUMBER_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const BOOL_VALUES = new Set(["true", "false", "yes", "no", "y", "n", "0", "1"]);

// Characters no real address has, that a spreadsheet formula needs: an
// "address" like =HYPERLINK("http://x?"&A1)@x.com must never pass as fixable.
const FORMULA_START = /^[=+\-@]/;
const FORMULA_CHARS = /[()"]/;

export function isEmail(v: string): boolean {
  const t = v.trim();
  if (FORMULA_START.test(t) || FORMULA_CHARS.test(t)) return false;
  return EMAIL_RE.test(t);
}

// A column "looks like emails" when most non-blank values contain an @. This is
// the gate that matters on MESSY files: enough broken addresses drag a column's
// inferred type down to "text", and email-specific handling (lowercase, repair,
// dedupe-by-email, outlier checks) must still apply there, or the mess itself
// switches off the protections.
export function isEmailish(values: string[]): boolean {
  const nonBlank = values.filter((v) => v.trim() !== "");
  if (nonBlank.length === 0) return false;
  return nonBlank.filter((v) => v.includes("@")).length / nonBlank.length >= 0.5;
}

// Repair the mechanical email typos that actually show up in CRM exports:
// "sarah@@outlook.com", "jane AT acme.com", "mike @ gmail.com",
// "hannah@twilio,com". We only ever USE the result when it turns an invalid
// address into a valid one, so genuinely broken/truncated emails are left alone.
export function repairEmail(v: string): string {
  let s = v.trim().replace(/\s+/g, " ");
  if (!s.includes("@")) {
    s = s.replace(/\s+at\s+/gi, "@").replace(/\s+dot\s+/gi, ".");
  }
  s = s.replace(/@{2,}/g, "@"); // collapse @@ -> @
  s = s.replace(/\s*@\s*/g, "@"); // strip spaces around @
  s = s.replace(/,/g, "."); // comma-for-dot typo (gated on validity by caller)
  s = s.replace(/\s*\.\s*/g, "."); // strip spaces around dots
  return s.trim();
}
export function isNumberLike(v: string): boolean {
  return NUMBER_RE.test(v.trim());
}

// Strip thousands separators so a number column reads consistently
// ("1,000" -> "1000"). Only meaningful for values that are already numeric.
export function normalizeNumber(v: string): string {
  // Strip commas first, then trim: trimming first could leave a stray space
  // once a comma is removed, which would make the function non-idempotent.
  return v.replace(/,/g, "").trim();
}
export function needsNumberNormalize(v: string): boolean {
  return isNumberLike(v) && v.includes(",");
}

// --- Excel scientific notation ----------------------------------------------
// Excel rewrites long numbers (phones, IDs) as scientific notation when a CSV
// round-trips through it: 447911123456 becomes "4.47911E+11". Detection is
// broad (anything exponent-shaped, so it can be flagged for review); expansion
// is deliberately narrow (only when no digit was lost, so we never invent data).

const SCI_NOTATION_RE = /^-?\d(?:\.\d+)?[eE][+-]?\d{1,3}$/;

export function isScientificNotation(v: string): boolean {
  return SCI_NOTATION_RE.test(v.trim());
}

/**
 * Re-expand a scientific-notation value to its full digit string, or null when
 * that can't be done without inventing digits. Safe only when the mantissa
 * spells out every digit of the integer (fraction length == exponent): in
 * "4.47911E+11" the exponent says 12 digits but the mantissa gives 6, so the
 * missing 6 were lost to Excel's display truncation and are unrecoverable.
 * "4.47911123456E+11" (fraction length 11 == exponent) expands losslessly.
 * Also rejected: negative exponents (decimals, never a phone/ID), values with
 * more than 15 significant digits (beyond Excel's own precision, so the source
 * value was already corrupt), and a zero lead digit (Excel never writes it).
 */
export function expandScientific(v: string): string | null {
  const m = v.trim().match(/^(-?)(\d)(?:\.(\d+))?[eE]\+?(\d{1,3})$/);
  if (!m) return null;
  const [, sign, lead, frac = "", expStr] = m;
  if (lead === "0") return null;
  if (frac.length !== Number(expStr)) return null;
  const digits = lead + frac;
  if (digits.length > 15) return null;
  return sign + digits;
}
export function isBooleanLike(v: string): boolean {
  return BOOL_VALUES.has(v.trim().toLowerCase());
}

// --- Dates -----------------------------------------------------------------
// We support the formats that actually show up in CRM exports: ISO, numeric
// slash/dash dates, and day-month-name dates. We return both an ISO string and
// the surface "shape" so the profiler can count how many distinct formats a
// column mixes.

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

export type ParsedDate = { iso: string; shape: string } | null;

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function daysInMonth(y: number, m: number): number {
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

function buildIso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || y < 1000 || y > 9999) return null;
  // Reject impossible calendar dates (e.g. 2024-02-30) so they surface as
  // outliers rather than being silently "normalised" into a fake date.
  if (d < 1 || d > daysInMonth(y, m)) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * @param dayFirst when a numeric date is ambiguous (both parts <= 12), assume
 * day-first (UK/European). Detected per-column by the profiler.
 */
export function parseDate(raw: string, dayFirst: boolean): ParsedDate {
  const v = raw.trim();
  if (v === "") return null;

  // ISO: 2024-03-09 (optionally with time)
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) {
    const iso = buildIso(+m[1], +m[2], +m[3]);
    return iso ? { iso, shape: "YYYY-MM-DD" } : null;
  }

  // Year-first with slashes or dots: 2024/03/09. Unambiguous (only a year has
  // four digits up front), so it must be recognised as valid, not outliered.
  m = v.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
  if (m) {
    const iso = buildIso(+m[1], +m[2], +m[3]);
    return iso ? { iso, shape: "YYYY/MM/DD" } : null;
  }

  // Numeric slash/dash: 09/03/2024, 9-3-24
  m = v.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (m) {
    let a = +m[1];
    let b = +m[2];
    let y = +m[3];
    if (y < 100) y += y < 50 ? 2000 : 1900;
    let day: number, mon: number;
    if (a > 12 && b <= 12) {
      day = a; mon = b;
    } else if (b > 12 && a <= 12) {
      mon = a; day = b;
    } else {
      // ambiguous — follow the column's detected convention
      day = dayFirst ? a : b;
      mon = dayFirst ? b : a;
    }
    const iso = buildIso(y, mon, day);
    return iso ? { iso, shape: dayFirst ? "DD/MM/YYYY" : "MM/DD/YYYY" } : null;
  }

  // Day month-name year: 9 Mar 2024, 09 March 2024, Mar 9 2024, Mar 9, 2024
  const cleaned = v.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  const parts = cleaned.split(" ");
  if (parts.length === 3) {
    const [p0, p1, p2] = parts;
    const monKey0 = p0.slice(0, 4).toLowerCase().replace(/[^a-z]/g, "");
    const monKey1 = p1.slice(0, 4).toLowerCase().replace(/[^a-z]/g, "");
    // "9 Mar 2024"
    if (/^\d{1,2}$/.test(p0) && MONTHS[monKey1.slice(0, 3)] != null && /^\d{2,4}$/.test(p2)) {
      const iso = buildIso(+p2 < 100 ? +p2 + 2000 : +p2, MONTHS[monKey1.slice(0, 3)], +p0);
      return iso ? { iso, shape: "D Mon YYYY" } : null;
    }
    // "Mar 9 2024"
    if (MONTHS[monKey0.slice(0, 3)] != null && /^\d{1,2}$/.test(p1) && /^\d{2,4}$/.test(p2)) {
      const iso = buildIso(+p2 < 100 ? +p2 + 2000 : +p2, MONTHS[monKey0.slice(0, 3)], +p1);
      return iso ? { iso, shape: "Mon D YYYY" } : null;
    }
  }

  return null;
}

// --- Country canonicalisation ----------------------------------------------
// String similarity can't tell that "US" and "United States" are the same place,
// so value-level normalisation needs a knowledge base. This is a curated alias
// map for the countries that turn up most in CRM data. Conservative on purpose:
// only unambiguous aliases, so we never guess wrong.

const COUNTRY_ALIASES: Record<string, string[]> = {
  "United States": ["us", "usa", "u.s.", "u.s.a.", "america", "united states", "united states of america", "the united states"],
  "United Kingdom": ["uk", "u.k.", "gb", "g.b.", "britain", "great britain", "united kingdom"],
  "Canada": ["ca", "can", "canada"],
  "Australia": ["au", "aus", "australia"],
  "Germany": ["de", "ger", "deu", "germany", "deutschland"],
  "France": ["fr", "fra", "france"],
  "Spain": ["es", "esp", "spain", "españa", "espana"],
  "Italy": ["it", "ita", "italy", "italia"],
  "Netherlands": ["nl", "nld", "netherlands", "the netherlands", "holland"],
  "Ireland": ["ie", "irl", "ireland"],
  "India": ["in", "ind", "india"],
  "New Zealand": ["nz", "nzl", "new zealand"],
  "Brazil": ["br", "bra", "brazil", "brasil"],
  "Mexico": ["mx", "mex", "mexico", "méxico"],
  "Japan": ["jp", "jpn", "japan"],
  "China": ["cn", "chn", "china"],
  "Switzerland": ["ch", "che", "switzerland"],
  "Sweden": ["se", "swe", "sweden"],
};

const COUNTRY_LOOKUP = new Map<string, string>();
for (const [canon, aliases] of Object.entries(COUNTRY_ALIASES)) {
  for (const a of aliases) COUNTRY_LOOKUP.set(a, canon);
}

/** Canonical country name for a value, or null if it isn't a recognised alias. */
export function canonicalCountry(v: string): string | null {
  const key = v.trim().toLowerCase().replace(/\.$/, "");
  return COUNTRY_LOOKUP.get(key) ?? COUNTRY_LOOKUP.get(v.trim().toLowerCase()) ?? null;
}

// Canonical country names (the common ~120) so we can RECOGNISE a country
// column even when the values are already proper names, not aliases. Alias
// normalisation still uses COUNTRY_ALIASES above; this is for type detection
// and outlier checks.
const COUNTRY_NAMES = new Set(
  [
    "Afghanistan","Albania","Algeria","Andorra","Angola","Argentina","Armenia","Australia","Austria",
    "Azerbaijan","Bahamas","Bahrain","Bangladesh","Barbados","Belarus","Belgium","Belize","Benin",
    "Bhutan","Bolivia","Bosnia and Herzegovina","Botswana","Brazil","Brunei","Bulgaria","Burkina Faso",
    "Burundi","Cambodia","Cameroon","Canada","Cape Verde","Chad","Chile","China","Colombia","Comoros",
    "Congo","Costa Rica","Croatia","Cuba","Cyprus","Czech Republic","Czechia","Denmark","Djibouti",
    "Dominica","Dominican Republic","Ecuador","Egypt","El Salvador","Estonia","Eswatini","Ethiopia",
    "Fiji","Finland","France","Gabon","Gambia","Georgia","Germany","Ghana","Greece","Greenland",
    "Grenada","Guatemala","Guinea","Guyana","Haiti","Honduras","Hungary","Iceland","India","Indonesia",
    "Iran","Iraq","Ireland","Israel","Italy","Jamaica","Japan","Jordan","Kazakhstan","Kenya","Kiribati",
    "Kosovo","Kuwait","Kyrgyzstan","Laos","Latvia","Lebanon","Lesotho","Liberia","Libya","Liechtenstein",
    "Lithuania","Luxembourg","Madagascar","Malawi","Malaysia","Maldives","Mali","Malta","Mauritania",
    "Mauritius","Mexico","Micronesia","Moldova","Monaco","Mongolia","Montenegro","Morocco","Mozambique",
    "Myanmar","Namibia","Nepal","Netherlands","New Zealand","Nicaragua","Niger","Nigeria","North Korea",
    "North Macedonia","Norway","Oman","Pakistan","Palau","Panama","Papua New Guinea","Paraguay","Peru",
    "Philippines","Poland","Portugal","Qatar","Romania","Russia","Rwanda","Samoa","San Marino",
    "Saudi Arabia","Senegal","Serbia","Seychelles","Sierra Leone","Singapore","Slovakia","Slovenia",
    "Somalia","South Africa","South Korea","South Sudan","Spain","Sri Lanka","Sudan","Suriname","Sweden",
    "Switzerland","Syria","Taiwan","Tajikistan","Tanzania","Thailand","Togo","Tonga","Trinidad and Tobago",
    "Tunisia","Turkey","Turkmenistan","Tuvalu","Uganda","Ukraine","United Arab Emirates","United Kingdom",
    "United States","Uruguay","Uzbekistan","Vanuatu","Venezuela","Vietnam","Yemen","Zambia","Zimbabwe",
  ].map((c) => c.toLowerCase()),
);

/** Whether a value reads as a country (a known alias or a canonical name). */
export function isCountry(v: string): boolean {
  const t = v.trim().toLowerCase();
  if (t === "") return false;
  return canonicalCountry(v) !== null || COUNTRY_NAMES.has(t);
}

// --- Postcodes -------------------------------------------------------------
// Conservative postcode recognition for the three formats that turn up most in
// CRM data: US ZIP, UK, and Canadian. Detection is gated on a name hint by the
// profiler so a column of plain 5-digit numbers isn't mistaken for ZIPs.
const ZIP_US = /^\d{5}(-\d{4})?$/;
// A 3-4 digit number in a ZIP column is almost always a ZIP whose leading
// zero(s) were dropped when it was stored as a number (e.g. 9539 -> 09539).
const ZIP_US_SHORT = /^\d{3,4}$/;
const POST_UK = /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$/;
const POST_CA = /^[A-Za-z]\d[A-Za-z]\s*\d[A-Za-z]\d$/;

export function looksLikePostcode(v: string): boolean {
  const t = v.trim();
  return ZIP_US.test(t) || ZIP_US_SHORT.test(t) || POST_UK.test(t) || POST_CA.test(t);
}

/** Canonicalise postcodes: restore dropped leading zeros on US ZIPs, and put
 * UK/CA codes in a consistent case/spacing. Returns "" if not a postcode. */
export function normalizePostcode(v: string): string {
  const t = v.trim();
  if (ZIP_US.test(t)) return t;
  if (ZIP_US_SHORT.test(t)) return t.padStart(5, "0"); // 9539 -> 09539
  const compact = t.replace(/\s+/g, "").toUpperCase();
  if (POST_UK.test(t) || POST_CA.test(t)) {
    return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
  }
  return "";
}

export function needsPostcodeNormalize(v: string): boolean {
  const n = normalizePostcode(v);
  return n !== "" && n !== v.trim();
}

// --- Money stored as text --------------------------------------------------
// "$780,000,000" / "£1,234.56" are numbers wearing a costume. They don't parse
// as numbers (the symbol breaks it), so without this they'd silently pass as
// clean text. We flag them and can strip to a plain number for import.
// Commas only as real thousands groups (1,234,567). "€12,50" is a decimal
// comma: stripping the comma would make it 1250, a hundred times too much, so
// it isn't treated as an amount Sift can convert.
const CURRENCY_RE = /^[$£€¥]\s?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
export function isCurrencyText(v: string): boolean {
  return CURRENCY_RE.test(v.trim());
}
export function stripCurrency(v: string): string {
  return v.trim().replace(/[$£€¥,\s]/g, "");
}

// --- URL / profile-link canonicalisation -----------------------------------
// "Website" / "LinkedIn" / "Domain" columns arrive with mixed protocols, www,
// host casing and trailing slashes ("HTTPS://WWW.Acme.com/Team/", "acme.com").
// Canonicalise to one comparable form: drop the scheme and any leading www,
// lowercase the HOST only (paths can be case-sensitive), drop trailing slashes.
const URL_HOST_CHAR = /^[a-z0-9.-]+$/i;
export function normalizeUrl(v: string): string {
  let s = v.trim();
  if (s === "") return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ""); // strip scheme (http://, https://)
  s = s.replace(/^www\./i, ""); // strip a leading www.
  const slash = s.indexOf("/");
  let host = slash === -1 ? s : s.slice(0, slash);
  const path = (slash === -1 ? "" : s.slice(slash)).replace(/\/+$/, "");
  if (!URL_HOST_CHAR.test(host)) return v.trim(); // not host-shaped (e.g. an email): leave alone
  host = host.toLowerCase();
  return host + path;
}
export function needsUrlNormalize(v: string): boolean {
  const n = normalizeUrl(v);
  return n !== "" && n !== v.trim();
}

// --- Citation / footnote cruft ---------------------------------------------
// Wikipedia-style exports carry "[1]", "[4][a]", and footnote daggers (†, ‡, *).
// CRITICAL: only strip brackets that are actually citation refs (a number, a
// single letter, a roman numeral, or "note N"). Bracketed DATA, e.g. category
// arrays like "[KADIN]" or "[ERKEK, COCUK, KADIN]", must be left completely
// alone, otherwise we would wipe an entire column. And a strip must never turn a
// non-empty value into an empty one.
const CITATION_BRACKET = "\\[\\s*(?:\\d{1,4}|[a-z]|[ivxlcdm]{1,5}|note\\s*\\d+)\\s*\\]";
export function hasCitationCruft(v: string): boolean {
  return new RegExp(CITATION_BRACKET, "i").test(v) || /[†‡]/.test(v) || /\*+\s*$/.test(v.trim());
}
export function stripCitations(v: string): string {
  const original = v.trim();
  const s = original
    .replace(new RegExp(CITATION_BRACKET, "gi"), "")
    .replace(/[†‡]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*\*+$/, "")
    .trim();
  // Safety net: never destroy a whole value.
  return s === "" && original !== "" ? original : s;
}

// --- Phone numbers ---------------------------------------------------------
// CRM exports carry phones in every shape: "(522)382-8559", "449.977.1729x282",
// "+1-268-822-6332x26814", "1974876994". We normalize to a consistent form (a
// leading + when the number is clearly international or NANP, plain digits
// otherwise) and keep any extension. Without a known country we never invent a
// country code for a bare national number, so the transform stays honest.

const PHONE_CHARS_RE = /^[+()\d\s.\-–]+$/;
const PHONE_EXT_RE = /\s*(?:ext|extension|x)\.?\s*(\d{1,7})\s*$/i;

export type ParsedPhone = { e164: string; ext: string };

export function parsePhone(v: string): ParsedPhone | null {
  const raw = (v ?? "").trim();
  if (raw === "") return null;
  // A real calendar date (2024-01-15, 15/01/2024) is never a phone number,
  // even though its digits would fit one. Without this, a date column with one
  // bad value fell under the date threshold and was "normalised" to 20240115.
  if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(raw) && parseDate(raw, true) !== null) return null;
  let ext = "";
  let main = raw;
  const em = raw.match(PHONE_EXT_RE);
  if (em) {
    ext = em[1];
    main = raw.slice(0, em.index).trim();
  }
  if (main === "" || !PHONE_CHARS_RE.test(main)) return null;
  const intl = /^\s*\+/.test(main) || /^\s*0{2}/.test(main);
  let digits = main.replace(/\D/g, "");
  if (/^00/.test(digits)) digits = digits.slice(2); // 00 = international access prefix
  if (digits.length < 7 || digits.length > 15) return null;
  let e164: string;
  if (intl) e164 = `+${digits}`;
  // 11 digits starting with 1 is a US/Canada number only when it is written
  // like one (1-555-123-4567, 1 (555) 123 4567). Bare, it could as well be a
  // Chinese mobile (13800007919), so it is left as digits, not guessed +1.
  else if (digits.length === 11 && digits.startsWith("1") && /^1[\s.-]+\(?[2-9]\d{2}\)?[\s.-]*[2-9]\d{2}[\s.-]*\d{4}$|^1\s*\([2-9]\d{2}\)\s*[2-9]\d{2}[\s.-]*\d{4}$/.test(main)) e164 = `+${digits}`; // NANP
  else e164 = digits; // national number, unknown country: leave as digits
  return { e164, ext };
}

/** Canonical phone string, or "" if it can't be parsed as a phone. */
export function normalizePhone(v: string): string {
  const p = parsePhone(v);
  if (!p) return "";
  return p.ext ? `${p.e164} ext. ${p.ext}` : p.e164;
}

export function looksLikePhone(v: string): boolean {
  return parsePhone(v) !== null;
}

export function needsPhoneNormalize(v: string): boolean {
  const norm = normalizePhone(v);
  return norm !== "" && norm !== v.trim();
}

/** A column "is phones" when most non-blank values parse as phone numbers. */
export function isPhoneColumn(values: string[]): boolean {
  const nb = values.filter((x) => x.trim() !== "");
  if (nb.length < 3) return false;
  const sample = nb.slice(0, 200);
  return sample.filter(looksLikePhone).length / sample.length >= 0.7;
}

// --- Mojibake (UTF-8 read as cp1252/Latin-1) ---------------------------------
// CRM exports that went through a wrong-encoding hop carry "JosÃ©" for "José"
// and "â€™" for a right quote. The repair is the classic reinterpretation:
// map each character back to the byte it was misread from (cp1252, which is
// what Excel and Windows actually use, covers the €/™/quote range Latin-1
// lacks), then decode those bytes strictly as UTF-8. The strict decode throws
// on invalid sequences, so legitimate text like "SÃO PAULO" survives untouched.
const MOJIBAKE_MARKER = /Ã|Â|â€/;

// cp1252's 0x80-0x9F block, keyed by the character it displays as.
const CP1252_BYTES = new Map<string, number>([
  ["€", 0x80], ["‚", 0x82], ["ƒ", 0x83], ["„", 0x84],
  ["…", 0x85], ["†", 0x86], ["‡", 0x87], ["ˆ", 0x88],
  ["‰", 0x89], ["Š", 0x8a], ["‹", 0x8b], ["Œ", 0x8c],
  ["Ž", 0x8e], ["‘", 0x91], ["’", 0x92], ["“", 0x93],
  ["”", 0x94], ["•", 0x95], ["–", 0x96], ["—", 0x97],
  ["˜", 0x98], ["™", 0x99], ["š", 0x9a], ["›", 0x9b],
  ["œ", 0x9c], ["ž", 0x9e], ["Ÿ", 0x9f],
]);

export function repairMojibake(v: string): string {
  if (!MOJIBAKE_MARKER.test(v)) return v;
  const bytes = new Uint8Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    const byte = CP1252_BYTES.get(ch) ?? ch.charCodeAt(0);
    if (byte > 0xff) return v; // a char no single byte could have produced
    bytes[i] = byte;
  }
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (decoded !== v && decoded.length < v.length) return decoded;
  } catch {
    // not valid UTF-8 bytes, so not mojibake: leave the value alone
  }
  return v;
}

export function hasMojibake(v: string): boolean {
  return repairMojibake(v) !== v;
}

// --- Garbled / suspicious text ---------------------------------------------
// Detects corruption that no deterministic fix can safely repair: a digit
// embedded in letters ("Tho8mas"), 3+ identical letters in a row, or a doubled
// PAIR sitting back-to-back ("KKeevvin", "JJoonnes"). We FLAG these (so the
// score is honest and they surface for review) rather than silently "fixing"
// them into plausible-looking non-names. A single natural double letter (dee,
// bill, aaron) is NOT corruption and must never be flagged.
export function looksGarbled(v: string): boolean {
  const t = (v ?? "").trim();
  if (t === "") return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F\uFFFD]/.test(v)) return true; // control / replacement chars
  if (/[\p{L}]\d|\d[\p{L}]/u.test(t)) return true; // digit fused to letters
  if (/([a-zA-Z])\1\1/.test(t)) return true; // 3+ same letter in a row
  // A doubled PAIR: two doubled letters back-to-back ("KKee", "JJoo"). A single
  // natural double per word (dee, bill, aaron, anne, harry) is left alone, so
  // real names stop reading as garbled.
  return /([a-zA-Z])\1([a-zA-Z])\2/.test(t);
}

/** A column is "name-ish" when most non-blank values are purely alphabetic
 * (letters, spaces, apostrophes, hyphens, dots). Used to scope garbled-text
 * detection so we never flag UUIDs, addresses, or IDs that legitimately mix
 * letters and digits. */
export function isNameishColumn(values: string[]): boolean {
  const nb = values.filter((x) => x.trim() !== "");
  if (nb.length < 3) return false;
  const sample = nb.slice(0, 300);
  const alpha = sample.filter((v) => /^[\p{L}][\p{L}'’.\-\s]*$/u.test(v.trim())).length;
  return alpha / sample.length >= 0.7;
}

// --- Fingerprint clustering ------------------------------------------------
// A "fingerprint" collapses a value to its essence: lowercased, punctuation
// stripped, words sorted and de-spaced. Values that share a fingerprint are
// near-duplicates ("Acme Inc", "Acme, Inc.", "INC Acme") even though plain
// string similarity or case-folding wouldn't unify them.

export function fingerprint(v: string): string {
  return v
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");
}

// Common company legal-form tokens folded to one canonical spelling, so
// "Globex Corp" and "Globex Corporation", or "Acme Inc" and "Acme
// Incorporated", cluster together. Applied only to non-leading tokens of a
// multi-word value, so a bare "Corp" never merges into "Corporation".
const LEGAL_FORMS = new Map<string, string>(
  Object.entries({
    corporation: "corp", corp: "corp",
    incorporated: "inc", incorporation: "inc", inc: "inc",
    limited: "ltd", ltd: "ltd",
    company: "co", co: "co",
    llc: "llc", llp: "llp", plc: "plc", gmbh: "gmbh",
  }),
);

// Like fingerprint but PRESERVES word order. Used by the "merge near-duplicate
// values" fix, which rewrites the surface value: it should unify punctuation,
// case, spacing and common company legal forms ("Acme, Inc." / "ACME INC" /
// "Acme Incorporated") but must NOT merge values that differ only by word order
// ("Sexton-Owens" vs "Owens-Sexton"), which are often genuinely different names.
export function clusterKey(v: string): string {
  const tokens = v
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // DROP non-leading legal-form tokens entirely (not just canonicalise them), so
  // a bare base name folds together with the same name carrying a suffix:
  // "Initech" and "Initech LLC" both key to "initech", the same way "Globex
  // Corp" and "Globex Corporation" already agreed. Only non-leading tokens are
  // dropped, and only while a non-legal-form token survives, so a bare
  // "Corp"/"LLC" stays itself and nothing collapses to empty. Word order is
  // preserved, so "Sexton-Owens LLC" and "Owens-Sexton LLC" stay distinct.
  const base = tokens.filter((t, i) => i === 0 || !LEGAL_FORMS.has(t));
  return (base.length > 0 ? base : tokens).join(" ");
}

// --- Nickname canonicalisation ---------------------------------------------
// Maps common given-name nicknames to their formal form, so "Bob Smith" and
// "Robert Smith" can be reconciled. Only unambiguous mappings are included
// (e.g. "Jack" is left alone, it can be John or Jackson).

const NICKNAMES = new Map<string, string>(
  Object.entries({
    bob: "Robert", bobby: "Robert", rob: "Robert", robbie: "Robert",
    mike: "Michael", mick: "Michael", mickey: "Michael",
    jim: "James", jimmy: "James", jamie: "James",
    bill: "William", billy: "William", will: "William", willy: "William",
    dick: "Richard", rick: "Richard", ricky: "Richard", rich: "Richard",
    dave: "David", davey: "David",
    steve: "Steven", stevie: "Steven",
    tom: "Thomas", tommy: "Thomas",
    tony: "Anthony",
    chris: "Christopher",
    matt: "Matthew",
    dan: "Daniel", danny: "Daniel",
    joe: "Joseph", joey: "Joseph",
    sam: "Samuel",
    ben: "Benjamin", benny: "Benjamin",
    ed: "Edward", eddie: "Edward", ted: "Edward",
    nick: "Nicholas",
    greg: "Gregory",
    andy: "Andrew", drew: "Andrew",
    fred: "Frederick", freddie: "Frederick",
    charlie: "Charles", chuck: "Charles",
    kate: "Katherine", katie: "Katherine", kathy: "Katherine",
    liz: "Elizabeth", beth: "Elizabeth", betty: "Elizabeth", eliza: "Elizabeth",
    sue: "Susan", suzie: "Susan",
    peggy: "Margaret", maggie: "Margaret", meg: "Margaret",
    cathy: "Catherine",
    jen: "Jennifer", jenny: "Jennifer",
    becky: "Rebecca",
    abby: "Abigail",
    gabe: "Gabriel",
    nate: "Nathaniel",
    pat: "Patrick",
    ron: "Ronald",
    don: "Donald",
    deb: "Deborah", debbie: "Deborah",
  }),
);

/** Canonical given name for a nickname token, or null. */
export function canonicalFirstName(token: string): string | null {
  return NICKNAMES.get(token.toLowerCase().replace(/[^a-z]/g, "")) ?? null;
}

/** Replace the first given-name token with its formal form, leaving the rest
 * (surname, etc.) untouched. */
export function canonicalizeName(value: string): string {
  const parts = value.split(/(\s+)/);
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].trim() === "") continue;
    const canon = canonicalFirstName(parts[i]);
    if (canon) parts[i] = canon;
    break; // only the first name token
  }
  return parts.join("");
}

export function needsCanonicalName(value: string): boolean {
  return value.trim() !== "" && canonicalizeName(value) !== value;
}

// Display helper: make removed whitespace visible in a before/after diff
// (otherwise "Ryan Taylor " -> "Ryan Taylor" reads as a no-op). Leading,
// trailing and 2+ internal spaces become middots.
export function revealWs(s: string): string {
  return s
    .replace(/^ +/, (m) => "·".repeat(m.length))
    .replace(/ +$/, (m) => "·".repeat(m.length))
    .replace(/ {2,}/g, (m) => "·".repeat(m.length));
}

// --- Casing ----------------------------------------------------------------

// Exported so the SQL engine (bigfile.ts) builds its casing from the SAME
// lists; the two engines must never disagree on what an acronym is.
export const CASE_EXCEPTIONS = new Set([
  "and", "or", "the", "of", "a", "an", "to", "in", "on",
  // Romance-language connectors that stay lowercase inside a name or company
  // ("Costa e Filhos Lda", "Marco de la Cruz", "Ludwig van Beethoven"). Only
  // applied to non-leading tokens, so a leading particle still capitalises.
  "e", "de", "da", "do", "dos", "das", "di", "del", "della",
  "van", "von", "der", "den", "y", "la", "le", "du",
]);

// Brand/tech tokens whose internal capitalisation is deliberate but which have
// the exact shape of a fat-fingered short name ("iOS" looks like "bOB"). A
// generic casing rule can't tell them apart, so we key them explicitly and map
// each to its canonical form (this both preserves a correct "iOS" and repairs a
// lowercase "ios"). Everything NOT listed here keeps flowing through the normal
// rules, so "bOB" is still repaired to "Bob".
const MIXED_CASE_BRANDS = new Map<string, string>(
  Object.entries({
    ios: "iOS", ipados: "iPadOS", macos: "macOS", tvos: "tvOS", watchos: "watchOS",
  }),
);

// Tokens that should stay ALL-CAPS through title-casing. Naive title case turns
// "CTO" into "Cto" and "Sexton-Owens LLC" into "Sexton-Owens Llc", which makes
// the output look worse than the input on exactly the values CRM lists are full
// of (job titles, company legal suffixes). Kept deliberately conservative: only
// tokens that are almost never a real lowercase English word in a name, title
// or company column, so we never uppercase an ordinary word by accident.
export const ACRONYMS = new Set([
  // C-suite / seniority
  "ceo", "cfo", "coo", "cto", "cio", "cmo", "cro", "cpo", "cxo", "cdo", "chro",
  "vp", "svp", "evp", "avp",
  // functions / departments
  "hr", "it", "pr", "qa", "ux", "ui", "seo", "sem", "crm", "erp", "saas",
  "b2b", "b2c", "sdr", "bdr",
  // legal entity suffixes that are conventionally all-caps. Inc / Ltd / Corp
  // read better title-cased ("Acme Inc"), so they are deliberately left out and
  // fall through to normal title-casing; they are still folded for clustering
  // via LEGAL_FORMS below.
  "llc", "llp", "plc",
]);

// Capitalize the first letter of a token AND any letter following an
// apostrophe, so names like O'Brien and D'Angelo survive intact. Uses the
// Unicode lowercase class (not ASCII a-z) so an accented first letter is
// capitalised too: "álvarez" -> "Álvarez", not left as "álvarez".
function capWord(w: string): string {
  return w.replace(/(^|['’])(\p{Ll})/gu, (_, sep, ch) => sep + ch.toUpperCase());
}

// A short ALL-CAPS token (2-3 letters, all uppercase) is treated as a deliberate
// acronym and left untouched ("Senior AE", "Head of RD"), rather than trying to
// enumerate every acronym. Guarded at the call site by whether the surrounding
// value has any lowercase, so an all-caps value like "ACME INC" or a shouty
// surname still gets title-cased.
function isShortAllCaps(w: string): boolean {
  return /^\p{Lu}{2,3}$/u.test(w);
}

// A word whose casing is deliberately mixed (RevOps, McDonald, iPhone) must
// survive title-casing untouched; lowering it first would mangle it into
// Revops / Mcdonald / Iphone. "Mixed" = an uppercase letter after the first
// character AND at least one lowercase letter, so ALL-CAPS (GARCIA) and
// all-lower (maria) still get properly cased, and typo-caps like "bOB"
// (no lowercase after the interior capital) still get repaired.
function isDeliberateMixedCase(w: string): boolean {
  if (/^[\p{Lu}].*[\p{Lu}]/u.test(w) && /[\p{Ll}]/u.test(w)) return true; // RevOps, O'Brien
  return /^[\p{Ll}][\p{Lu}].*[\p{Ll}]/u.test(w); // iPhone, eBay
}

export function toTitleCase(v: string): string {
  // One pass can change whether the value has a lowercase letter ("AAA a!"
  // gives "AAA A!", which a second pass would read as all caps). So run it
  // until it stops changing: cleaning a value twice must give the same result.
  // A word that leaves all caps never goes back, so this ends within 3 passes.
  let out = titleCaseOnce(v);
  for (let i = 0; i < 3; i++) {
    const next = titleCaseOnce(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

function titleCaseOnce(v: string): string {
  // Whether the whole value carries any lowercase letter. This decides how short
  // all-caps tokens are read: in a mixed-case value ("Senior AE") they are
  // acronyms to preserve; in an all-caps value ("ACME INC", "LEE") they are just
  // shouting and should be title-cased. A 2-letter token is always preserved so
  // a bare "AE" survives, since 2-letter English words are rare in these columns.
  const valueHasLower = /\p{Ll}/u.test(v);
  const words = v.split(/(\s+|-)/);
  return words
    .map((w, i) => {
      if (/^\s+$/.test(w) || w === "-" || w === "") return w;
      const brand = MIXED_CASE_BRANDS.get(w.toLowerCase());
      if (brand) return brand;
      if (isDeliberateMixedCase(w)) return w;
      const lw = w.toLowerCase();
      if (ACRONYMS.has(lw)) return lw.toUpperCase();
      if (i !== 0 && CASE_EXCEPTIONS.has(lw)) return lw;
      if (isShortAllCaps(w) && (w.length === 2 || valueHasLower)) return w;
      return capWord(lw);
    })
    .join("");
}
