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
  return rules;
}
