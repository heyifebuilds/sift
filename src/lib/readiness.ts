import { presetFor } from "./crmPresets";
import { isBooleanLike, isEmail, isNumberLike, parseDate } from "./normalize";
import { profileDataset } from "./profile";
import type { Dataset, InferredType } from "./types";

// Import readiness: the pre-flight check that makes Sift more than a CSV cleaner.
// Given the file you're sending and the schema you're sending it to, work out
// what would actually fail on import: missing required fields, values of the
// wrong type, or values outside the target's allowed set (enums).
//
// The target's expectations are LEARNED from the template when it includes data
// rows (types, required-ness, allowed values inferred by profiling it). When the
// template is headers only, we fall back to type-from-name.

export function impliedTypeFromName(name: string): InferredType | null {
  const n = name.toLowerCase();
  if (n.includes("email") || /\be-?mail\b/.test(n)) return "email";
  if (/\b(date|created|updated|signup|sign[- ]?up|birth|dob|joined|registered|modified)\b/.test(n)) {
    return "date";
  }
  return null;
}

export type TargetColumn = {
  name: string;
  expectedType: InferredType | "any";
  required: boolean;
  /** Lowercased allowed values for an enum-like column, else null. */
  allowedValues: Set<string> | null;
  /** A few original-case values for display. */
  allowedSample: string[];
  /** Every row must fill at least one column of this group (HubSpot contacts:
   * first name, last name or email). Set on each column of the group. */
  oneOf?: string[];
};

const ENUM_MAX = 12;

export function buildTargetSchema(targetData: Dataset | null, targetColumns: string[]): TargetColumn[] {
  if (!targetData || targetData.rows.length === 0) {
    // Headers only. A built-in CRM preset knows its required fields; any other
    // header-only template can't say, so nothing is required.
    const preset = presetFor(targetColumns);
    return targetColumns.map((name) => ({
      name,
      expectedType: impliedTypeFromName(name) ?? "any",
      required: preset?.required.includes(name) ?? false,
      allowedValues: null,
      allowedSample: [],
      ...(preset?.oneOf?.includes(name) ? { oneOf: preset.oneOf } : {}),
    }));
  }
  const profiles = profileDataset(targetData);
  return targetColumns.map((name, i) => {
    const p = profiles[i];
    const cells = targetData.rows.map((r) => (r[i] ?? "").trim()).filter((v) => v !== "");
    const lower = Array.from(new Set(cells.map((v) => v.toLowerCase())));
    // A real enum has a small, repeating set of values. Require enough sample,
    // actual repetition, and a low distinct-to-rows ratio, so we don't mistake a
    // few unique names in a tiny template for an allowed-value list.
    const isEnum =
      (p.inferredType === "text" || p.inferredType === "boolean") &&
      cells.length >= 8 &&
      lower.length < cells.length &&
      lower.length <= ENUM_MAX &&
      lower.length / cells.length <= 0.6;
    const expectedType: InferredType | "any" =
      p.inferredType === "empty" ? (impliedTypeFromName(name) ?? "any") : p.inferredType;
    return {
      name,
      expectedType,
      required: p.missing === 0 && p.total > 0,
      allowedValues: isEnum ? new Set(lower) : null,
      allowedSample: isEnum ? Array.from(new Set(cells)).slice(0, ENUM_MAX) : [],
    };
  });
}

function matchesType(v: string, t: InferredType | "any"): boolean {
  const s = v.trim();
  if (s === "") return true;
  switch (t) {
    case "number":
      return isNumberLike(s);
    case "email":
      return isEmail(s);
    case "date":
      return parseDate(s, true) !== null;
    case "boolean":
      return isBooleanLike(s);
    default:
      return true; // any / text / empty: nothing to fail
  }
}

export type ReadinessIssue = {
  targetName: string;
  kind: "required" | "type" | "enum" | "duplicate" | "spacing" | "ambiguous_date" | "unmapped_name";
  count: number;
  detail: string;
  blocker: boolean;
  /** For enum issues: the source column to fix and the target's allowed values,
   * so the UI can offer a one-click "map these to allowed values" action. */
  sourceIndex?: number;
  allowed?: string[];
  offending?: string[];
};

export type ReadinessResult = {
  issues: ReadinessIssue[];
  blockers: number;
  warnings: number;
  ready: boolean;
  fromData: boolean; // were the rules learned from real target data?
};

// Map an out-of-set value to an allowed value only when there is no real doubt:
// the same text apart from case, spaces and punctuation ("customer " ->
// "Customer"), a clear abbreviation ("cust" -> "Customer", one allowed value
// starts with it), or a one-letter typo in a word of 5+ letters ("Actve" ->
// "Active"). Anything looser can flip a meaning ("Unsubscribed" is not
// "Subscriber", "Former customer" is not "Customer"), so it is left for the
// person to map by hand.
const squash = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export function buildEnumFixMapping(offending: string[], allowed: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const v of offending) {
    const k = squash(v);
    if (k === "") continue;
    const same = allowed.filter((a) => squash(a) === k);
    const prefix = k.length >= 3 ? allowed.filter((a) => squash(a).startsWith(k)) : [];
    const typo = k.length >= 5 ? allowed.filter((a) => oneEditApart(squash(a), k)) : [];
    const pick = same.length === 1 ? same : prefix.length === 1 ? prefix : typo.length === 1 ? typo : [];
    if (pick.length === 1 && pick[0] !== v) map[v] = pick[0];
  }
  return map;
}

export function checkReadiness(
  source: Dataset,
  schema: TargetColumn[],
  sourceForTarget: (number | null)[],
  fromData: boolean,
): ReadinessResult {
  const issues: ReadinessIssue[] = [];

  schema.forEach((tc, t) => {
    const srcIdx = sourceForTarget[t];
    if (srcIdx == null) {
      if (tc.required) {
        issues.push({
          targetName: tc.name,
          kind: "required",
          count: source.rows.length,
          detail: "is required by the target, but no column is mapped to it",
          blocker: true,
        });
      }
      return;
    }
    const values = source.rows.map((r) => r[srcIdx] ?? "");

    // Spaces at the start or end: most importers keep them, so " a@b.com "
    // won't match the existing a@b.com.
    const spaced = values.filter((v) => v !== v.trim() && v.trim() !== "").length;
    if (spaced > 0) {
      issues.push({
        targetName: tc.name,
        kind: "spacing",
        count: spaced,
        detail: `has ${spaced.toLocaleString()} ${spaced === 1 ? "value" : "values"} with spaces at the start or end`,
        blocker: false,
      });
    }

    // An email column is usually the CRM's match key, so a repeat creates a
    // duplicate or overwrites the earlier row.
    if (tc.expectedType === "email") {
      const seen = new Set<string>();
      let repeats = 0;
      for (const v of values) {
        const k = v.trim().toLowerCase();
        if (k === "") continue;
        if (seen.has(k)) repeats++;
        else seen.add(k);
      }
      if (repeats > 0) {
        issues.push({
          targetName: tc.name,
          kind: "duplicate",
          count: repeats,
          detail: `has ${repeats.toLocaleString()} ${repeats === 1 ? "row that repeats an email" : "rows that repeat an email"} from an earlier row, ignoring case and spaces`,
          blocker: false,
        });
      }
    }

    if (tc.required) {
      const blanks = values.filter((v) => v.trim() === "").length;
      if (blanks > 0) {
        issues.push({
          targetName: tc.name,
          kind: "required",
          count: blanks,
          detail: `has ${blanks.toLocaleString()} blank ${blanks === 1 ? "row" : "rows"} in a required field`,
          blocker: true,
        });
      }
    }

    // 03/04/2026 reads as a date either way, so the type check passes it. It
    // could be 3 April or 4 March, and the import will pick one: say so.
    if (tc.expectedType === "date") {
      const amb = values.filter((v) => {
        const m = v.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
        return m !== null && Number(m[1]) <= 12 && Number(m[2]) <= 12 && Number(m[1]) !== Number(m[2]);
      }).length;
      if (amb > 0) {
        issues.push({
          targetName: tc.name,
          kind: "ambiguous_date",
          count: amb,
          detail: `has ${amb} ${amb === 1 ? "date" : "dates"} that could be day first or month first`,
          blocker: false,
        });
      }
    }

    if (tc.expectedType !== "any" && tc.expectedType !== "text") {
      const bad = values.filter((v) => v.trim() !== "" && !matchesType(v, tc.expectedType)).length;
      if (bad > 0) {
        issues.push({
          targetName: tc.name,
          kind: "type",
          count: bad,
          detail:
            bad === 1
              ? `has 1 value that isn't a valid ${tc.expectedType}`
              : `has ${bad.toLocaleString()} values that aren't valid ${tc.expectedType}`,
          blocker: false,
        });
      }
    }

    if (tc.allowedValues) {
      const offenders = Array.from(
        new Set(
          values
            .map((v) => v.trim())
            .filter((v) => v !== "" && !tc.allowedValues!.has(v.toLowerCase())),
        ),
      );
      const bad = values.filter(
        (v) => v.trim() !== "" && !tc.allowedValues!.has(v.trim().toLowerCase()),
      ).length;
      if (bad > 0) {
        const sample = tc.allowedSample.slice(0, 5).join(", ");
        const more = tc.allowedSample.length > 5 ? ", ..." : "";
        issues.push({
          targetName: tc.name,
          kind: "enum",
          count: bad,
          detail: `has ${bad.toLocaleString()} ${bad === 1 ? "value" : "values"} outside the target's allowed set (${sample}${more})`,
          blocker: false,
          sourceIndex: srcIdx,
          allowed: tc.allowedSample,
          offending: offenders.slice(0, 200),
        });
      }
    }
  });

  // A full-name column left out while the target's first and last name stay
  // empty: the import would carry no names at all. Say so, and how to fix it.
  const firstLast = schema
    .map((tc, t) => ({ tc, t }))
    .filter(({ tc }) => /^(first|last)[\s_-]*name$/i.test(tc.name.trim()));
  if (firstLast.length > 0 && firstLast.every(({ t }) => sourceForTarget[t] == null)) {
    const used = new Set(sourceForTarget.filter((i): i is number => i != null));
    const fullName = source.columns.findIndex(
      (c, i) => !used.has(i) && /^(full[\s_-]*name|name|contact[\s_-]*name|customer[\s_-]*name)$/i.test(c.trim()),
    );
    if (fullName !== -1) {
      issues.push({
        targetName: firstLast.map(({ tc }) => tc.name).join(", "),
        kind: "unmapped_name",
        count: source.rows.length,
        detail: `are empty, while “${source.columns[fullName]}” holds full names and isn't used. Split it into first and last name (Reshape > Split column) and map those, or the import will have no names`,
        blocker: false,
      });
    }
  }

  // One-of groups: a row with every column of the group blank can't import.
  const groups = new Map<string, string[]>();
  for (const tc of schema) if (tc.oneOf) groups.set(tc.oneOf.join("\u0000"), tc.oneOf);
  for (const group of groups.values()) {
    const idx = group
      .map((name) => schema.findIndex((tc) => tc.name === name))
      .map((t) => (t === -1 ? null : sourceForTarget[t]))
      .filter((i): i is number => i != null);
    const empty = source.rows.filter((r) => idx.every((i) => (r[i] ?? "").trim() === "")).length;
    if (empty > 0) {
      issues.push({
        targetName: group.join(", "),
        kind: "required",
        count: empty,
        detail:
          idx.length === 0
            ? "need at least one of these mapped and filled on every row, and none is mapped"
            : `are all blank on ${empty.toLocaleString()} ${empty === 1 ? "row" : "rows"}; every row needs at least one of them`,
        blocker: true,
      });
    }
  }

  const blockers = issues.filter((i) => i.blocker).length;
  return { issues, blockers, warnings: issues.length - blockers, ready: blockers === 0, fromData };
}
