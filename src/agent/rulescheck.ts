import { expandRowRules, validateDefinitions } from "./definitions";
import { hasHiddenCharacters } from "./describe";
import type { Rules } from "./types";

// The checks on a rules file's contents. No imports that need Node, so the
// rules page in the browser runs the same checks as the agent tool.

/** Check a parsed rules file. Throws with a plain message on bad input.
 * `expand` swaps definitions used in row rules for their conditions, ready
 * to run; leave it off to keep the object as written, for saving. */
export function checkRules(parsed: unknown, where = "The rules file", expand = true): Rules {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${where} must hold a JSON object.`);
  }
  const rules = parsed as Rules;
  checkKnownKeys(rules);
  if (rules.as_of !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(rules.as_of)) {
    throw new Error(`rules.as_of must be an ISO date like 2026-11-01, got ${rules.as_of}.`);
  }
  const limits = rules.limits;
  if (limits !== undefined) {
    const bad = (v: unknown) => typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 1;
    if (typeof limits !== "object" || limits === null) throw new Error("rules.limits must be an object.");
    if (limits.duplicates !== undefined && bad(limits.duplicates)) throw new Error("rules.limits.duplicates must be a share from 0 to 1, e.g. 0.01 for 1%.");
    for (const group of ["missing", "invalid", "not_standard"] as const) {
      const g = limits[group];
      if (g === undefined) continue;
      if (typeof g !== "object" || g === null) throw new Error(`rules.limits.${group} must map field names to shares.`);
      for (const [field, v] of Object.entries(g)) {
        if (bad(v)) throw new Error(`rules.limits.${group}.${field} must be a share from 0 to 1, e.g. 0.05 for 5%.`);
      }
    }
  }
  checkFieldLists(rules);
  validateDefinitions(rules.definitions);
  validateRowRules(rules);
  if (expand) expandRowRules(rules);
  return rules;
}

const WORDS = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");

/** The settings the counting tools read lists from. A wrong name or shape here
 * would otherwise fail later, inside a count, with a message about code. */
function checkFieldLists(rules: Rules): void {
  for (const key of ["key_fields", "allowed_stages", "hands_off", "keep_capitals"] as const) {
    const v = rules[key] as unknown;
    if (v !== undefined && !WORDS(v)) throw new Error(`rules.${key} must be a list of names, e.g. ["email", "company"].`);
  }
  const dup = rules.duplicates as unknown;
  if (dup === undefined) return;
  if (typeof dup !== "object" || dup === null || Array.isArray(dup)) {
    throw new Error('rules.duplicates must be an object, e.g. {"match_on": ["email"], "normalise": ["trim", "lowercase"]}.');
  }
  const o = dup as Record<string, unknown>;
  if (o.match_on === undefined) {
    const other = ["fields", "on", "match", "columns", "keys"].find((k) => k in o);
    throw new Error(other
      ? `rules.duplicates names the fields that make two rows duplicates with match_on, not ${other}: {"match_on": ["email"]}. (The sift_count tool's own duplicates argument calls the same list fields.)`
      : 'rules.duplicates needs match_on, the fields that make two rows duplicates, e.g. {"match_on": ["email"]}.');
  }
  if (!WORDS(o.match_on) || (o.match_on as string[]).length === 0) {
    throw new Error('rules.duplicates.match_on must be a list of one or more field names, e.g. ["email"].');
  }
  if (o.normalise !== undefined && !(Array.isArray(o.normalise) && o.normalise.every((n) => n === "trim" || n === "lowercase"))) {
    throw new Error('rules.duplicates.normalise must be a list of "trim" and "lowercase", e.g. ["trim", "lowercase"].');
  }
  unknownIn(o, DUPLICATES_KEYS, "rules.duplicates");
}

// Every setting Sift reads. A name outside these lists is refused: a setting
// Sift skipped without a word would leave a check that looks on but never runs.
const TOP_KEYS = [
  "record_type", "keep_capitals", "as_of", "row_id_field", "customer_id_field", "key_fields",
  "allowed_stages", "duplicates", "formats", "hands_off",
  "definitions", "row_rules", "limits",
] as const satisfies ReadonlyArray<keyof Rules>;
/** Settings that only ever steered a fix. Sift no longer changes data, so a
 * file that still carries one is told plainly, not left to think it is on. */
const WAS_FOR_FIXES = ["value_maps", "date_order", "mappings", "guardrails"];
const LIMITS_KEYS = ["duplicates", "missing", "invalid", "not_standard", "row_rules"] as const;
const DUPLICATES_KEYS = ["match_on", "normalise", "action"] as const;

/** A hint for a setting name Sift doesn't know, when the likely intent is clear. */
function hintFor(key: string): string {
  const k = key.toLowerCase();
  if (/allow|valid|values|enum|one_of|accepted/.test(k)) {
    return ' For a list of allowed values on any column, add a row rule: {"row_rules": [{"name": "box allowed", "must": {"field": "box", "op": "in", "value": ["A", "B"]}}]}. allowed_stages covers only a stage or status column.';
  }
  if (/require|mandatory|not_blank|non_empty|must_have/.test(k)) return " For fields that must not be blank, use key_fields.";
  if (/dup|unique/.test(k)) return ' For duplicates, use {"duplicates": {"match_on": ["email"]}}.';
  if (/^(_|\$|comment|description|notes?$)/.test(k)) return " The rules file has no comment setting; a row rule's note can say why the rule exists.";
  return "";
}

function unknownIn(o: Record<string, unknown>, known: readonly string[], where: string): void {
  const bad = Object.keys(o).filter((k) => !known.includes(k));
  if (bad.length === 0) return;
  const names = bad.map((k) => `"${k}"`).join(", ");
  const one = bad.length === 1;
  throw new Error(`${where} has ${one ? "a setting" : "settings"} Sift doesn't know: ${names}. Sift would skip ${one ? "it" : "them"}, so the check ${one ? "it asks" : "they ask"} for would never run. ` +
    `Known settings: ${known.join(", ")}.${hintFor(bad[0])}`);
}

function checkKnownKeys(rules: Rules): void {
  const old = Object.keys(rules).filter((k) => WAS_FOR_FIXES.includes(k));
  if (old.length) {
    throw new Error(`The rules file has ${old.map((k) => `"${k}"`).join(", ")}, which only steered Sift's fixes. Sift now checks data and never changes it, so ${old.length === 1 ? "that setting does" : "those settings do"} nothing: remove ${old.length === 1 ? "it" : "them"}. hands_off is still enforced, on a write through the hook and in sift_review_change. The fixes are still in version 0.12.1.`);
  }
  unknownIn(rules as Record<string, unknown>, TOP_KEYS, "The rules file");
  for (const [name, known] of [["limits", LIMITS_KEYS]] as const) {
    const v = rules[name] as unknown;
    if (v !== undefined && typeof v === "object" && v !== null && !Array.isArray(v)) {
      unknownIn(v as Record<string, unknown>, known, `rules.${name}`);
    }
  }
}

/** The shape of row_rules and their limits. Column names are checked later,
 * against the file, when a check runs. */
export function validateRowRules(rules: Rules): void {
  const list = rules.row_rules as unknown;
  const names = new Set<string>();
  if (list !== undefined) {
    if (!Array.isArray(list)) throw new Error("rules.row_rules must be a list of rules, each with a name and a must condition.");
    list.forEach((r: unknown, i) => {
      const at = `rules.row_rules[${i}]`;
      if (typeof r !== "object" || r === null || Array.isArray(r)) throw new Error(`${at} must be an object with a name and a must condition.`);
      const o = r as Record<string, unknown>;
      if (typeof o.name !== "string" || o.name.trim() === "") throw new Error(`${at}.name must be a short, non-empty name.`);
      if (hasHiddenCharacters(o.name)) throw new Error(`${at}.name can't hold a line break, a control character or a hidden character.`);
      if (names.has(o.name)) throw new Error(`${at}.name: two rules are called "${o.name}". Each name must be unique.`);
      names.add(o.name);
      if (typeof o.must !== "object" || o.must === null || Array.isArray(o.must)) {
        throw new Error(`${at} needs a "must" condition, saying what a good row looks like, e.g. {"field": "value", "op": "gt", "value": 0}.`);
      }
      if (o.note !== undefined && typeof o.note !== "string") throw new Error(`${at}.note must be text.`);
      for (const k of Object.keys(o)) {
        if (!["name", "must", "note"].includes(k)) throw new Error(`${at} has an unknown key ${k}. A rule has name, must and an optional note.`);
      }
    });
  }
  const limits = rules.limits?.row_rules as unknown;
  if (limits === undefined) return;
  if (typeof limits !== "object" || limits === null || Array.isArray(limits)) {
    throw new Error("rules.limits.row_rules must map rule names to shares.");
  }
  for (const [name, v] of Object.entries(limits)) {
    if (!names.has(name)) throw new Error(`rules.limits.row_rules names "${name}", but no rule in row_rules has that name.`);
    if (typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 1) {
      throw new Error(`rules.limits.row_rules.${name} must be a share from 0 to 1, e.g. 0.05 for 5%.`);
    }
  }
}
