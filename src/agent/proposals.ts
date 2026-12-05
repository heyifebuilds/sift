import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { checkProposals, listProposals, mergeApproved, type Proposals } from "./proposalscore";
import type { Rules } from "./types";

export { checkProposals, dropProposals, listProposals, mergeApproved, type ProposalItem, type Proposals } from "./proposalscore";

// Reading and writing the proposals file. What a proposal is, and how one is
// approved, is in proposalscore.ts, which the browser shares.

function readText(path: string, what: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error(`Could not read the ${what} at ${path}.`);
  }
}

function parseJson(text: string, path: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`The ${what} at ${path} is not valid JSON.`);
  }
}

/** A fingerprint of a file's text, to tell whether it changed. */
export const textPrint = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Check the text of a proposals file. `path` is only for the messages. */
export function parseProposals(text: string, path: string, approved: string[] = []): Proposals {
  return checkProposals(parseJson(text, path, "proposals file"), path, approved);
}

/** Read and check a proposals file. `approved` names the definitions the
 * rules file already has, which a proposal may build on. */
export function loadProposals(path: string, approved: string[] = []): Proposals {
  return parseProposals(readText(path, "proposals file"), path, approved);
}

export type ApproveResult = {
  rulesFile: string;
  approved: string[];
  /** Left in the proposals file. */
  remaining: number;
};

/** What the person was shown: a fingerprint of each file as it was read for
 * the review. rules is null when there was no rules file yet. */
export type Seen = { proposals: string; rules: string | null };

/**
 * Move the named proposals into the rules file. The merged file is checked
 * before anything is written, and each write goes to a temporary file first,
 * so a failure leaves both files as they were.
 *
 * With `seen`, the files must still be what the person was shown. If either
 * changed while they were answering, nothing is written: a yes to one rule
 * is never a yes to a different one.
 */
export function approveProposals(rulesPath: string, proposalsPath: string, refs: string[], today: string, seen?: Seen): ApproveResult {
  const rulesText = existsSync(rulesPath) ? readText(rulesPath, "rules file") : null;
  const proposalsText = readText(proposalsPath, "proposals file");
  if (seen && (textPrint(proposalsText) !== seen.proposals || (rulesText === null ? null : textPrint(rulesText)) !== seen.rules)) {
    throw new Error("A file changed while you were answering, so what you approved may not be what is there now. Nothing was written. Run approve again.");
  }
  const before = (rulesText === null ? {} : parseJson(rulesText, rulesPath, "rules file")) as Rules;
  if (typeof before !== "object" || before === null || Array.isArray(before)) throw new Error(`The rules file at ${rulesPath} must hold a JSON object.`);
  const p = parseProposals(proposalsText, proposalsPath, Object.keys(before.definitions ?? {}));
  const { rules, proposals } = mergeApproved(before, p, refs, today);

  const write = (path: string, value: unknown) => {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, path);
  };
  write(rulesPath, rules);
  write(proposalsPath, proposals);
  return { rulesFile: rulesPath, approved: refs, remaining: listProposals(proposals, rules).length };
}
