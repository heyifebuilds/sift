import { readFileSync } from "node:fs";
import { checkRules, validateRowRules } from "./rulescheck";
import type { Rules } from "./types";

export { validateRowRules };

function readText(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`Could not read the rules file at ${path}.`);
  }
}

/** Check the text of a rules file. `path` is only for the messages. */
export function parseRules(text: string, path: string): Rules {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`The rules file at ${path} is not valid JSON.`);
  }
  return checkRules(parsed, `The rules file at ${path}`);
}

/** Read and lightly validate a rules file. Throws with a plain message on bad input. */
export function loadRules(path: string): Rules {
  return parseRules(readText(path), path);
}
