// Settings the person uses to stop an agent loosening a guardrail. Both are
// set in the env of Sift's entry in the MCP config, which the agent can't
// change from inside a call.
import { resolve } from "node:path";

/** SIFT_STRICT=1: the options that loosen a guardrail are refused. */
export const strict = (): boolean => process.env.SIFT_STRICT === "1";

/** SIFT_RULES_FILE: the one rules file every call uses. */
export const pinnedRules = (): string | undefined => {
  const p = (process.env.SIFT_RULES_FILE ?? "").trim();
  return p === "" ? undefined : resolve(p);
};

const LOOSENS: Record<string, string> = {
  maxShareChanged: "it raises the share-of-rows limit",
  allowPersonalFields: "it sends personal values through the model",
  outputDir: "it moves where Sift writes",
  saveAs: "it rewrites the rules file",
};

/**
 * Apply the two settings to one call's arguments. Returns the arguments to
 * run with: the same ones, with the pinned rules file filled in.
 */
export function applyLocks(args: Record<string, unknown>, takes: string[]): Record<string, unknown> {
  if (strict()) {
    for (const [key, why] of Object.entries(LOOSENS)) {
      if (args[key] === undefined || args[key] === false) continue;
      throw new Error(`${key} is off: ${why}, and this Sift is set to strict (SIFT_STRICT=1). Only the person can change that, in Sift's entry in the MCP config. Nothing was read.`);
    }
  }
  const pinned = pinnedRules();
  if (pinned && takes.includes("rules")) {
    if (typeof args.rules === "string" && resolve(args.rules) !== pinned) {
      throw new Error(`This Sift is set to one rules file (SIFT_RULES_FILE: ${pinned}), so it won't use ${args.rules}. Leave rules out, or pass that path. Nothing was read.`);
    }
    return { ...args, rules: pinned };
  }
  return args;
}
