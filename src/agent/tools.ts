import { resolve } from "node:path";
import { countFile, type CountRequest } from "./count";
import { applyFix, dryRunFix, SUPPORTED_FIXES, undoFix } from "./fix";
import { matchFiles, type MatchRequest } from "./match";
import { profileFile } from "./profile";
import { loadRules } from "./rules";
import type { Rules } from "./types";

// The six Sift tools an agent can call. Each takes file paths, never rows, and
// hands back short structured results: counts, what was flagged and why, the
// path of any file written, and a receipt ID.

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean | string>;
  run: (args: Record<string, unknown>) => unknown;
};

const WHY_SIFT =
  "Use Sift instead of reading or counting rows yourself for any file over a few hundred rows, " +
  "for any count that will be quoted to someone, and for any change to customer data. " +
  "Sift counts deterministically from the file on disk, never returns the rows, and proves what it did.";

const fileProp = (what: string) => ({ type: "string", description: `Path to ${what}. Use an absolute path.` });
const rulesProp = {
  type: "string",
  description: "Optional path to a Sift rules JSON file (key fields, allowed values, formats, hands-off fields, guardrails, as_of date). Use an absolute path.",
};

function str(args: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new Error(`${key} is required.`);
    return undefined;
  }
  if (typeof v !== "string") throw new Error(`${key} must be a string.`);
  return v;
}

function rulesFrom(args: Record<string, unknown>): Rules {
  const path = str(args, "rules", false);
  return path ? loadRules(resolve(path)) : {};
}

const abs = (p: string) => resolve(p);

export const TOOLS: ToolDef[] = [
  {
    name: "sift_profile",
    title: "Sift: profile a CSV",
    description:
      "Profile a CSV file: rows, columns, blank cells per column, blank-like tokens, stray spaces, and, with a rules file, how many values in each formatted column are not in standard form (split into fixable and flag-only). Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: { file: fileProp("the CSV to profile"), rules: rulesProp },
      required: ["file"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => profileFile(abs(str(args, "file")!), rulesFrom(args)),
  },
  {
    name: "sift_count",
    title: "Sift: count duplicates, missing and invalid values",
    description:
      "Count duplicate rows on chosen fields (both exactly and after trim/lowercase), blank values in key fields, and values outside an allowed list. A duplicate is a row whose value already appeared on an earlier row; nothing is removed. Defaults come from the rules file. Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the CSV"),
        rules: rulesProp,
        duplicates: {
          type: "object",
          description: "Which fields make rows duplicates. Defaults to the rules file's duplicates setting.",
          properties: {
            fields: { type: "array", items: { type: "string" }, minItems: 1 },
            normalise: { type: "array", items: { type: "string", enum: ["trim", "lowercase"] } },
          },
          required: ["fields"],
        },
        missing: { type: "array", items: { type: "string" }, description: "Fields that must not be blank. Defaults to the rules file's key_fields." },
        invalid: {
          type: "array",
          description: "Fields with an allowed list of values. Defaults to stage against the rules file's allowed_stages.",
          items: {
            type: "object",
            properties: { field: { type: "string" }, allowed: { type: "array", items: { type: "string" } } },
            required: ["field", "allowed"],
          },
        },
      },
      required: ["file"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const request: CountRequest = {};
      if (args.duplicates) request.duplicates = args.duplicates as CountRequest["duplicates"];
      if (args.missing) request.missing = args.missing as string[];
      if (args.invalid) request.invalid = args.invalid as CountRequest["invalid"];
      return countFile(abs(str(args, "file")!), rulesFrom(args), request);
    },
  },
  {
    name: "sift_match",
    title: "Sift: match two files",
    description:
      "Join two CSV files on one field each and report distinct keys matched, left only, right only and the match rate (matched / left keys), plus blank and repeated keys. " +
      "Optional checks count rows on either side that meet conditions across the join, e.g. CRM stage is Active but the product file has no order in 90 days. " +
      "Condition grammar (plain JSON): {\"field\":\"left.<col>\"|\"right.<col>\",\"op\":...,\"value\":...} with op one of eq, neq, in, not_in (value is a list), blank, not_blank, gt, gte, lt, lte (numbers), within_days, older_than_days (days before asOf); " +
      "combine with {\"all\":[...]}, {\"any\":[...]}, {\"not\":{...}}; test for a partner row with {\"matched\":true|false}. " +
      "Compare two dates in the same file's row with {\"days_between\":[\"right.signup_date\",\"right.first_order_date\"],\"op\":\"lte\",\"value\":30} (days from the first to the second; op eq, gt, gte, lt or lte; false when either date is blank or unreadable), e.g. activation within 30 days of sign-up. " +
      "A condition on the other file's field is false when the row has no match. When a key repeats on the other side, a condition on that file holds if any of its matching rows meets it. within_days N means 0 to N days before asOf; older_than_days N means more than N days. " +
      "A check can also add up one column over the rows it counts: \"sum\":\"right.total_value\" returns the total, the average, how many values were added and how many were skipped as blank or not numbers (never counted as 0). The column must be on the side being counted. Use it for revenue at stake, such as the value of accounts that stalled; for one file, pass it as both left and right. " +
      "A check can also summarise the gap between two dates over the rows it counts: \"days\":[\"right.signup_date\",\"right.first_order_date\"] returns the median, average, shortest and longest gap in days, how many rows were measured, skipped (a date blank or unreadable) and negative (second date first). Both on the side being counted. Use it for time to activation. " +
      "Date checks use asOf or the rules file's as_of, never today's clock. Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        left: {
          type: "object",
          properties: { file: fileProp("the left CSV"), key: { type: "string", description: "Column to join on in the left file." } },
          required: ["file", "key"],
        },
        right: {
          type: "object",
          properties: { file: fileProp("the right CSV"), key: { type: "string", description: "Column to join on in the right file." } },
          required: ["file", "key"],
        },
        rules: rulesProp,
        asOf: { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Defaults to the rules file's as_of." },
        normaliseKeys: { type: "array", items: { type: "string", enum: ["trim", "lowercase"] }, description: "Applied to both keys before comparing. Default exact." },
        checks: {
          type: "array",
          description: "Conditions to count across the join.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Short label, echoed back with the count." },
              rows: { type: "string", enum: ["left", "right"], description: "Which file's rows are counted." },
              where: { type: "object", description: "A condition, see the tool description for the grammar." },
              sum: { type: "string", description: "Optional. A column to add up over the counted rows, as left.<column> or right.<column>, on the side named in rows." },
              days: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2, description: "Optional. Two date columns on the side named in rows, from and to. Returns the median, average, shortest and longest gap in days." },
            },
            required: ["name", "rows", "where"],
          },
        },
      },
      required: ["left", "right"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const left = args.left as { file?: unknown; key?: unknown } | undefined;
      const right = args.right as { file?: unknown; key?: unknown } | undefined;
      if (!left || typeof left.file !== "string" || typeof left.key !== "string") throw new Error("left needs file and key.");
      if (!right || typeof right.file !== "string" || typeof right.key !== "string") throw new Error("right needs file and key.");
      const request: MatchRequest = {
        left: { file: abs(left.file), key: left.key },
        right: { file: abs(right.file), key: right.key },
        asOf: str(args, "asOf", false),
        normaliseKeys: args.normaliseKeys as MatchRequest["normaliseKeys"],
        checks: args.checks as MatchRequest["checks"],
      };
      return matchFiles(request, rulesFrom(args));
    },
  },
  {
    name: "sift_fix_dry_run",
    title: "Sift: dry run a fix",
    description:
      `Show what a fix would change and what it would flag, without changing anything or writing any file. Fixes in this build: ${SUPPORTED_FIXES.join(", ")} (UK phone to +44 then 10 digits). ` +
      "Returns counts, masked change patterns, flagged row IDs with reasons, whether a guardrail will stop the fix, and a dryRunId to pass to sift_fix_apply. Always run this before applying a fix. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the CSV"),
        fix: { type: "string", enum: SUPPORTED_FIXES },
        rules: rulesProp,
      },
      required: ["file", "fix"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => dryRunFix(abs(str(args, "file")!), str(args, "fix")!, rulesFrom(args)),
  },
  {
    name: "sift_fix_apply",
    title: "Sift: apply a fix to a new file",
    description:
      "Apply a fix and write the result to a new file next to the input; the input is never overwritten and rows are never deleted. Saves a receipt with the old and new value of every changed row, and returns its path and receipt ID. " +
      "Enforces the rules file's guardrails: it stops if there was no dry run of this exact file (pass dryRunId), if the fix would change more than the allowed share of rows, or if the field is hands-off. " +
      "If it stops on the share limit, tell the person why; only pass maxShareChanged (0 to 1, this job only) when they have agreed to raise the limit. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the CSV"),
        fix: { type: "string", enum: SUPPORTED_FIXES },
        rules: rulesProp,
        dryRunId: { type: "string", description: "The dryRunId from sift_fix_dry_run on this same file and fix." },
        maxShareChanged: { type: "number", minimum: 0, maximum: 1, description: "Raise the share-of-rows limit for this job only. The rules file is not changed." },
      },
      required: ["file", "fix"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const max = args.maxShareChanged;
      if (max !== undefined && typeof max !== "number") throw new Error("maxShareChanged must be a number from 0 to 1.");
      return applyFix(abs(str(args, "file")!), str(args, "fix")!, rulesFrom(args), {
        dryRunId: str(args, "dryRunId", false),
        maxShareChanged: max as number | undefined,
      });
    },
  },
  {
    name: "sift_fix_undo",
    title: "Sift: undo a fix from its receipt",
    description:
      "Undo a fix using the receipt sift_fix_apply saved. Writes the restored file next to the original (never over it) and confirms by hash whether it matches the original byte for byte. Refuses if the fixed file was edited after Sift wrote it. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: { receipt: { type: "string", description: "Path to the .receipt.json file. Use an absolute path." } },
      required: ["receipt"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => undoFix(abs(str(args, "receipt")!)),
  },
];
