import { makesFormula } from "./formula";
import type {
  ApplyResult,
  CellChange,
  ColumnProfile,
  Dataset,
  FixOp,
  FixSuggestion,
  RemovedRow,
} from "./types";
import {
  canonicalCountry,
  canonicalizeName,
  clusterKey,
  expandScientific,
  hasCitationCruft,
  isBlank,
  isBlankToken,
  isCurrencyText,
  isEmail,
  isEmailish,
  isNameishColumn,
  isNumberLike,
  hasMojibake,
  looksGarbled,
  looksLikePhone,
  needsCanonicalName,
  needsNumberNormalize,
  needsPhoneNormalize,
  needsPostcodeNormalize,
  needsTrim,
  needsUrlNormalize,
  normalizeNumber,
  normalizePhone,
  normalizePostcode,
  normalizeUrl,
  parseDate,
  parsePhone,
  repairMojibake,
  repairEmail,
  stripCitations,
  stripCurrency,
  toTitleCase,
  trimValue,
} from "./normalize";

// Group a column's values by fingerprint and pick a canonical surface form for
// each group. Shared by detection and application so they never disagree.
//
// Canonical choice: prefer a VALID form over an invalid one (never the reverse),
// then the most frequent. Without this, a fingerprint collision like
// "megan.hardy@acme.com" vs "megan.hardy@@acme.com" could rewrite the clean
// value into the broken one just because the typo was more common, which would
// break the core promise (clean only, never make data worse).
function clusterColumn(values: string[], isValid?: (form: string) => boolean): Map<string, string> {
  const groups = new Map<string, Map<string, number>>();
  for (const v of values) {
    if (v.trim() === "") continue;
    const fp = clusterKey(v);
    if (fp === "") continue;
    if (!groups.has(fp)) groups.set(fp, new Map());
    const forms = groups.get(fp)!;
    forms.set(v, (forms.get(v) ?? 0) + 1);
  }
  const canon = new Map<string, string>();
  for (const [fp, forms] of groups) {
    let best = "";
    let bestCount = -1;
    let bestValid = false;
    for (const [form, count] of forms) {
      const valid = isValid ? isValid(form) : true;
      const wins =
        (valid && !bestValid) || (valid === bestValid && count > bestCount);
      if (wins) {
        best = form;
        bestCount = count;
        bestValid = valid;
      }
    }
    canon.set(fp, best);
  }
  return canon;
}

function clusterValidity(values: string[]): ((form: string) => boolean) | undefined {
  return isEmailish(values) ? isEmail : undefined;
}

// --- Suggestion generation -------------------------------------------------
// Audit first: we only ever propose fixes the profile shows are needed, and we
// tell the user exactly how many cells/rows each one touches before they apply.

let idSeq = 0;
function nextId(): string {
  idSeq += 1;
  return `fix_${idSeq}`;
}

// What ordering the UNAMBIGUOUS slash/dash dates in a column actually prove: a
// value whose first part is > 12 proves day-first; a value whose second part is
// > 12 proves month-first. "none" means the column offers no such evidence (or
// gives conflicting evidence), so its ambiguous dates can't be read either way
// without guessing.
function dateOrderEvidence(values: string[]): "day" | "month" | "none" {
  let df = 0;
  let mf = 0;
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{2,4}$/);
    if (!m) continue;
    if (+m[1] > 12 && +m[2] <= 12) df++;
    else if (+m[2] > 12 && +m[1] <= 12) mf++;
  }
  if (df > 0 && mf === 0) return "day";
  if (mf > 0 && df === 0) return "month";
  return "none";
}

// A numeric slash/dash date whose two readings genuinely differ: both parts are
// 1-12 and not equal. "05/02/2026" is ambiguous (5 Feb vs 2 May); "05/05/2026"
// is not (same either way); "17/03/2026" is not (only one reading is a real date
// and dateOrderEvidence already pins it).
function isAmbiguousNumericDate(v: string): boolean {
  const m = v.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.]\d{2,4}$/);
  if (!m) return false;
  const a = +m[1];
  const b = +m[2];
  return a >= 1 && a <= 12 && b >= 1 && b <= 12 && a !== b;
}

const MON_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026-02-05" -> "5 Feb", so an ambiguous-date reason can show a human example.
function friendlyIso(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${+m[3]} ${MON_ABBR[+m[2] - 1]}` : iso;
}

// Dice coefficient over character bigrams, case-insensitive. Local copy (rather
// than importing readiness') to avoid a fixes -> readiness -> profile -> fixes
// import cycle. Used to spot enum typos ("actv" ~ "active").
function diceSim(a: string, b: string): number {
  const bigrams = (s: string) => {
    const t = s.toLowerCase().trim();
    const g: string[] = [];
    for (let i = 0; i < t.length - 1; i++) g.push(t.slice(i, i + 2));
    return g;
  };
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.length === 0 || B.length === 0) return a.toLowerCase().trim() === b.toLowerCase().trim() ? 1 : 0;
  const counts = new Map<string, number>();
  for (const g of B) counts.set(g, (counts.get(g) ?? 0) + 1);
  let inter = 0;
  for (const g of A) {
    const c = counts.get(g) ?? 0;
    if (c > 0) {
      inter++;
      counts.set(g, c - 1);
    }
  }
  return (2 * inter) / (A.length + B.length);
}

// Map rare near-miss values in a low-cardinality column to the common value they
// most resemble ("actv" -> "Active"). Only fires on enum-shaped columns (few
// distinct values, each repeated), never free text or names (high cardinality).
// Casing-only variants are left to the casing fix, not remapped here.
function enumTypoMap(values: string[]): Record<string, string> {
  const nonBlank = values.filter((v) => v.trim() !== "" && !isBlankToken(v));
  const counts = new Map<string, number>();
  for (const v of nonBlank) counts.set(v, (counts.get(v) ?? 0) + 1);
  const distinct = [...counts.keys()];
  // Low cardinality WITH real repetition is the enum signal. Names and notes are
  // high-cardinality (distinct ~= rows), so they never pass this gate.
  if (distinct.length < 2 || distinct.length > 12) return {};
  if (nonBlank.length < 6 || nonBlank.length < distinct.length * 2) return {};
  const common = distinct
    .filter((v) => (counts.get(v) ?? 0) >= 2)
    .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  if (common.length === 0) return {};
  const map: Record<string, string> = {};
  for (const v of distinct) {
    if ((counts.get(v) ?? 0) >= 2) continue; // v is itself a common value
    let best = "";
    let bestScore = 0;
    let isCaseVariant = false;
    for (const w of common) {
      if (v.toLowerCase() === w.toLowerCase()) {
        isCaseVariant = true; // just a casing variant of a common value
        break;
      }
      const s = diceSim(v, w);
      if (s > bestScore) {
        bestScore = s;
        best = w;
      }
    }
    if (!isCaseVariant && best && bestScore >= 0.5) map[v] = best;
  }
  return map;
}

export function suggestFixes(ds: Dataset, profiles: ColumnProfile[]): FixSuggestion[] {
  const out: FixSuggestion[] = [];

  for (const p of profiles) {
    if (p.whitespaceCount > 0) {
      out.push({
        op: { id: nextId(), type: "trim_whitespace", columnIndex: p.index },
        title: `Trim whitespace in “${p.name}”`,
        description: "Remove stray leading/trailing spaces and collapse double spaces.",
        affected: p.whitespaceCount,
        scope: "cell",
      });
    }
    if (p.blankTokenCount > 0) {
      out.push({
        op: { id: nextId(), type: "normalize_blanks", columnIndex: p.index },
        title: `Standardise blanks in “${p.name}”`,
        description: 'Turn placeholders like "N/A", "NULL" and "-" into true empty cells.',
        affected: p.blankTokenCount,
        scope: "cell",
      });
    }

    const colCells = ds.rows.map((r) => r[p.index] ?? "");

    // Mojibake: "JosÃ©" for "José", "â€™" for a right quote. Runs early so
    // casing and clustering see the repaired text. Only values whose bytes
    // genuinely decode as UTF-8 are counted; lookalikes are left alone.
    const mojibake = colCells.filter((v) => hasMojibake(v)).length;
    if (mojibake > 0) {
      out.push({
        op: { id: nextId(), type: "fix_mojibake", columnIndex: p.index },
        title: `Repair broken accents in “${p.name}”`,
        description:
          'Fix text that went through a wrong-encoding hop ("JosÃ©" becomes "José", "â€™" becomes a real apostrophe).',
        affected: mojibake,
        scope: "cell",
      });
    }

    // Citation / footnote cruft ([1], [4][a], †, ‡, *). Pushed before currency
    // so a value like "$229,100,000[b]" gets de-cited first, then de-currencied.
    const cruft = colCells.filter((v) => hasCitationCruft(v) && stripCitations(v) !== v).length;
    if (cruft > 0) {
      out.push({
        op: { id: nextId(), type: "strip_citations", columnIndex: p.index },
        title: `Remove citation marks in “${p.name}”`,
        description: "Strip reference brackets like [1] and footnote marks (†, ‡, *).",
        affected: cruft,
        scope: "cell",
      });
    }

    // Money stored as text ($780,000,000). Suggest when the column is mostly
    // currency, convert to a plain number for import.
    const nonBlankVals = colCells.filter((v) => v.trim() !== "" && !isBlankToken(v));
    const currencyCells = colCells.filter((v) => isCurrencyText(v)).length;
    if (currencyCells > 0 && nonBlankVals.length > 0 && currencyCells / nonBlankVals.length >= 0.4) {
      // If the column mixes currency symbols, the stripped numbers are no longer
      // comparable. We still strip (the import needs numbers), but say so.
      const symbols = new Set<string>();
      for (const v of colCells) {
        if (!isCurrencyText(v)) continue;
        const m = v.trim().match(/[$£€¥]/);
        if (m) symbols.add(m[0]);
      }
      const mixNote =
        symbols.size > 1
          ? ` Heads up: this column mixes currencies (${[...symbols].join(", ")}); the numbers will import but are not comparable.`
          : "";
      out.push({
        op: { id: nextId(), type: "strip_currency", columnIndex: p.index },
        title: `Convert money to numbers in “${p.name}”`,
        description:
          "Strip currency symbols and separators so values import as numbers ($1,000 becomes 1000)." + mixNote,
        affected: currencyCells,
        scope: "cell",
        // Stripping mixed currencies loses which value was which, so it is
        // never part of "Approve safe fixes": the person ticks it on purpose.
        ...(symbols.size > 1 ? { optIn: true } : {}),
      });
    }
    // Email-ish matters as much as email-typed: enough broken addresses drag a
    // column's inferred type down to "text", and title-casing must NEVER reach
    // an email column through that side door.
    const emailish = p.inferredType === "email" || isEmailish(colCells);
    if (emailish) {
      // Emails are case-insensitive and CRMs store them lowercase. Title-casing
      // an email ("Bob.rich@acme.com") is wrong and would look broken on import,
      // so email columns get lowercased instead. Applies to any non-lowercase
      // address, not just multi-casing groups.
      const lowerAffected = colCells.filter(
        (v) => v.trim() !== "" && v !== v.toLowerCase(),
      ).length;
      if (lowerAffected > 0) {
        out.push({
          op: { id: nextId(), type: "standardize_case", columnIndex: p.index, params: { style: "lower" } },
          title: `Lowercase emails in “${p.name}”`,
          description:
            "Email addresses are case-insensitive. Set them all to lowercase so they match, dedupe and import cleanly.",
          affected: lowerAffected,
          scope: "cell",
        });
      }
    } else if (p.inferredType === "text") {
      // A uniformly single-cased NAME column ("sinead o'brien", "angus mcdonald")
      // has no casing VARIANT to trip the usual trigger, yet still ships wrong-
      // cased. Detect it directly for name-ish columns so those files don't leave
      // with lowercase names. The usual multi-casing trigger still applies too.
      const nonEmpty = colCells.filter((v) => v.trim() !== "");
      const nameish = isNameishColumn(colCells);
      const allLower = nonEmpty.length > 0 && nonEmpty.every((v) => v === v.toLowerCase());
      const allUpper = nonEmpty.length > 0 && nonEmpty.every((v) => v === v.toUpperCase());
      const singleCaseNames = nameish && (allLower || allUpper);
      if (p.caseVariantCount > 0 || singleCaseNames) {
        // affected = the cells the fix actually rewrites (toTitleCase changes them),
        // not just cells in multi-casing groups. caseVariantCount under-counted the
        // singletons it also fixes (e.g. a lone "mARIA" -> "Maria").
        const caseAffected = colCells.filter((v) => v.trim() !== "" && toTitleCase(v) !== v).length;
        // Title Case is right for people's and companies' names. Anywhere else
        // it breaks acronyms and codes (NYC to Nyc, VIP to Vip, TBD to Tbd,
        // websites, notes), so there it's the person's call, never "safe". A
        // web address or code column is never title-cased at all.
        // People's names only: a company's casing is its own (IBM, easyJet).
        const nameHeader = /(^|[\s_-])(first|last|full|given|family|contact|customer|person|member|guest)?[\s_-]?name$|^name$|surname|forename/i.test(p.name) &&
          !/company|organi[sz]ation|employer|account|product|business|brand|file/i.test(p.name);
        const webOrCode = /url|website|web\b|domain|link|code|sku|\bid\b/i.test(p.name) ||
          nonEmpty.filter((v) => /^[^\s]+\.[a-z]{2,}(\/\S*)?$/i.test(v.trim())).length / Math.max(1, nonEmpty.length) >= 0.5;
        if (caseAffected > 0 && !webOrCode) {
          out.push({
            op: { id: nextId(), type: "standardize_case", columnIndex: p.index, params: { style: "title" } },
            title: `Standardise casing in “${p.name}”`,
            description: singleCaseNames
              ? `Names are all ${allLower ? "lowercase" : "uppercase"}. Set them to Title Case.`
              : "The same value appears under different casing. Set them all to Title Case.",
            affected: caseAffected,
            scope: "cell",
            ...(nameHeader ? {} : { optIn: true }),
          });
        }
      }
    }

    // Nickname canonicalisation for FIRST-name columns (Bob -> Robert). Opt-in
    // and shown with a full diff. Gated off surname columns: "Rich" is a valid
    // last name and must never be "corrected" to "Richard".
    const isFirstNameCol =
      /\bname\b|first|given|forename|contact/i.test(p.name) &&
      !/\b(last|surname|sur|family|maiden|second)\b/i.test(p.name);
    if (p.inferredType === "text" && isFirstNameCol) {
      const nameCells = ds.rows.map((r) => r[p.index] ?? "");
      const affected = nameCells.filter((v) => needsCanonicalName(v)).length;
      if (affected > 0) {
        out.push({
          op: { id: nextId(), type: "canonicalize_names", columnIndex: p.index },
          title: `Standardise first names in “${p.name}”`,
          description:
            "Map common nicknames to their formal form (Bob to Robert, Mike to Michael). Review first, not everyone wants this.",
          affected,
          scope: "cell",
          optIn: true,
        });
      }
    }

    // Repair broken emails (double @, " AT ", stray spaces, comma-for-dot) in
    // any email column. Only counts cells we can turn back into a valid address;
    // truncated/garbage ones are left alone and stay flagged in the outliers log.
    const looksEmail = emailish || /\be-?mail\b/i.test(p.name);
    if (looksEmail) {
      const emailCells = ds.rows.map((r) => r[p.index] ?? "");
      const repairable = emailCells.filter((v) => {
        if (v.trim() === "" || isEmail(v)) return false;
        const fixed = repairEmail(v);
        return fixed !== v && isEmail(fixed);
      }).length;
      if (repairable > 0) {
        out.push({
          op: { id: nextId(), type: "fix_emails", columnIndex: p.index },
          title: `Fix broken emails in “${p.name}”`,
          description:
            'Repair common email typos: double @, " at " instead of @, stray spaces, and comma-for-dot.',
          affected: repairable,
          scope: "cell",
        });
      }
    }

    // Consistent number formatting: drop thousands separators in number columns
    // so "1,000" and "1000" don't read as different values.
    if (p.inferredType === "number") {
      const numCells = ds.rows.map((r) => r[p.index] ?? "");
      const affected = numCells.filter(
        (v) => v.trim() !== "" && needsNumberNormalize(v),
      ).length;
      if (affected > 0) {
        out.push({
          op: { id: nextId(), type: "standardize_numbers", columnIndex: p.index },
          title: `Standardise number format in “${p.name}”`,
          description: "Remove thousands separators so numbers are consistent (1,000 becomes 1000).",
          affected,
          scope: "cell",
        });
      }
    }

    // Excel-mangled scientific notation ("4.47911123456E+11" for a phone or ID).
    // Only cells whose mantissa spells out every digit are offered the fix;
    // display-truncated ones ("4.47911E+11") have lost digits Sift cannot
    // invent, so they stay in the outliers log for review instead.
    const sciExpandable = colCells.filter((v) => expandScientific(v) !== null).length;
    if (sciExpandable > 0) {
      out.push({
        op: { id: nextId(), type: "expand_scientific", columnIndex: p.index },
        title: `Re-expand Excel scientific notation in “${p.name}”`,
        description:
          "Excel rewrote long numbers like phones or IDs as scientific notation. Restore the full digits where no digit was lost (4.47911123456E+11 becomes 447911123456). Truncated values are flagged for review instead.",
        affected: sciExpandable,
        scope: "cell",
      });
    }

    // Dates convert to ISO whenever any value isn't already ISO, not only when
    // formats are MIXED: a uniformly DD/MM/YYYY column still fails a CRM import.
    if (p.inferredType === "date") {
      const cells = ds.rows.map((r) => r[p.index] ?? "");
      const evidence = dateOrderEvidence(cells);
      const affectedFor = (df: boolean) =>
        cells.filter((v) => {
          if (HAS_TIME.test(v)) return false; // a time of day is never dropped
          const parsed = parseDate(v, df);
          return parsed !== null && parsed.iso !== v.trim();
        }).length;

      if (evidence === "none" && cells.some(isAmbiguousNumericDate)) {
        // No column evidence for day- vs month-first, and there ARE dates whose
        // two readings differ. Guessing here silently corrupts data (a US file's
        // "05/02/2026" is 2 May, not 5 Feb), so instead we offer BOTH readings as
        // opt-in variants. Neither is applied by "Approve safe fixes"; the user
        // picks the one that matches their source.
        const example = cells.find(isAmbiguousNumericDate)!.trim();
        for (const df of [true, false] as const) {
          const affected = affectedFor(df);
          if (affected === 0) continue;
          const mine = parseDate(example, df)!.iso;
          const other = parseDate(example, !df)!.iso;
          out.push({
            op: { id: nextId(), type: "normalize_dates", columnIndex: p.index, params: { dayFirst: df, ambiguous: true } },
            title: `Normalise dates in “${p.name}”, read as ${df ? "day-first" : "month-first"}`,
            description:
              `Dates like “${example}” are ambiguous. This reads them ${df ? "day-first" : "month-first"}, so “${example}” becomes ${mine} (${friendlyIso(mine)}), not ${other} (${friendlyIso(other)}). Pick the reading that matches your source; nothing is applied until you tick one.`,
            affected,
            scope: "cell",
            optIn: true,
          });
        }
      } else {
        // "day"/"month" evidence pins the ordering; "none" without any ambiguous
        // date means day-first is irrelevant (every convertible date is
        // unambiguous). Either way this is a safe, auto-applicable fix.
        const dayFirst = evidence !== "month";
        const affected = affectedFor(dayFirst);
        if (affected > 0) {
          out.push({
            op: { id: nextId(), type: "normalize_dates", columnIndex: p.index, params: { dayFirst } },
            title: `Normalise dates in “${p.name}”`,
            description: `${
              p.dateFormatCount > 1 ? "Mixed date formats found. Convert" : "Convert"
            } them all to ISO (YYYY-MM-DD)${evidence === "day" ? ", reading ambiguous dates as day-first" : ""}.`,
            affected,
            scope: "cell",
          });
        }
      }
    }

    // Country canonicalisation: only when the column clearly holds countries —
    // either the header says so, or most values are recognised aliases.
    const headerLooksCountry = /\b(country|nation)\b/i.test(p.name);
    // "CA" in a State column is California, not Canada; "WA" is Washington,
    // not Western Australia. A state, province or county column is never
    // read as countries.
    const headerLooksSubnational = /state|province|prov\b|county|region|territory|\bst\b/i.test(p.name) && !headerLooksCountry;
    const cells = ds.rows.map((r) => r[p.index] ?? "");
    const nonBlank = cells.filter((c) => c.trim() !== "");
    const recognised = nonBlank.filter((c) => canonicalCountry(c) !== null).length;
    const isCountryCol =
      !headerLooksSubnational &&
      nonBlank.length > 0 &&
      (headerLooksCountry ? recognised / nonBlank.length >= 0.4 : recognised / nonBlank.length >= 0.7);
    if (isCountryCol) {
      const affected = cells.filter((c) => {
        const canon = canonicalCountry(c);
        return canon !== null && canon !== c.trim();
      }).length;
      if (affected > 0) {
        out.push({
          op: { id: nextId(), type: "standardize_country", columnIndex: p.index },
          title: `Standardise country names in “${p.name}”`,
          description: "Map aliases like US / USA / U.S. to one canonical name (United States), and likewise for other countries.",
          affected,
          scope: "cell",
          // Without "Country" in the header, short codes are a guess (CA,
          // AU, IN can be states or words): the person ticks it on purpose.
          ...(headerLooksCountry ? {} : { optIn: true }),
        });
      }
    }

    // Fuzzy value clustering: merge near-duplicate text values (punctuation,
    // word order, abbreviations). Only suggested when case-standardisation alone
    // wouldn't unify them, so it doesn't duplicate the casing fix.
    // Phone numbers: put a mixed-format column into one consistent shape.
    if (p.inferredType === "phone") {
      const phoneAffected = colCells.filter((v) => needsPhoneNormalize(v)).length;
      if (phoneAffected > 0) {
        out.push({
          op: { id: nextId(), type: "normalize_phone", columnIndex: p.index },
          title: `Normalise phone numbers in “${p.name}”`,
          description:
            "Put numbers in one consistent format (a leading + for international / US numbers, plain digits otherwise), keeping any extension.",
          affected: phoneAffected,
          scope: "cell",
        });
      }
    }

    // Same column mixing "+1 415 555 0142" and "415 555 0142": after the format
    // normalise those land as "+14155550142" and "4155550142", two spellings of
    // one number, which defeats matching and dedupe-by-phone. When BOTH forms
    // are present we offer to add +1 to the bare 10-digit ones. Opt-in, because
    // it assumes the bare numbers are US/Canadian.
    if (p.inferredType === "phone") {
      const parsedPhones = colCells
        .map((v) => parsePhone(v))
        .filter((q): q is NonNullable<typeof q> => q !== null);
      const plusOne = parsedPhones.filter((q) => /^\+1\d{10}$/.test(q.e164)).length;
      const bareTen = parsedPhones.filter((q) => /^[2-9]\d{9}$/.test(q.e164)).length;
      if (plusOne > 0 && bareTen > 0) {
        out.push({
          op: { id: nextId(), type: "unify_us_phones", columnIndex: p.index },
          title: `Unify US phone format in “${p.name}”`,
          description:
            "This column mixes +1 numbers with bare 10-digit ones, so the same number can appear in two formats. Add +1 to the bare 10-digit numbers. Opt in only if these are US or Canadian phones.",
          affected: bareTen,
          scope: "cell",
          optIn: true,
        });
      }
    }

    // Postcodes: consistent casing/spacing (UK/CA), US ZIPs left as-is.
    if (p.inferredType === "postcode") {
      const pcAffected = colCells.filter((v) => needsPostcodeNormalize(v)).length;
      // Padding 2000 to 02000 is only right for a US ZIP that lost its zero.
      // Australian, Norwegian, Danish and other 4-digit postcodes are real, so
      // padding is never a safe fix: the person ticks it on purpose.
      const pads = colCells.filter((v) => /^\d{3,4}$/.test(v.trim())).length;
      if (pcAffected > 0) {
        out.push({
          op: { id: nextId(), type: "normalize_postcode", columnIndex: p.index },
          title: `Normalise postcodes in “${p.name}”`,
          description:
            "Put postcodes in a consistent format (uppercase, single space before the final group)." +
            (pads > 0
              ? ` It also pads ${pads} 3 or 4 digit ${pads === 1 ? "code" : "codes"} to 5 digits, which is only right for US ZIPs that lost a leading zero. Australian, Norwegian and other 4-digit postcodes would be broken.`
              : ""),
          affected: pcAffected,
          scope: "cell",
          ...(pads > 0 ? { optIn: true } : {}),
        });
      }
    }

    if (p.inferredType === "text") {
      const colCells = ds.rows.map((r) => r[p.index] ?? "");
      const canon = clusterColumn(colCells, clusterValidity(colCells));
      // Re-group to inspect each fingerprint's distinct surface forms.
      const formsByFp = new Map<string, Set<string>>();
      for (const v of colCells) {
        if (v.trim() === "") continue;
        const fp = clusterKey(v);
        if (fp === "") continue;
        if (!formsByFp.has(fp)) formsByFp.set(fp, new Set());
        formsByFp.get(fp)!.add(v);
      }
      let beyondCasing = false;
      for (const forms of formsByFp.values()) {
        if (forms.size < 2) continue;
        const titled = new Set([...forms].map((f) => trimValue(toTitleCase(f))));
        if (titled.size > 1) {
          beyondCasing = true;
          break;
        }
      }
      if (beyondCasing) {
        const affected = colCells.filter((v) => {
          if (v.trim() === "") return false;
          const c = canon.get(clusterKey(v));
          return c != null && c !== v;
        }).length;
        if (affected > 0) {
          out.push({
            op: { id: nextId(), type: "cluster_values", columnIndex: p.index },
            title: `Merge near-duplicate values in “${p.name}”`,
            description:
              "Different spellings of the same thing (punctuation, spacing, casing, and company forms like Inc / Corp). Set each group to its most common form. Word order is preserved. Check the groups first: the most common form isn't always the one you want.",
            affected,
            scope: "cell",
            // Which spelling wins is a judgement (PROSPECT or Prospect, Cust.
            // or Customer), so it is never part of "Approve safe fixes".
            optIn: true,
          });
        }
      }
    }

    // Enum typo repair: a low-cardinality text column (a Status/Stage/Type
    // field) where a rare value is a near-miss of a common one ("actv" vs
    // "Active"). Casing alone won't catch it and it survives unless its row
    // happens to be a duplicate. Opt-in, with the exact remaps shown. Never
    // fires on free text/names (high cardinality) or an email column read as
    // text (isEmailish).
    if (p.inferredType === "text" && !isEmailish(colCells)) {
      const typoMap = enumTypoMap(colCells);
      const froms = Object.keys(typoMap);
      if (froms.length > 0) {
        const affected = colCells.filter((v) => typoMap[v] != null).length;
        const examples = froms.slice(0, 3).map((k) => `“${k}” → “${typoMap[k]}”`).join(", ");
        out.push({
          op: { id: nextId(), type: "map_values", columnIndex: p.index, params: { map: typoMap } },
          title: `Fix likely typos in “${p.name}”`,
          description: `A rare value looks like a typo of a common one: ${examples}. Review, then opt in to remap.`,
          affected,
          scope: "cell",
          optIn: true,
        });
      }
    }

    // URL / profile-link canonicalisation for Website / LinkedIn / Domain
    // columns: one comparable form so the same link doesn't appear three ways.
    if (/\b(linkedin|website|url|domain)\b/i.test(p.name) && !isEmailish(colCells)) {
      const urlAffected = colCells.filter((v) => v.trim() !== "" && needsUrlNormalize(v)).length;
      if (urlAffected > 0) {
        out.push({
          op: { id: nextId(), type: "normalize_url", columnIndex: p.index },
          title: `Canonicalise links in “${p.name}”`,
          description:
            "Put URLs in one form: drop http(s):// and www, lowercase the host, and trim trailing slashes (HTTPS://WWW.Acme.com/Team/ becomes acme.com/Team).",
          affected: urlAffected,
          scope: "cell",
        });
      }
    }
  }

  // Whole-table ops last.
  const emptyRows = ds.rows.filter((r) => r.every((c) => isBlank(c))).length;
  if (emptyRows > 0) {
    out.push({
      op: { id: nextId(), type: "remove_empty_rows", columnIndex: null },
      title: "Remove empty rows",
      description: "Delete rows where every cell is blank.",
      affected: emptyRows,
      scope: "row",
    });
  }

  const seen = new Set<string>();
  let dupes = 0;
  for (const r of ds.rows) {
    const key = r.join("");
    if (seen.has(key)) dupes++;
    else seen.add(key);
  }
  if (dupes > 0) {
    out.push({
      op: { id: nextId(), type: "dedupe_rows", columnIndex: null },
      title: "Remove duplicate rows",
      description: "Keep the first occurrence of each fully-identical row, drop the rest.",
      affected: dupes,
      scope: "row",
    });
  }

  // Fuzzy dedupe by identity: rows that share an email (or other id) are the
  // same record even when other fields differ. Catches near-duplicates that
  // exact row-dedupe misses.
  const idCol =
    profiles.find(
      (p) =>
        p.inferredType === "email" ||
        (p.inferredType === "text" && isEmailish(ds.rows.map((r) => r[p.index] ?? ""))),
    ) ?? null;
  if (idCol) {
    // Same rule as applying it: a cut-off value or a non-address never merges.
    const keyOf = (r: string[]) => {
      const v = (r[idCol.index] ?? "").trim();
      return /\.\.\.|…/.test(v) || !isEmail(v) ? "" : v.toLowerCase();
    };
    const keyCounts = new Map<string, number>();
    for (const r of ds.rows) {
      const k = keyOf(r);
      if (k !== "") keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
    }
    let mergeable = 0;
    for (const c of keyCounts.values()) if (c > 1) mergeable += c - 1;
    if (mergeable > 0) {
      out.push({
        op: {
          id: nextId(),
          type: "dedupe_by_key",
          columnIndex: idCol.index,
          params: { column: idCol.name },
        },
        title: `Merge duplicates by “${idCol.name}”`,
        description:
          "Rows that share the same email are the same record. Keep the most complete one per email and drop the rest. Catches near-duplicates exact de-dup misses.",
        affected: mergeable,
        scope: "row",
      });
    }
  }

  return out;
}

// --- Application (the replay engine) --------------------------------------
// Pure: same dataset + same ops always produce the same result. Cell ops run
// before row ops so the diff stays coherent.

function applyCellOp(
  op: FixOp,
  rows: string[][],
  changes: CellChange[],
): string[][] {
  const col = op.columnIndex;
  if (col == null) return rows;

  // Clustering needs the whole column to pick each group's canonical form.
  const colVals = rows.map((r) => r[col] ?? "");
  const clusterMap =
    op.type === "cluster_values" ? clusterColumn(colVals, clusterValidity(colVals)) : null;

  return rows.map((row, rowIndex) => {
    const before = row[col] ?? "";
    let after = before;

    switch (op.type) {
      case "trim_whitespace":
        if (needsTrim(before)) after = trimValue(before);
        break;
      case "cluster_values":
        if (before.trim() !== "" && clusterMap) {
          const canon = clusterMap.get(clusterKey(before));
          if (canon) after = canon;
        }
        break;
      case "normalize_blanks":
        if (!isBlank(before) && isBlankToken(before)) after = "";
        break;
      case "standardize_case":
        if (before.trim() !== "") {
          after = op.params?.style === "lower" ? before.toLowerCase() : toTitleCase(before);
        }
        break;
      case "canonicalize_names":
        if (before.trim() !== "") {
          const c = canonicalizeName(before);
          if (c !== before) after = c;
        }
        break;
      case "fix_emails":
        if (before.trim() !== "" && !isEmail(before)) {
          const fixed = repairEmail(before);
          if (fixed !== before && isEmail(fixed)) after = fixed;
        }
        break;
      case "fix_mojibake":
        if (before.trim() !== "") after = repairMojibake(before);
        break;
      case "normalize_phone": {
        const norm = normalizePhone(before);
        if (norm !== "" && norm !== before) after = norm;
        break;
      }
      case "unify_us_phones": {
        const ph = parsePhone(before);
        // Only a bare 10-digit NANP-shaped number (area code 2-9) gets the +1.
        if (ph && /^[2-9]\d{9}$/.test(ph.e164)) {
          const e = `+1${ph.e164}`;
          after = ph.ext ? `${e} ext. ${ph.ext}` : e;
        }
        break;
      }
      case "normalize_postcode": {
        const norm = normalizePostcode(before);
        if (norm !== "" && norm !== before) after = norm;
        break;
      }
      case "standardize_numbers":
        if (before.trim() !== "" && isNumberLike(before) && before.includes(",")) {
          after = normalizeNumber(before);
        }
        break;
      case "expand_scientific": {
        const expanded = expandScientific(before);
        if (expanded !== null && expanded !== before) after = expanded;
        break;
      }
      case "strip_citations":
        if (before.trim() !== "" && hasCitationCruft(before)) after = stripCitations(before);
        break;
      case "strip_currency":
        if (isCurrencyText(before)) after = stripCurrency(before);
        break;
      case "map_values": {
        const map = (op.params?.map as Record<string, string> | undefined) ?? {};
        const mapped = map[before];
        if (mapped != null && mapped !== before) after = mapped;
        break;
      }
      case "normalize_url": {
        const norm = normalizeUrl(before);
        if (norm !== "" && norm !== before) after = norm;
        break;
      }
      case "standardize_country": {
        const canon = canonicalCountry(before);
        if (canon) after = canon;
        break;
      }
      case "normalize_dates": {
        // A value with a time of day is left as it is: writing only the date
        // would silently drop the time.
        if (HAS_TIME.test(before)) break;
        const dayFirst = (op.params?.dayFirst as boolean) ?? true;
        const parsed = parseDate(before, dayFirst);
        if (parsed) after = parsed.iso;
        break;
      }
    }

    // Never let a fix make a cell a live spreadsheet formula (see formula.ts).
    // The agent tool asks for the raw result (rawResult) so it can flag the
    // row itself with a reason, where here the cell is just left alone.
    if (after !== before && (op.params?.rawResult === true || !makesFormula(before, after))) {
      changes.push({ rowIndex, colIndex: col, before, after, fixId: op.id });
      const copy = row.slice();
      copy[col] = after;
      return copy;
    }
    return row;
  });
}

function applyRowOp(
  op: FixOp,
  rows: string[][],
  removed: RemovedRow[],
): string[][] {
  if (op.type === "remove_empty_rows") {
    const kept: string[][] = [];
    rows.forEach((row, rowIndex) => {
      if (row.every((c) => isBlank(c))) {
        removed.push({ rowIndex, values: row, reason: "empty row", fixId: op.id });
      } else kept.push(row);
    });
    return kept;
  }
  if (op.type === "dedupe_rows") {
    const seen = new Set<string>();
    const kept: string[][] = [];
    rows.forEach((row, rowIndex) => {
      const key = row.join("");
      if (seen.has(key)) {
        removed.push({ rowIndex, values: row, reason: "duplicate row", fixId: op.id });
      } else {
        seen.add(key);
        kept.push(row);
      }
    });
    return kept;
  }
  if (op.type === "dedupe_by_key") {
    const col = op.columnIndex;
    if (col == null) return rows;
    const label = (op.params?.column as string) ?? "key";
    // A key that can't identify anyone is treated as blank, so it never
    // merges two people: a cut-off value ("james...", "conno…") or, in an
    // email column, anything that isn't a real address.
    const emailCol = isEmailish(rows.map((r) => r[col] ?? ""));
    const normKey = (r: string[]) => {
      const v = (r[col] ?? "").trim();
      if (/\.\.\.|…/.test(v)) return "";
      if (emailCol && !isEmail(v)) return "";
      return v.toLowerCase();
    };
    const completeness = (r: string[]) => r.reduce((n, c) => n + (isBlank(c) ? 0 : 1), 0);

    // For each non-blank key group, keep the most complete row (ties → first).
    const groups = new Map<string, number[]>();
    rows.forEach((r, i) => {
      const k = normKey(r);
      if (k === "") return; // blank keys stay distinct — never merge unknowns
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(i);
    });
    const keep = new Set<number>();
    for (const idxs of groups.values()) {
      let best = idxs[0];
      for (const i of idxs) if (completeness(rows[i]) > completeness(rows[best])) best = i;
      keep.add(best);
    }

    const kept: string[][] = [];
    rows.forEach((row, rowIndex) => {
      const k = normKey(row);
      if (k === "" || keep.has(rowIndex)) kept.push(row);
      else removed.push({ rowIndex, values: row, reason: `same ${label}`, fixId: op.id });
    });
    return kept;
  }
  return rows;
}

const HAS_TIME = /\d{1,2}:\d{2}/;

const ROW_OPS = new Set(["remove_empty_rows", "dedupe_rows", "dedupe_by_key"]);

// Ops that convert a value from one valid format to another. They count
// against the hygiene score only where a column mixes formats.
const FORMAT_OPS = new Set<string>([
  "standardize_case",
  "normalize_phone",
  "unify_us_phones",
  "normalize_postcode",
  "standardize_numbers",
  "expand_scientific",
  "strip_currency",
  "normalize_url",
  "normalize_dates",
]);

/** A value's written format: letter runs by case, digit runs, punctuation
 * kept, repeated words collapsed. "07700 900123" and "07911 123456" share
 * one shape; "+44 7700 900123" does not. */
export function formatShape(v: string): string {
  return v
    .trim()
    .replace(/\p{Lu}\p{Ll}+/gu, "Aa")
    .replace(/\p{Lu}+/gu, "A")
    .replace(/\p{Ll}+/gu, "a")
    .replace(/\d+/g, "9")
    .replace(/\s+/g, " ")
    .replace(/(\S+)(?: \1)+/g, "$1");
}

// Exact, explainable hygiene: a cell "needs work" if any suggested fix would
// change it, or if its row would be dropped. Score = share of cells that are
// already clean. No magic weighting, just count what would change.
export function hygieneStats(
  ds: Dataset,
  suggestions: FixSuggestion[],
  profiles?: ColumnProfile[],
): { flaggedCells: number; totalCells: number; score: number } {
  const cols = Math.max(1, ds.columns.length);
  const totalCells = Math.max(1, ds.rows.length * cols);
  const { cellChanges, removedRows } = applyOps(ds, suggestions.map((s) => s.op));

  // Quality detectors for problems no fix can repair, so they still count
  // against the score (otherwise untyped mess like malformed phones or garbled
  // names is invisible and the grade reads falsely high). Scoped by column type
  // so we never flag UUIDs/addresses that legitimately mix letters and digits.
  const phoneCols = new Set<number>();
  const nameCols = new Set<number>();
  const emailCols = new Set<number>();
  if (profiles) {
    for (const p of profiles) {
      const cells = ds.rows.map((r) => r[p.index] ?? "");
      if (p.inferredType === "phone") phoneCols.add(p.index);
      else if (p.inferredType === "email") emailCols.add(p.index);
      else if (p.inferredType === "text" && isNameishColumn(cells)) nameCols.add(p.index);
      // A broken-enough email column infers as "text"; its unrepairable
      // addresses must still count against the score.
      else if (p.inferredType === "text" && isEmailish(cells)) emailCols.add(p.index);
    }
  }

  // A cell is "clean" only if it is present AND no fix would touch it. So the
  // flagged set is: cells a fix would change, missing/placeholder cells, cells
  // a quality detector flags, and every cell in a dropped row. This keeps the
  // score honest on data whose problems Sift can't repair.
  //
  // Reformatting ops are the exception. Turning every "07700 900123" into
  // "+447700900123", or every "£13.50" into "13.50", is a conversion the user
  // may want, not dirt: a column written one way throughout is consistent. So
  // a reformat counts against the score only for cells that break from their
  // column's main format. Without this, a tidy file could score 0.
  const opType = new Map(suggestions.map((s) => [s.op.id, s.op.type]));
  const dominant = new Map<number, string | null>();
  const dominantShape = (ci: number): string | null => {
    if (!dominant.has(ci)) {
      const counts = new Map<string, number>();
      let n = 0;
      for (const r of ds.rows) {
        const v = r[ci] ?? "";
        if (isBlank(v)) continue;
        const s = formatShape(v);
        counts.set(s, (counts.get(s) ?? 0) + 1);
        n++;
      }
      let best: string | null = null;
      let bestN = 0;
      for (const [s, c] of counts) if (c > bestN) { best = s; bestN = c; }
      dominant.set(ci, n > 0 && bestN / n > 0.5 ? best : null);
    }
    return dominant.get(ci) ?? null;
  };
  const removed = new Set(removedRows.map((r) => r.rowIndex));
  const flagged = new Set<number>();
  for (const c of cellChanges) {
    if (removed.has(c.rowIndex)) continue;
    if (FORMAT_OPS.has(opType.get(c.fixId) ?? "")) {
      const main = dominantShape(c.colIndex);
      const original = ds.rows[c.rowIndex]?.[c.colIndex] ?? "";
      if (main !== null && formatShape(original) === main) continue;
    }
    flagged.add(c.rowIndex * cols + c.colIndex);
  }
  ds.rows.forEach((r, ri) => {
    if (removed.has(ri)) return;
    for (let ci = 0; ci < cols; ci++) {
      const v = r[ci] ?? "";
      if (isBlank(v) || isBlankToken(v)) flagged.add(ri * cols + ci);
      else if (phoneCols.has(ci) && !looksLikePhone(v)) flagged.add(ri * cols + ci);
      else if (emailCols.has(ci) && !isEmail(v)) flagged.add(ri * cols + ci);
      else if (nameCols.has(ci) && looksGarbled(v)) flagged.add(ri * cols + ci);
    }
  });
  const flaggedCells = Math.min(totalCells, flagged.size + removed.size * cols);
  const score = Math.round(100 * (1 - flaggedCells / totalCells));
  return { flaggedCells, totalCells, score };
}

// Build a "merge duplicates" fix for any column the user picks, not just the
// auto-detected email column. Returns null if that column has no duplicates.
export function dedupeSuggestionForColumn(ds: Dataset, colIndex: number): FixSuggestion | null {
  const name = ds.columns[colIndex] ?? `Column ${colIndex + 1}`;
  const counts = new Map<string, number>();
  for (const r of ds.rows) {
    const k = (r[colIndex] ?? "").trim().toLowerCase();
    if (k !== "") counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let mergeable = 0;
  for (const c of counts.values()) if (c > 1) mergeable += c - 1;
  if (mergeable === 0) return null;
  return {
    op: { id: nextId(), type: "dedupe_by_key", columnIndex: colIndex, params: { column: name } },
    title: `Merge duplicates by “${name}”`,
    description: `Keep the most complete row for each ${name} and drop the rest.`,
    affected: mergeable,
    scope: "row",
  };
}

export function applyOps(ds: Dataset, ops: FixOp[]): ApplyResult {
  const cellChanges: CellChange[] = [];
  const removedRows: RemovedRow[] = [];

  let rows = ds.rows.map((r) => r.slice());

  // Enum typo remaps run before other cell ops: their keys are the RAW values,
  // so a co-approved casing fix (which would title-case "actv" to "Actv") must
  // not transform the cell first, or the remap would miss. Same reasoning as
  // mojibake running before casing. Order among the rest is preserved.
  const cellOps = ops.filter((o) => !ROW_OPS.has(o.type));
  const orderedCellOps = [
    ...cellOps.filter((o) => o.type === "map_values"),
    ...cellOps.filter((o) => o.type !== "map_values"),
  ];
  for (const op of orderedCellOps) {
    rows = applyCellOp(op, rows, cellChanges);
  }
  for (const op of ops.filter((o) => ROW_OPS.has(o.type))) {
    rows = applyRowOp(op, rows, removedRows);
  }

  return {
    dataset: { columns: ds.columns.slice(), rows },
    cellChanges,
    removedRows,
  };
}
