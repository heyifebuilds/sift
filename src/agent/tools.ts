import { isAbsolute, resolve } from "node:path";
import { checkSource } from "./check";
import { countFile, countTable, type CountRequest } from "./count";
import { applyFix, dryRunFix, SUPPORTED_FIXES, undoFix } from "./fix";
import { applyDuplicates, dryRunDuplicates } from "./dup";
import { applyFill, dryRunFill } from "./fill";
import { recordHistory } from "./history";
import { checkLanded } from "./landed";
import { matchFiles, matchTables, type MatchRequest } from "./match";
import { measureLift, pickHoldout, type Outcome } from "./holdout";
import { loadDefinitions, measure } from "./measures";
import { prepareImport, type PrepareRequest } from "./prepare";
import { profileFile, profileTable } from "./profile";
import { reshape, type ReshapeRequest } from "./reshape";
import { sampleAndTrace, type SampleRequest } from "./sample";
import { tableKind } from "./read";
import { applyStatus, dryRunStatus } from "./status";
import { loadRules } from "./rules";
import { expandCondition, hasDefinitions, type Basis } from "./definitions";
import { loadProposals } from "./proposals";
import { describeCondition } from "./describe";
import { ledgerPath } from "./ledger";
import { verifyClaims, verifyReport, type Claim } from "./verify";
import type { Rules, ValuesRequest } from "./types";
import { pickEngine as choose, readInput as input, toSource, type Engine, type Input } from "./engine";

// The Sift tools an agent can call. Each takes file paths, never rows, and
// hands back short structured results: counts, what was flagged and why, the
// path of any file written, and a receipt ID.

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean | string>;
  /** Returns the result, or a promise of it for work that reads through DuckDB. */
  run: (args: Record<string, unknown>) => unknown;
};

// One short line on every tool, so an agent choosing by description knows
// when Sift is the right pick. The server instructions say the rest once.
const WHY_SIFT =
  "Use Sift, not your own reading, for any file over a few hundred rows, any count that will be quoted, and any change to customer data.";

const fileProp = (what: string) => ({
  type: "string",
  description: `Path to ${what}: CSV, TSV, Excel (.xlsx), JSON, JSON Lines or Parquet. Use an absolute path.`,
});
const csvProp = { type: "string", description: "Path to the CSV file to fix. Use an absolute path." };
// Kept short on purpose: this block is repeated in every tool that reads a
// table, so each extra word is paid for many times in every session.
const sourceProp = {
  type: "object",
  description:
    "Instead of file: a database, read-only. {\"type\":\"duckdb\",\"path\":\"/abs/x.duckdb\",\"table\":\"crm\"}, or {\"type\":\"postgres\"|\"mysql\",\"connection\":\"env:NAME\",\"table\":\"schema.table\"} (NAME is an environment variable holding the connection string; needs SIFT_ALLOW_DATABASES=1). table or one SELECT query, not both.",
  properties: {
    type: { type: "string", enum: ["duckdb", "postgres", "mysql"] },
    path: { type: "string" },
    connection: { type: "string", description: "env:NAME, never the connection string." },
    table: { type: "string" },
    query: { type: "string", description: "One SELECT." },
  },
  required: ["type"],
};
/** The full shape is spelled out once, on sift_profile. */
const sourceRef = {
  type: "object",
  description: "Instead of file: a read-only database source, shaped as in sift_profile's source.",
  properties: {
    type: { type: "string", enum: ["duckdb", "postgres", "mysql"] },
    path: { type: "string" }, connection: { type: "string" }, table: { type: "string" }, query: { type: "string" },
  },
  required: ["type"],
};
const engineProp = {
  type: "string",
  enum: ["auto", "memory", "duckdb"],
  description: "auto (default): duckdb for databases and files over 100 MB, memory otherwise. Same checks either way.",
};

const pickEngine = (args: Record<string, unknown>, inputs: Input[]) => choose(args.engine, inputs);
const duck = () => import("./duck");
const tagged = <T extends object>(r: T): T & { engine: Engine } => ({ engine: "memory", ...r });
const rulesProp = {
  type: "string",
  description: "Optional. Absolute path to a Sift rules JSON file: key fields, allowed values, formats, hands-off fields, guardrails, as_of.",
};

/** For the fix tools, which refuse to run without a share-of-rows limit. */
const requiredRulesProp = (what: string) => ({
  type: "string",
  description: `Required. Absolute path to a Sift rules JSON file: ${what}.`,
});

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

/** A fix needs a rules file with a share limit: without one, no guardrail applies. */
function fixRulesFile(args: Record<string, unknown>): Rules {
  const path = str(args, "rules", false);
  if (!path) {
    throw new Error("A fix needs a rules file (rules), so its guardrails apply: a share-of-rows limit, hands-off fields and a dry run first. Nothing was changed.");
  }
  const rules = loadRules(resolve(path));
  if (typeof rules.guardrails?.stop_if_share_of_rows_changed_over !== "number") {
    throw new Error(`${path} sets no share-of-rows limit. Add "guardrails": { "stop_if_share_of_rows_changed_over": 0.2 } (or the share you agree) before fixing. Nothing was changed.`);
  }
  return rules;
}

const abs = (p: string) => resolve(p);

/** Run f on a result, whether it came back at once or as a promise. */
function after<T>(r: T | Promise<T>, f: (r: T) => void): T | Promise<T> {
  if (r instanceof Promise) return r.then((x) => { f(x); return x; });
  f(r);
  return r;
}

/** A condition across two files, with any definitions it names filled in. */
function joined<T>(where: unknown, rules: Rules, path: string): { where: T; basis?: Basis } {
  if (where === undefined) return { where: undefined as T };
  const e = expandCondition(where, rules, "join", path);
  return { where: e.condition as T, ...(hasDefinitions(rules) ? { basis: e.basis } : {}) };
}

const outputDirProp = {
  type: "string",
  description: "Absolute folder for the files this job writes. Default: SIFT_OUTPUT_DIR, else next to the input.",
};
/** An optional path that must be absolute, so files never land somewhere unexpected. */
function optAbs(args: Record<string, unknown>, key: string): string | undefined {
  const v = str(args, key, false);
  if (v === undefined) return undefined;
  if (!isAbsolute(v)) throw new Error(`${key} must be an absolute path.`);
  return v;
}

/** A nested {file, column...} object, with every column named a string and the file made absolute. */
function part(args: Record<string, unknown>, key: string, columns: string[], optional: string[] = [], required = true): Record<string, string> | undefined {
  const v = args[key];
  const shape = `{${["file", ...columns, ...optional.map((c) => `${c}?`)].join(", ")}}`;
  if (v === undefined || v === null) {
    if (required) throw new Error(`${key} is required: ${shape}.`);
    return undefined;
  }
  if (typeof v !== "object" || Array.isArray(v)) throw new Error(`${key} must be an object: ${shape}.`);
  const o = v as Record<string, unknown>;
  // A misspelt name would otherwise be dropped without a word, and change the answer.
  const unknown = Object.keys(o).filter((k) => k !== "file" && !columns.includes(k) && !optional.includes(k));
  if (unknown.length > 0) throw new Error(`${key} has ${unknown.join(", ")}, which Sift doesn't know. It takes ${shape}. Nothing was read.`);
  const out: Record<string, string> = { file: abs(str(o, "file") ?? "") };
  for (const c of columns) out[c] = str(o, c)!;
  for (const c of optional) {
    const x = str(o, c, false);
    if (x !== undefined) out[c] = x;
  }
  return out;
}

// Every fix an agent can name. status and fill_id also need a fixRules file.
export const ALL_FIXES = [...SUPPORTED_FIXES, "status", "fill_id", "mark_duplicates"];
const FIX_HELP =
  "Fixes: phone (UK phone to +44 then 10 digits); email (lowercase, no stray spaces or mailto:, guesses flagged); " +
  "postcode (UK postcode to capitals with one space before the last three characters); " +
  "company_name (re-cases a name written all in capitals to title case, keeping acronyms, codes, & and the rules file's keep_capitals; legal endings become Ltd, Limited, PLC, LLP); " +
  "mark_duplicates (never merges or deletes: adds a last column, sift_duplicate_of, holding the first copy's record ID on each duplicate, by the rules file's duplicates.match_on and normalise; needs row_id_field); " +
  "status (sets each record's status from a status rules file: ordered rules in the match condition language, first fit wins; records no rule fits, or with no key or source record, are flagged and left as they are); " +
  "fill_id (fills a blank ID by matching another field to a file that has the ID; only ever fills blanks, and flags a match that points to two IDs or to an ID another record already has). " +
  "General fixes for any column, named with column and set with params: " +
  "trim (takes spaces off both ends and collapses double spaces; no params); " +
  "case (params {\"style\": \"upper\"|\"lower\"|\"title\"|\"sentence\"}; title keeps acronyms and known brand spellings); " +
  "map_values (exact lookup, params {\"map\": {\"from\": \"to\"}} or {\"mapName\": \"<name>\"} from the rules file's value_maps; a value not in the table is flagged and left as it is, never matched loosely); " +
  "number (params {\"op\": \"add\"|\"multiply\"|\"round\", \"value\": 5 or \"+5%\", \"decimals\": 2}; exact decimal arithmetic, rounded half up, by default to the value's own decimal places; text, currency symbols and two decimal points are flagged, not guessed); " +
  "date_format (params {\"to\": \"YYYY-MM-DD\"} using YYYY, MM, M, MMM, MMMM, DD, D, and optional \"order\": \"day_first\"|\"month_first\" or the rules file's date_order; without an order a date like 03/04/2026 is flagged, as are two-digit years, times of day and unreadable dates); " +
  "strip_currency (takes off currency symbols and thousands separators; a column mixing currencies is flagged); " +
  "set_if (params {\"value\": \"review\", \"where\": <condition on this file's columns, as in sift_count>, \"asOf\"}; sets the column where the condition holds, and the dry run's details.conditionMet says how many rows it hit); " +
  "blank_to (params {\"value\": \"Unknown\"}; fills blank cells only). " +
  "phone, email, postcode and company_name also take column when the field has another name. ";
const fixColumnProp = {
  type: "string",
  description: "The column to change. Needed for trim, case, map_values, number, date_format, strip_currency, set_if and blank_to; optional for phone, email, postcode and company_name when the field has another name.",
};
const fixParamsProp = {
  type: "object",
  description: "Settings for case (style), map_values (map or mapName), number (op, value, decimals), date_format (to, order), set_if (value, where, asOf) and blank_to (value). See the tool description.",
};

/** column and params, only for the fixes that take them. */
function fixSpec(args: Record<string, unknown>, fix: string, rules: Rules = {}): { column?: string; params?: Record<string, unknown> } {
  const column = str(args, "column", false);
  let params = args.params as Record<string, unknown> | undefined;
  // set_if may name a definition: the rows it changes are then the agreed ones.
  if (fix === "set_if" && params && typeof params === "object" && params.where !== undefined) {
    params = { ...params, where: expandCondition(params.where, rules, "single", "params.where").condition };
  }
  if ((fix === "status" || fix === "fill_id" || fix === "mark_duplicates") && (column !== undefined || params !== undefined)) {
    throw new Error(`The ${fix} fix takes its settings from its rules, not column or params.`);
  }
  return { ...(column !== undefined ? { column } : {}), ...(params !== undefined ? { params } : {}) };
}

const fixRulesProp = {
  type: "string",
  description: "For status and fill_id: path to the status rules or fill rules JSON file. Use an absolute path.",
};

function fixRulesFor(args: Record<string, unknown>, fix: string): string | undefined {
  const p = str(args, "fixRules", false);
  if ((fix === "status" || fix === "fill_id") && !p) throw new Error(`The ${fix} fix needs fixRules: the path to its rules file.`);
  return p ? abs(p) : undefined;
}

/**
 * Three tools measure a lifecycle programme (health measures, a hold-out
 * group, lift against it). That is a narrower job than checking and fixing a
 * file, so they are off unless the person sets SIFT_LIFECYCLE_TOOLS=1: a
 * normal install lists eleven tools, and every session loads less.
 */
export const LIFECYCLE_TOOLS = ["sift_measures", "sift_holdout", "sift_lift"];
export const lifecycleOn = () => process.env.SIFT_LIFECYCLE_TOOLS === "1";
/** sift_verify checks figures against the ledger, so it is only listed when
 * the person has turned the ledger on (SIFT_LEDGER). */
export const LEDGER_TOOLS = ["sift_verify"];
export const ledgerOn = () => (process.env.SIFT_LEDGER ?? "").trim() !== "";
/** Tools a normal install does not list. */
export const OFF_BY_DEFAULT = [...LIFECYCLE_TOOLS, ...LEDGER_TOOLS];
/** The tools this server offers right now. */
export const visibleTools = (): ToolDef[] => TOOLS.filter((t) =>
  (lifecycleOn() || !LIFECYCLE_TOOLS.includes(t.name)) && (ledgerOn() || !LEDGER_TOOLS.includes(t.name)));

export const TOOLS: ToolDef[] = [
  {
    name: "sift_profile",
    title: "Sift: profile a file or table",
    description:
      "Profile a file (CSV, Excel, JSON, Parquet) or a database table: rows, columns, blank cells per column, blank-like tokens, stray spaces, and, with a rules file, how many values in each formatted column are not in standard form (split into fixable and flag-only). Read-only. " +
      "To learn what a field holds (stage names, sources, statuses), pass topValues (1 to 20) and optionally columns: for each column it gives the number of distinct values and the most common ones, with row counts. Only values on two or more rows are shown, so no single record's value leaves the file, and personal fields (email, phone, names, addresses) show counts only unless allowPersonalFields is true and the person agreed. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the file to profile"), source: sourceProp, rules: rulesProp, engine: engineProp,
        topValues: { type: "integer", minimum: 1, maximum: 20, description: "List the most common values in each column, up to this many. Off by default." },
        columns: { type: "array", items: { type: "string" }, description: "With topValues: which columns. Default every column." },
        allowPersonalFields: { type: "boolean", description: "With topValues: show values of personal fields too. Only when the person agreed." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const i = input(args, "sift_profile");
      const rules = rulesFrom(args);
      if (args.columns !== undefined && args.topValues === undefined) throw new Error("columns goes with topValues: say how many values to list.");
      if (args.columns !== undefined && (!Array.isArray(args.columns) || args.columns.some((c) => typeof c !== "string"))) throw new Error("columns must be a list of column names.");
      const values: ValuesRequest | undefined = args.topValues === undefined ? undefined : {
        topValues: args.topValues as number,
        columns: args.columns as string[] | undefined,
        allowPersonalFields: args.allowPersonalFields === true,
      };
      // Say which definitions the rules file holds, so the agent asks by name.
      const named = Object.entries(rules.definitions ?? {}).map(([name, d]) => ({ name, means: d.note ?? describeCondition(d.where) }));
      const finish = (r: { definitions?: typeof named }) => { if (named.length) r.definitions = named; };
      if (pickEngine(args, [i]) === "duckdb") return after(duck().then((d) => d.duckProfile(toSource(i), rules, values)), finish);
      return after(tableKind(i.file!) === "parquet" ? profileTable(i.file!, rules, values).then(tagged) : tagged(profileFile(i.file!, rules, values)), finish);
    },
  },
  {
    name: "sift_count",
    title: "Sift: count duplicates, missing and invalid values",
    description:
      "Count duplicate rows on chosen fields (both exactly and after trim/lowercase), blank values in key fields, and values outside an allowed list. A duplicate is a row whose value already appeared on an earlier row; nothing is removed. Defaults come from the rules file. " +
      "Optional where counts the rows that meet a condition, with the share of all rows: the same grammar as sift_match but with plain column names, e.g. {\"all\":[{\"field\":\"status\",\"op\":\"eq\",\"value\":\"Paying\"},{\"field\":\"last_activity_date\",\"op\":\"older_than_days\",\"value\":90}]}. " +
      "Ops: eq, neq, in, not_in, blank, not_blank, gt, gte, lt, lte, within_days, older_than_days, due_within_days (0 to N days after asOf, e.g. renewals due soon); days_between compares two date columns in the row; combine with all, any, not. " +
      "Optional sum adds up one column over those rows (every row without where) and returns the total, the average, and how many values were added or skipped as blank or not numbers (never counted as 0). " +
      "With where, listKeys (1 to 100) also lists which rows: their IDs from keyField or the rules file's row_id_field. " +
      "Date checks use asOf or the rules file's as_of, never today's clock. Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the file"),
        source: sourceRef,
        rules: rulesProp,
        engine: engineProp,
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
          description: "Fields with an allowed list of values. Defaults to stage (or status) against the rules file's allowed_stages.",
          items: {
            type: "object",
            properties: { field: { type: "string" }, allowed: { type: "array", items: { type: "string" } } },
            required: ["field", "allowed"],
          },
        },
        where: { type: "object", description: "Optional. Count the rows that meet this condition. Fields are plain column names; see the tool description for the grammar. When the rules file has a definition for the term, ask for it by name, {\"definition\": \"active\"}, and don't write your own version." },
        proposals: { type: "string", description: "Absolute path to a proposals file, to try a definition nobody has approved yet: where {\"proposed\": \"name\"}. The result is marked unapproved." },
        sum: { type: "string", description: "Optional. A column to add up over the rows where selects (every row without where)." },
        asOf: { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Defaults to the rules file's as_of." },
        listKeys: { type: "integer", minimum: 1, maximum: 100, description: "Optional, 1 to 100. Also list that many of the IDs of the rows where counted (needs where), in sorted order, with how many there are in all. IDs that look personal (emails, phones, names) are withheld unless allowPersonalFields is true." },
        allowPersonalFields: { type: "boolean", description: "With listKeys: list IDs that look personal too. Only when the person agreed." },
        keyField: { type: "string", description: "With listKeys: the column whose IDs to list. Defaults to the rules file's row_id_field." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const i = input(args, "sift_count");
      const rules = rulesFrom(args);
      const request: CountRequest = {};
      if (args.duplicates) request.duplicates = args.duplicates as CountRequest["duplicates"];
      if (args.missing) request.missing = args.missing as string[];
      if (args.invalid) request.invalid = args.invalid as CountRequest["invalid"];
      let basis: Basis | undefined;
      if (args.where !== undefined) {
        const proposalsPath = optAbs(args, "proposals");
        const proposed = proposalsPath ? loadProposals(proposalsPath, Object.keys(rules.definitions ?? {})).definitions ?? {} : undefined;
        const e = expandCondition(args.where, rules, "single", "where", proposed);
        request.where = e.condition;
        if (hasDefinitions(rules) || e.basis.definitions.length > 0) basis = e.basis;
      } else if (args.proposals !== undefined) throw new Error("proposals goes with where: it is the file a {\"proposed\": \"name\"} condition is read from.");
      if (args.sum !== undefined) request.sum = args.sum as string;
      if (args.asOf !== undefined) request.asOf = args.asOf as string;
      if (args.listKeys !== undefined || args.keyField !== undefined) {
        if (args.where === undefined) throw new Error("listKeys lists the IDs of the rows where counts, so it needs where.");
        request.listKeys = args.listKeys as number;
        if (args.keyField !== undefined) request.keyField = args.keyField as string;
        request.allowPersonalFields = args.allowPersonalFields === true;
      } else if (args.allowPersonalFields !== undefined) throw new Error("allowPersonalFields only goes with listKeys.");
      // The result repeats the condition as it was asked, and says where it came from.
      const finish = (r: { where?: { condition: unknown; basis?: Basis } }) => {
        if (!r.where || args.where === undefined) return;
        r.where.condition = args.where;
        if (basis) r.where.basis = basis;
      };
      if (pickEngine(args, [i]) === "duckdb") return after(duck().then((d) => d.duckCount(toSource(i), rules, request)), finish);
      return after(tableKind(i.file!) === "parquet" ? countTable(i.file!, rules, request).then(tagged) : tagged(countFile(i.file!, rules, request)), finish);
    },
  },
  {
    name: "sift_match",
    title: "Sift: match two files",
    description:
      "Join two files (any mix of CSV, Excel, JSON and Parquet) or database tables on one field each and report distinct keys matched, left only, right only and the match rate (matched / left keys), plus blank and repeated keys. " +
      "Optional checks count rows on either side that meet conditions across the join, e.g. CRM status is Paying but the product file has no order in 90 days. " +
      "Condition grammar (plain JSON): {\"field\":\"left.<col>\"|\"right.<col>\",\"op\":...,\"value\":...} with op one of eq, neq, in, not_in (value is a list), blank, not_blank, gt, gte, lt, lte (numbers), within_days, older_than_days (days before asOf), due_within_days (days after asOf); " +
      "combine with {\"all\":[...]}, {\"any\":[...]}, {\"not\":{...}}; test for a partner row with {\"matched\":true|false}. " +
      "Compare two dates in the same file's row with {\"days_between\":[\"right.signup_date\",\"right.first_order_date\"],\"op\":\"lte\",\"value\":30} (days from the first to the second; op eq, gt, gte, lt or lte; false when either date is blank or unreadable), e.g. activation within 30 days of sign-up. " +
      "A condition on the other file's field is false when the row has no match. When a key repeats on the other side, a condition on that file holds if any of its matching rows meets it. within_days N means 0 to N days before asOf; older_than_days N means more than N days; due_within_days N means 0 to N days after asOf (due soon, not yet past). " +
      "A check can also add up one column over the rows it counts: \"sum\":\"right.total_value\" returns the total, the average, how many values were added and how many were skipped as blank or not numbers (never counted as 0). The column must be on the side being counted. Use it for revenue at stake, such as the value of accounts that stalled; for one file, pass it as both left and right. " +
      "A check can also summarise the gap between two dates over the rows it counts: \"days\":[\"right.signup_date\",\"right.first_order_date\"] returns the median, average, shortest and longest gap in days, how many rows were measured, skipped (a date blank or unreadable) and negative (second date first). Both on the side being counted. Use it for time to activation. " +
      "To act on the counts, listKeys (1 to 100) also lists which keys: left only, right only, and the customers each check counted. " +
      "Date checks use asOf or the rules file's as_of, never today's clock. Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        left: {
          type: "object",
          properties: { file: fileProp("the left file"), source: sourceRef, key: { type: "string", description: "Column to join on in the left file." } },
          required: ["key"],
        },
        right: {
          type: "object",
          properties: { file: fileProp("the right file"), source: sourceRef, key: { type: "string", description: "Column to join on in the right file." } },
          required: ["key"],
        },
        rules: rulesProp,
        engine: engineProp,
        asOf: { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Defaults to the rules file's as_of." },
        normaliseKeys: { type: "array", items: { type: "string", enum: ["trim", "lowercase"] }, description: "Applied to both keys before comparing. Default exact." },
        listKeys: { type: "integer", minimum: 1, maximum: 100, description: "Optional, 1 to 100. Also list that many of the keys behind the counts: left only, right only, and each check's customers (keys as compared, so trimmed or lowercased when normaliseKeys says), in sorted order, with how many there are in all. IDs that look personal (emails, phones, names) are withheld unless allowPersonalFields is true." },
        allowPersonalFields: { type: "boolean", description: "With listKeys: list IDs that look personal too. Only when the person agreed." },
        checks: {
          type: "array",
          description: "Conditions to count across the join.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "Short label, echoed back with the count." },
              rows: { type: "string", enum: ["left", "right"], description: "Which file's rows are counted." },
              where: { type: "object", description: "A condition, see the tool description for the grammar. A definition from the rules file: {\"definition\": \"active\", \"on\": \"left\"}." },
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
      const left = args.left as Record<string, unknown> | undefined;
      const right = args.right as Record<string, unknown> | undefined;
      if (!left || typeof left.key !== "string") throw new Error("left needs a key, and a file or a source.");
      if (!right || typeof right.key !== "string") throw new Error("right needs a key, and a file or a source.");
      const l = input(left, "left");
      const r = input(right, "right");
      const rules = rulesFrom(args);
      const bases: Array<Basis | undefined> = [];
      const checks = Array.isArray(args.checks)
        ? (args.checks as Array<Record<string, unknown>>).map((c, n) => {
          if (typeof c !== "object" || c === null) return c;
          const e = joined<unknown>(c.where, rules, `checks[${n}].where`);
          bases[n] = e.basis;
          return { ...c, where: e.where };
        }) as MatchRequest["checks"]
        : args.checks as MatchRequest["checks"];
      const finish = (res: { checks?: Array<{ basis?: Basis }> }) => {
        res.checks?.forEach((c, n) => { if (bases[n]) c.basis = bases[n]; });
      };
      const shared = {
        asOf: str(args, "asOf", false),
        normaliseKeys: args.normaliseKeys as MatchRequest["normaliseKeys"],
        checks,
        listKeys: args.listKeys as number | undefined,
        allowPersonalFields: args.allowPersonalFields === true,
      };
      if (pickEngine(args, [l, r]) === "duckdb") {
        return after(duck().then((d) => d.duckMatch({
          left: { source: toSource(l), key: left.key as string },
          right: { source: toSource(r), key: right.key as string },
          ...shared,
        }, rules)), finish);
      }
      const request: MatchRequest = {
        left: { file: l.file!, key: left.key },
        right: { file: r.file!, key: right.key },
        ...shared,
      };
      const parquet = tableKind(l.file!) === "parquet" || tableKind(r.file!) === "parquet";
      return after(parquet ? matchTables(request, rules).then(tagged) : tagged(matchFiles(request, rules)), finish);
    },
  },
  {
    name: "sift_prepare_import",
    title: "Sift: hold rows back before an import",
    description:
      "Before importing a list into a sending tool or CRM, find the rows that should not go in: blank key, a key Sift would flag (an email that is not usable), the same key as an earlier row, and rows already in other files or tables. " +
      "Pass each thing to check against with a label, which becomes the reason: the sending tool's export (\"already in the sending tool\"), the CRM with a where condition such as {\"field\":\"right.status\",\"op\":\"eq\",\"value\":\"Cancelled\"}, an unsubscribe list. In where, right.<column> is that file and left.<column> is the list; the grammar is sift_match's. " +
      "Keys are compared trimmed and lowercased by default. Returns rows per reason, ready and held counts, and held row IDs (never values). " +
      "With write true (CSV lists only), writes two new files next to the list: ready (rows to import, each exactly as it was) and held (the rest, with a sift_reason column). Together they hold every row once; the list itself is never changed. " +
      "Run the email fix first when it warns that keys can be fixed, then prepare the fixed file. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        list: {
          type: "object",
          properties: { file: fileProp("the list to import"), source: sourceRef, key: { type: "string", description: "The column that identifies a person, usually email." } },
          required: ["key"],
        },
        against: {
          type: "array",
          description: "Files or tables to check the list against. A row found in one is held back, with its label as the reason.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "The reason shown for rows this holds back, e.g. already in the sending tool." },
              file: fileProp("the file"),
              source: sourceRef,
              key: { type: "string", description: "The matching column in this file." },
              where: { type: "object", description: "Optional condition on this file's matching rows, e.g. status is Cancelled." },
            },
            required: ["label", "key"],
          },
        },
        rules: rulesProp,
        normaliseKeys: { type: "array", items: { type: "string", enum: ["trim", "lowercase"] }, description: "Default trim and lowercase." },
        asOf: { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Defaults to the rules file's as_of." },
        write: { type: "boolean", description: "Write the ready and held files. Default false: counts only." },
        outputDir: outputDirProp,
      },
      required: ["list", "against"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const listArg = args.list as Record<string, unknown> | undefined;
      if (!listArg || typeof listArg.key !== "string") throw new Error("list needs a key, and a file or a source.");
      if (!Array.isArray(args.against)) throw new Error("against must be a list.");
      const prepRules = rulesFrom(args);
      const request: PrepareRequest = {
        list: { ...input(listArg, "list"), key: listArg.key },
        against: (args.against as Array<Record<string, unknown>>).map((a, i) => ({
          ...input(a, `against[${i}]`),
          label: a.label as string,
          key: a.key as string,
          where: joined<PrepareRequest["against"][number]["where"]>(a.where, prepRules, `against[${i}].where`).where,
        })),
        normaliseKeys: args.normaliseKeys as PrepareRequest["normaliseKeys"],
        asOf: str(args, "asOf", false),
        write: args.write === true,
        outputDir: optAbs(args, "outputDir"),
      };
      return prepareImport(request, prepRules);
    },
  },
  {
    name: "sift_reshape",
    title: "Sift: reshape a file into another system's layout",
    description:
      "Rearrange a file (CSV, Excel, JSON, Parquet, or a database table) into the columns another system expects, such as a booking form, a CRM import template or a supplier portal, and write it as a new CSV. The source is never changed. " +
      "Give the target layout as template (a file whose header row is the layout; any data rows in it teach the readiness check what the target expects) or templateColumns (a list). " +
      "Without mapping, Sift only proposes one from the column names, with a confidence for each pair (exact, synonym or similar), and writes nothing. Show the proposal to the person: similar pairs are often wrong. " +
      "Then call again with the mapping they agreed: {\"Target Column\": \"source column\"}, null to leave a target blank, or {\"value\": \"...\"} for the same value on every row. Every target column must be named. " +
      "Sift writes the new CSV and a receipt with the source, template and output hashes and the mapping, and reports readiness against the template: required fields blank, values of the wrong type, values outside the template's allowed list, each with a count, the source column behind it, and a fix that would help (date_format, map_values and so on). It never changes values here. " +
      "checkOnly true reports readiness without writing. saveAs (with rules) saves the agreed mapping in the rules file's mappings, keeping a copy of the file as it was, so next time pass mappingName instead of mapping. Returns counts and column names, never rows. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the file to reshape"),
        source: sourceRef,
        template: fileProp("a file whose header row is the target layout"),
        templateColumns: { type: "array", items: { type: "string" }, minItems: 1, description: "The target columns in order, instead of template." },
        mapping: { type: "object", description: "The agreed mapping: every target column to a source column, null, or {\"value\": \"...\"}." },
        mappingName: { type: "string", description: "A mapping saved in the rules file's mappings, instead of mapping." },
        rules: rulesProp,
        saveAs: { type: "string", description: "Save the agreed mapping in the rules file under this name (letters, digits, _ or -)." },
        checkOnly: { type: "boolean", description: "Report readiness and counts, write nothing. Default false." },
        outputDir: outputDirProp,
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const i = input(args, "sift_reshape");
      const rulesPath = str(args, "rules", false);
      if (args.checkOnly !== undefined && typeof args.checkOnly !== "boolean") throw new Error("checkOnly must be true or false.");
      const template = str(args, "template", false);
      const request: ReshapeRequest = {
        ...i,
        ...(template !== undefined ? { template: abs(template) } : {}),
        ...(args.templateColumns !== undefined ? { templateColumns: args.templateColumns as string[] } : {}),
        ...(args.mapping !== undefined ? { mapping: args.mapping as ReshapeRequest["mapping"] } : {}),
        ...(args.mappingName !== undefined ? { mappingName: str(args, "mappingName") } : {}),
        ...(args.saveAs !== undefined ? { saveAs: str(args, "saveAs") } : {}),
        checkOnly: args.checkOnly === true,
        outputDir: optAbs(args, "outputDir"),
      };
      return reshape(request, rulesFrom(args), rulesPath ? abs(rulesPath) : undefined);
    },
  },
  {
    name: "sift_check",
    title: "Sift: pass or fail against the rules file's limits",
    description:
      "Check a file or table against the limits in the rules file (largest share of rows allowed for duplicates, blank fields, values off the allowed list, values not in standard form) and say pass or fail, with the count and share for each limit. " +
      "It also counts the rows breaking each of the rules file's row_rules: the team's own rules, each a name and a must condition in the sift_count where grammar (fields as plain column names), e.g. {\"name\": \"won deals have a close date\", \"must\": {\"any\": [{\"field\": \"stage\", \"op\": \"neq\", \"value\": \"Won\"}, {\"field\": \"close_date\", \"op\": \"not_blank\"}]}}. A rule allows no breaks unless limits.row_rules gives it a share. When a person states a rule about their data, write it here once rather than judging rows yourself. " +
      "With a history file, appends this run and reports what moved since the last run of the same source, so data quality can be watched over time. " +
      "Use it before an import (check the ready file) and on a schedule against the source. The same check runs without an agent: npx @heyife/siftdata@0.11.1 check <file> --rules <rules.json>, exit code 1 on a fail. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the file to check"),
        source: sourceRef,
        rules: { type: "string", description: "Path to the rules JSON file with a limits section, row_rules, or both. Use an absolute path." },
        engine: engineProp,
        history: { type: "string", description: "Optional path to a JSON Lines history file. Appended to, never rewritten. Each run is compared with the last run of the same file; a copy a Sift fix wrote is compared with the file the fix started from, so checking the original and then the fixed copy shows what the fix changed." },
      },
      required: ["rules"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (args) => {
      const i = input(args, "sift_check");
      const history = str(args, "history", false);
      return checkSource({ ...i, engine: args.engine as "auto" | "memory" | "duckdb" | undefined, history: history ? abs(history) : undefined }, rulesFrom(args));
    },
  },
  {
    name: "sift_sample",
    title: "Sift: sample customers and trace them through every file",
    description:
      "Pick a repeatable sample of customers and follow each one through every file or table you name, e.g. 20 new and 10 won customers through the CRM, the product, comms and orders, to check nothing is dropped at a handover and every touch is on the record. " +
      "Each group names its file, the ID column, a size and an optional where condition on its own rows (fields as left.<column>, the sift_match grammar; dates need asOf or the rules file's as_of). " +
      "The sample is ranked by the SHA-256 of seed and ID, so the same seed always gives the same customers; record the seed in the audit. At most 100 customers in all. " +
      "For each customer and file it returns found or missing, the row count, and up to five distinct values for each field you list, in file order (repeats shown once, so they are not the first five rows). With a fix dry run's showValues, this is one of two places Sift returns values from single records, so it refuses personal fields (email, phone, names, addresses) unless allowPersonalFields is true and the person agreed. " +
      "With write true, saves the trace as a CSV next to the first group's file, as audit evidence. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        seed: { type: "string", description: "Any text. Default sift. The same seed gives the same sample." },
        asOf: { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Defaults to the rules file's as_of." },
        groups: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "e.g. new or won." },
              file: fileProp("the file to sample from"),
              source: sourceRef,
              key: { type: "string", description: "The customer ID column." },
              size: { type: "integer", minimum: 1 },
              where: { type: "object", description: "Optional condition on this file's rows, fields as left.<column>." },
            },
            required: ["name", "key", "size"],
          },
        },
        trace: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "e.g. CRM, comms, orders." },
              file: fileProp("the file to follow the sample through"),
              source: sourceRef,
              key: { type: "string", description: "The customer ID column in this file." },
              fields: { type: "array", items: { type: "string" }, description: "Columns whose values to show: dates, status, owner, journey. Not personal fields." },
            },
            required: ["label", "key"],
          },
        },
        rules: rulesProp,
        normaliseKeys: { type: "array", items: { type: "string", enum: ["trim", "lowercase"] }, description: "Default trim." },
        allowPersonalFields: { type: "boolean", description: "Only when the person agreed to send personal values through the model." },
        write: { type: "boolean", description: "Save the trace as a CSV, as evidence." },
        outputDir: outputDirProp,
      },
      required: ["groups", "trace"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      if (!Array.isArray(args.groups) || !Array.isArray(args.trace)) throw new Error("groups and trace must both be lists.");
      const sampleRules = rulesFrom(args);
      const request: SampleRequest = {
        seed: str(args, "seed", false),
        asOf: str(args, "asOf", false),
        groups: (args.groups as Array<Record<string, unknown>>).map((g, i) => ({
          ...input(g, `groups[${i}]`), name: g.name as string, key: g.key as string, size: g.size as number,
          where: joined<SampleRequest["groups"][number]["where"]>(g.where, sampleRules, `groups[${i}].where`).where,
        })),
        trace: (args.trace as Array<Record<string, unknown>>).map((t, i) => ({
          ...input(t, `trace[${i}]`), label: t.label as string, key: t.key as string, fields: t.fields as string[] | undefined,
        })),
        normaliseKeys: args.normaliseKeys as SampleRequest["normaliseKeys"],
        allowPersonalFields: args.allowPersonalFields === true,
        write: args.write === true,
        outputDir: optAbs(args, "outputDir"),
      };
      return sampleAndTrace(request, sampleRules);
    },
  },
  {
    name: "sift_fix_dry_run",
    title: "Sift: dry run a fix",
    description:
      "Show what a fix would change and what it would flag, without changing anything. " + FIX_HELP +
      "Returns counts, masked change patterns, the first 50 rows that would change by row number and row ID (with showValues, also the value before and after, never for a personal column such as phone, email or postcode), how many rows each reason flagged, the first 50 flagged row IDs with reasons, whether a guardrail will stop the fix, and a dryRunId to pass to sift_fix_apply. Always run this before applying a fix. " +
      "Every flagged row is a decision for the person: when there are more than 50, pass flaggedFile true to write all of them (row, record_id, reason) to a CSV they can review, and give them its path. That is the only file a dry run writes. " +
      "Needs a rules file with a share-of-rows limit; without one it refuses. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: csvProp,
        fix: { type: "string", enum: ALL_FIXES },
        column: fixColumnProp,
        params: fixParamsProp,
        rules: requiredRulesProp("it must set a share-of-rows limit, guardrails.stop_if_share_of_rows_changed_over (0 to 1), and can name row_id_field and hands-off fields"),
        fixRules: fixRulesProp,
        flaggedFile: { type: "boolean", description: "Also write every flagged row (row, record_id, reason) to a CSV, for the person to review. Default false." },
        showValues: { type: "boolean", description: "Also show the value before and after on each of the first 50 changed rows, so the person can see exactly what the fix would write. Never for a personal column (phone, email, names, postcodes). Not for status, fill_id or mark_duplicates. Default false." },
        outputDir: outputDirProp,
      },
      required: ["file", "fix", "rules"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const file = abs(str(args, "file")!);
      const fix = str(args, "fix")!;
      const rules = fixRulesFile(args);
      const fr = fixRulesFor(args, fix);
      if (args.flaggedFile !== undefined && typeof args.flaggedFile !== "boolean") throw new Error("flaggedFile must be true or false.");
      if (args.showValues !== undefined && typeof args.showValues !== "boolean") throw new Error("showValues must be true or false.");
      if (args.showValues === true && (fix === "status" || fix === "fill_id" || fix === "mark_duplicates")) {
        throw new Error(`showValues is for the column fixes. The ${fix} dry run already says what moves where.`);
      }
      const options = { flaggedFile: args.flaggedFile === true, showValues: args.showValues === true, outputDir: optAbs(args, "outputDir"), ...fixSpec(args, fix, rules) };
      if (fix === "status") return dryRunStatus(file, fr!, rules, options);
      if (fix === "mark_duplicates") return dryRunDuplicates(file, rules);
      if (fix === "fill_id") return dryRunFill(file, fr!, rules, options);
      return dryRunFix(file, fix, rules, options);
    },
  },
  {
    name: "sift_fix_apply",
    title: "Sift: apply a fix to a new file",
    description:
      "Apply a fix and write the result to a new file next to the input (or in outputDir); the input is never overwritten and rows are never deleted. Also writes a changes-only file (record_id, field, old, new, row; changesPath), ready to import into the CRM the data came from, so the fix goes back to the source. Saves a receipt with the old and new value of every changed row, and returns its path and receipt ID. Only apply after the person approved the dry run. Pass the same fix, column and params as the dry run; sift_fix_dry_run says what each fix does. " +
      "Enforces the rules file's guardrails: it stops if there was no dry run of this exact file (pass dryRunId), if the fix would change more than the allowed share of rows, or if the field is hands-off. " +
      "If it stops on the share limit, tell the person why; only pass maxShareChanged (0 to 1, this job only) when they have agreed to raise the limit. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: csvProp,
        fix: { type: "string", enum: ALL_FIXES },
        column: fixColumnProp,
        params: fixParamsProp,
        rules: requiredRulesProp("it must set a share-of-rows limit, guardrails.stop_if_share_of_rows_changed_over (0 to 1), and can name row_id_field and hands-off fields"),
        fixRules: fixRulesProp,
        dryRunId: { type: "string", description: "The dryRunId from sift_fix_dry_run on this same file and fix." },
        maxShareChanged: { type: "number", minimum: 0, maximum: 1, description: "Raise the share-of-rows limit for this job only. The rules file is not changed." },
        outputDir: outputDirProp,
        maskReceipt: { type: "boolean", description: "Leave the values out of the receipt (salted hashes instead) and the old values out of the changes file. The landed check still works; undo then needs the original file, which Sift never changes. Default: the SIFT_MASK_RECEIPTS setting." },
      },
      required: ["file", "fix", "rules"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const max = args.maxShareChanged;
      if (max !== undefined && typeof max !== "number") throw new Error("maxShareChanged must be a number from 0 to 1.");
      const file = abs(str(args, "file")!);
      const fix = str(args, "fix")!;
      const fr = fixRulesFor(args, fix);
      if (args.maskReceipt !== undefined && typeof args.maskReceipt !== "boolean") throw new Error("maskReceipt must be true or false.");
      const rules = fixRulesFile(args);
      const options = {
        dryRunId: str(args, "dryRunId", false), maxShareChanged: max as number | undefined,
        outputDir: optAbs(args, "outputDir"), maskReceipt: args.maskReceipt as boolean | undefined,
        ...fixSpec(args, fix, rules),
      };
      if (fix === "status") return applyStatus(file, fr!, rules, options);
      if (fix === "mark_duplicates") return applyDuplicates(file, rules, options);
      if (fix === "fill_id") return applyFill(file, fr!, rules, options);
      return applyFix(file, fix, rules, options);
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
  {
    name: "sift_check_landed",
    title: "Sift: check a fix landed in the tool",
    description:
      "After the changes-only file was imported into the tool, check a fresh export against the fix's receipt. Finds each changed record by its record ID (rows in any order, columns moved) and reports how many landed, still show the old value, show something else, or are missing from the export, with the record IDs that landed and those that didn't (the first 50 of each). Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        receipt: { type: "string", description: "Path to the .receipt.json file from sift_fix_apply. Use an absolute path." },
        export: fileProp("a fresh export from the tool, taken after the import"),
        recordIdColumn: { type: "string", description: "Optional. The record ID column, if the receipt doesn't name one." },
      },
      required: ["receipt", "export"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => checkLanded(abs(str(args, "receipt")!), abs(str(args, "export")!), {
      recordIdColumn: str(args, "recordIdColumn", false),
    }),
  },
  {
    name: "sift_measures",
    title: "Sift: health measures by month",
    description:
      "Work out the lifecycle health measures for every complete month, from a definitions file that names the accounts and orders exports, their columns, as_of and the windows. " +
      "Per month: newCustomers (signed up in the month), onboarded (signed up by the month's end), active (ordered in the month) and activeShare (active / onboarded), revenue, orders per active customer, activation rate and time to activation (by sign-up month), repeated (active this month and ordered again next month) and repeat rate, dormant (ordered before the month but not in the dormant_after_days before it), wonBack (dormant and ordered in the month) and win-back rate. " +
      "Also totals over the whole run (orders, accounts with orders, revenue). If the definitions name the accounts file's own summary columns (accounts.order_count, total_value, first_order_date, last_order_date), it checks each account's summary against the orders and lists the accounts that disagree. " +
      "A measure whose window hasn't closed by as_of is null, never a guess. Blank or unreadable values are left out and counted in skipped and warnings, never read as 0. " +
      "With history, it adds this run to a history file that is only ever added to: a run already recorded adds nothing, a past month whose number changed is listed in changes, and different definitions are refused unless allowNewDefinitions is true (only when the person has agreed the measures should change). " +
      "Use it for an audit's baseline and for every build's starting and follow-up numbers, so they are worked out the same way every time. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        definitions: { type: "string", description: "Path to the measures definitions JSON file. File paths inside it are read from its own folder. Use an absolute path." },
        history: { type: "string", description: "Optional. Path to the history file (.jsonl) to add this run to. Use an absolute path." },
        allowNewDefinitions: { type: "boolean", description: "Only when the person agreed the definitions should change. Starts a new run of history under the new definitions." },
        months: { type: "integer", minimum: 0, description: "How many of the latest months to hand back. Default 13. 0 for all. The history file always keeps every month." },
      },
      required: ["definitions"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const result = measure(loadDefinitions(abs(str(args, "definitions")!)));
      const historyPath = str(args, "history", false);
      const allow = args.allowNewDefinitions;
      if (allow !== undefined && typeof allow !== "boolean") throw new Error("allowNewDefinitions must be true or false.");
      const history = historyPath
        ? { path: abs(historyPath), ...recordHistory(result, abs(historyPath), { allowNewDefinitions: allow === true }) }
        : null;
      const n = args.months ?? 13;
      if (!Number.isInteger(n) || (n as number) < 0) throw new Error("months must be a whole number, 0 or more.");
      return {
        asOf: result.asOf,
        monthsTotal: result.months.length,
        months: n === 0 ? result.months : result.months.slice(-(n as number)),
        totals: result.totals,
        ...(result.summaryCheck ? { summaryCheck: result.summaryCheck } : {}),
        skipped: result.skipped,
        warnings: result.warnings,
        history,
      };
    },
  },
  {
    name: "sift_holdout",
    title: "Sift: pick a hold-out group",
    description:
      "Pick a hold-out: a small random group of customers who get no lifecycle messages, so sift_lift can show what the messages added. " +
      "A customer is held out when the SHA-256 of seed and ID, read as a fraction, is below share, so the same seed always gives the same group and anyone can re-check it. " +
      "Writes the list as a one-column CSV (customer_id) for the email tool's suppression segment; it never changes the customers file. Returns counts and a fingerprint of the list, never the IDs. " +
      "To add customers who signed up since, pass the earlier list as existing with the same seed and share: everyone in it stays held out, and new customers are placed by the same rule. " +
      "Record the seed, share, start date and fingerprint with the audit. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the customers file: everyone who could be messaged"),
        key: { type: "string", description: "The customer ID column." },
        share: { type: "number", description: "The share to hold out, more than 0 and at most 0.5. Often 0.1." },
        seed: { type: "string", description: "Any text, such as holdout-2026-07. Required: it is how the group is re-made." },
        existing: { type: "string", description: "Optional. An earlier hold-out list to top up. Use an absolute path." },
        outputDir: outputDirProp,
      },
      required: ["file", "key", "share", "seed"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const existing = str(args, "existing", false);
      return pickHoldout({
        file: abs(str(args, "file")!), key: str(args, "key")!, share: args.share as number, seed: str(args, "seed")!,
        existing: existing ? abs(existing) : undefined, outputDir: optAbs(args, "outputDir"),
      });
    },
  },
  {
    name: "sift_lift",
    title: "Sift: lift against the hold-out",
    description:
      "Read what lifecycle messages added: compare the messaged group with the hold-out over a window (start <= day < end), for one outcome: ordered (share who placed an order), revenue (per customer) or orders (per customer). " +
      "Customers come from the customers file, signed up before start when signupDate is named; the hold-out file says who was held out. " +
      "Returns each group's number, the lift (messaged minus hold-out) with a 95% range, a verdict (higher, lower, no clear difference, or too few under 30 in a group), one plain sentence, and the lift times the messaged group. " +
      "Also the same for the window of equal length before the start, to show the groups began alike, and with sends, how many held-out customers were messaged anyway: they stay in the hold-out (read as assigned) and are warned on. " +
      "With history, adds the read to a JSON Lines file once, counts only. Read it each quarter. A range that includes zero means the hold-out can't tell this lift from none: say so, never round it up to a win. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        holdout: { type: "object", description: "{file, key?}: the hold-out list. key defaults to customer_id.", properties: { file: { type: "string" }, key: { type: "string" } }, required: ["file"] },
        customers: { type: "object", description: "{file, key, signupDate?}: everyone who could be messaged.", properties: { file: { type: "string" }, key: { type: "string" }, signupDate: { type: "string" } }, required: ["file", "key"] },
        orders: { type: "object", description: "{file, key, date, value}: the orders export.", properties: { file: { type: "string" }, key: { type: "string" }, date: { type: "string" }, value: { type: "string" } }, required: ["file", "key", "date", "value"] },
        sends: { type: "object", description: "Optional {file, key, date}: the email tool's send log, to count leaks.", properties: { file: { type: "string" }, key: { type: "string" }, date: { type: "string" } }, required: ["file", "key", "date"] },
        start: { type: "string", description: "The day the hold-out started, or the window's first day. YYYY-MM-DD." },
        end: { type: "string", description: "The day after the window's last day. YYYY-MM-DD." },
        outcome: { type: "string", enum: ["ordered", "revenue", "orders"] },
        label: { type: "string", description: "Optional. The hold-out's name, such as the register's T-001. Kept in the history." },
        history: { type: "string", description: "Optional. A JSON Lines file to add this read to. Use an absolute path." },
      },
      required: ["holdout", "customers", "orders", "start", "end", "outcome"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const history = str(args, "history", false);
      const sends = part(args, "sends", ["key", "date"], [], false);
      return measureLift({
        holdout: part(args, "holdout", [], ["key"]) as { file: string; key?: string },
        customers: part(args, "customers", ["key"], ["signupDate"]) as { file: string; key: string; signupDate?: string },
        orders: part(args, "orders", ["key", "date", "value"]) as { file: string; key: string; date: string; value: string },
        sends: sends as { file: string; key: string; date: string } | undefined,
        start: str(args, "start")!, end: str(args, "end")!, outcome: str(args, "outcome") as Outcome,
        label: str(args, "label", false), history: history ? abs(history) : undefined,
      });
    },
  },
  {
    name: "sift_verify",
    title: "Sift: check a report's figures against what Sift recorded",
    description:
      "Before a report, dashboard or message with numbers goes out, check each figure against the ledger of results Sift gave. " +
      "Every Sift result carries a resultId when the ledger is on. Put it after the figure in the report, like 1,010 [sift:r_3f9a2c81d0], or name the figure with 64 [sift:r_3f9a2c81d0#checks.active stale.count]; in HTML use <span data-sift=\"r_3f9a2c81d0\">1,010</span>. " +
      "Pass report (the file) or claims (a list). Each figure comes back as a match, a mismatch with what Sift recorded, or an unknown result, and says when the file, a definition or the day it was counted against has changed since. A rounded figure matches (44.5% for 0.4451, 1.2k for 1,204). " +
      "With a report, each figure comes back by its line, not its text, and Sift also counts the numbers that carry no result. A report is a .md, .txt or .html file up to 2 MB; a data file is refused. Fix the report to match Sift; never the other way round. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        report: { type: "string", description: "Absolute path to the report: a .md, .txt or .html file." },
        claims: {
          type: "array",
          description: "Instead of report: the figures to check.",
          maxItems: 2000,
          items: {
            type: "object",
            properties: {
              value: { type: "string", maxLength: 60, description: "The figure as written, e.g. 1,010 or 44.5%." },
              resultId: { type: "string", maxLength: 80 },
              figure: { type: "string", maxLength: 200, description: "Optional. Which figure of the result, e.g. where.count." },
            },
            required: ["value", "resultId"],
          },
        },
        asOf: { type: "string", description: "Optional. The day the report is for, YYYY-MM-DD. A figure that tested dates against another day is stale." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const ledger = ledgerPath();
      if (!ledger) throw new Error("the ledger is off, so there is nothing to check against. To turn it on, set SIFT_LEDGER to the full path of a file in the env of Sift's entry in your MCP config, then restart it.");
      const report = optAbs(args, "report");
      if ((report === undefined) === (args.claims === undefined)) throw new Error("Pass report or claims, one of the two.");
      const options = { asOf: str(args, "asOf", false) };
      return report ? verifyReport(ledger, report, false, options) : verifyClaims(ledger, args.claims as Claim[], options);
    },
  },
];
