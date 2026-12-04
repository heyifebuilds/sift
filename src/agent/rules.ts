import { readFileSync } from "node:fs";
import type { Rules } from "./types";

/** Read and lightly validate a rules file. Throws with a plain message on bad input. */
export function loadRules(path: string): Rules {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`Could not read the rules file at ${path}.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`The rules file at ${path} is not valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`The rules file at ${path} must hold a JSON object.`);
  }
  const rules = parsed as Rules;
  if (rules.as_of !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(rules.as_of)) {
    throw new Error(`rules.as_of must be an ISO date like 2026-11-01, got ${rules.as_of}.`);
  }
  const share = rules.guardrails?.stop_if_share_of_rows_changed_over;
  if (share !== undefined && (typeof share !== "number" || share < 0 || share > 1)) {
    throw new Error("rules.guardrails.stop_if_share_of_rows_changed_over must be between 0 and 1.");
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
  validateRowRules(rules);
  return rules;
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
