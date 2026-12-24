import { isAbsolute, resolve } from "node:path";
import { checkSource } from "./check";
import { countFile, countTable, type CountRequest } from "./count";
import { reviewChange, type Expected } from "./change";
import { matchFiles, matchTables, type MatchRequest } from "./match";
import { prepareImport, type PrepareRequest } from "./prepare";
import { profileFile, profileTable } from "./profile";
import { sampleAndTrace, type SampleRequest } from "./sample";
import { tableKind } from "./read";
import { loadRules } from "./rules";
import { expandCondition, hasDefinitions, type Basis } from "./definitions";
import { loadProposals } from "./proposals";
import { describeCondition } from "./describe";
import { ledgerPath } from "./ledger";
import { checkSources, compareResults, compareVersions, judgeQuery, listDefinitions, noteSources, type SourceReading, type Version } from "./held";
import { approveProposals, checkProposals, type Proposals } from "./proposals";
import { readApproveArgs, redeemTicket } from "./approval";
import { writeGlossary } from "./glossary";
import { asProposal, readTerms, settle, termKey, termsReport, withTerms, type Settle } from "./seen";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { pinnedRules } from "./locks";
import { verifyClaims, verifyReport, type Claim } from "./verify";
import type { Rules, ValuesRequest } from "./types";
import { pickEngine as choose, readInput as input, toSource, type Engine, type Input } from "./engine";

// The Sift tools an agent can call. Each takes file paths, never rows, and
// hands back short structured results: counts, what was flagged and why, and
// the path of any file written. Sift checks; it never changes the data.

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
  "Use Sift, not your own reading, for any file over a few hundred rows, any count that will be quoted, and any check on a change to customer data.";

const fileProp = (what: string) => ({
  type: "string",
  description: `Absolute path to ${what}: CSV, TSV, Excel (.xlsx), JSON, JSON Lines or Parquet.`,
});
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
/** The full shape is spelled out once, on sift_profile. The server still
 * checks every call against these properties; the tool list sends only the
 * description (see listedSchema), since the list is paid for every session. */
const sourceRef = {
  type: "object",
  description: "Instead of file: a read-only database, as in sift_profile's source.",
  properties: {
    type: { type: "string", enum: ["duckdb", "postgres", "mysql"] },
    path: { type: "string" }, connection: { type: "string" }, table: { type: "string" }, query: { type: "string" },
  },
  required: ["type"],
};
/** An input schema as the tool list sends it: each database source after
 * sift_profile's is cut to its description. Calls are checked against the
 * full schema. */
export function listedSchema(schema: unknown): unknown {
  if (schema === sourceRef) return { type: "object", description: sourceRef.description };
  if (Array.isArray(schema)) return schema.map(listedSchema);
  if (schema && typeof schema === "object") return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, listedSchema(v)]));
  return schema;
}

const engineProp = {
  type: "string",
  enum: ["auto", "memory", "duckdb"],
  description: "auto (default): duckdb for databases and files over 100 MB, else memory. Same checks.",
};

const asOfProp = { type: "string", description: "\"Today\" for date conditions, YYYY-MM-DD. Default: the rules file's as_of." };

const pickEngine = (args: Record<string, unknown>, inputs: Input[]) => choose(args.engine, inputs);
const duck = () => import("./duck");
const tagged = <T extends object>(r: T): T & { engine: Engine } => ({ engine: "memory", ...r });
const rulesProp = {
  type: "string",
  description: "Optional. Absolute path to a Sift rules file (key fields, allowed values, formats, hands_off, definitions, row rules, as_of).",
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

/** A rules file named inside an argument, where the server's own check does
 * not look: with SIFT_RULES_FILE set, it must be that file. */
function onlyPinned(rulesFile: string): void {
  const pinned = pinnedRules();
  if (pinned && resolve(rulesFile) !== pinned) throw new Error(`This Sift is set to one rules file (SIFT_RULES_FILE: ${pinned}), so it won't use ${rulesFile}. Nothing was changed.`);
}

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
  description: "Absolute folder for this job's files. Default: SIFT_OUTPUT_DIR, else beside the input.",
};
/** An optional path that must be absolute, so files never land somewhere unexpected. */
function optAbs(args: Record<string, unknown>, key: string): string | undefined {
  const v = str(args, key, false);
  if (v === undefined) return undefined;
  if (!isAbsolute(v)) throw new Error(`${key} must be an absolute path.`);
  return v;
}

/** sift_verify checks figures against the ledger, so it is only listed when
 * the person has turned the ledger on (SIFT_LEDGER). */
export const LEDGER_TOOLS = ["sift_verify"];
export const ledgerOn = () => (process.env.SIFT_LEDGER ?? "").trim() !== "";
/** Tools a normal install does not list. */
export const OFF_BY_DEFAULT = [...LEDGER_TOOLS];
/** The tools this server offers right now. */
export const visibleTools = (): ToolDef[] => TOOLS.filter((t) =>
  ledgerOn() || !LEDGER_TOOLS.includes(t.name));

export const TOOLS: ToolDef[] = [
  {
    name: "sift_profile",
    title: "Sift: profile a file or table",
    description:
      "Profile a file (CSV, Excel, JSON, Parquet) or database table: rows, columns, blanks per column, blank-like tokens, stray spaces and, with a rules file, values not in standard form per formatted column (fixable and flag-only). " +
      "To learn what a field holds, topValues (1 to 20), optionally with columns, gives each column's number of distinct values and the most common ones with row counts. Only values on two or more rows are shown; personal fields (email, phone, names, addresses) show counts only unless allowPersonalFields is true and the person agreed. Read-only. " +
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
      "Count duplicate rows on chosen fields (exact and after trim/lowercase; a duplicate repeats an earlier row's value, and nothing is removed), blanks in key fields, and values off an allowed list. Defaults come from the rules file. " +
      "where counts the rows meeting a condition, with their share: sift_match's grammar with plain column names, e.g. {\"all\":[{\"field\":\"status\",\"op\":\"eq\",\"value\":\"Paying\"},{\"field\":\"last_activity_date\",\"op\":\"older_than_days\",\"value\":90}]}. " +
      "sum adds up one column over those rows (all rows without where): total, average, and how many values were added or skipped as blank or not numbers (never counted as 0). With where, listKeys (1 to 100) lists the rows' IDs from keyField or the rules file's row_id_field. " +
      "Dates use asOf or the rules file's as_of, never today's clock. Read-only. " +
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
        where: { type: "object", description: "Optional. Count the rows that meet this condition. Fields are plain column names; the grammar is in sift_match's description. When the rules file has a definition for the term, ask for it by name, {\"definition\": \"active\"}, and don't write your own version." },
        proposals: { type: "string", description: "Absolute path to a proposals file, to try a definition nobody has approved yet: where {\"proposed\": \"name\"}. The result is marked unapproved." },
        sum: { type: "string", description: "Optional. A column to add up over the rows where selects (every row without where)." },
        asOf: asOfProp,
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
      "Join two files (any mix of CSV, Excel, JSON, Parquet) or database tables on one field each: distinct keys matched, left only and right only, the match rate (matched / left keys), and blank and repeated keys. " +
      "checks count rows on either side that meet a condition across the join, e.g. CRM status is Paying but the product file has no order in 90 days. " +
      "Condition grammar, shared by every Sift tool (sift_count, sift_check row_rules and expected use plain column names, no left./right.): {\"field\":\"left.<col>\"|\"right.<col>\",\"op\":...,\"value\":...}; op eq, neq, in, not_in (value a list), blank, not_blank, gt, gte, lt, lte, within_days N (0 to N days before asOf), older_than_days N (more than N days before), due_within_days N (0 to N days after asOf: due soon, not yet past). Combine with {\"all\":[...]}, {\"any\":[...]}, {\"not\":{...}}; {\"matched\":true|false} tests for a partner row. " +
      "{\"days_between\":[\"right.signup_date\",\"right.first_order_date\"],\"op\":\"lte\",\"value\":30} compares two dates in one row, first to second (op eq, gt, gte, lt or lte; false when either is blank or unreadable), e.g. activation within 30 days. " +
      "A condition on the other file's field is false for a row with no match; when a key repeats there, it holds if any matching row meets it. " +
      "In a check, \"sum\":\"right.total_value\" adds up a column over the rows counted (total, average, values added, values skipped as blank or not numbers, never counted as 0), e.g. revenue at stake; \"days\":[\"right.signup_date\",\"right.first_order_date\"] gives the median, average, shortest and longest gap in days, with rows measured, skipped and negative, e.g. time to activation. Both on the side counted; for one file, pass it as left and right. " +
      "listKeys (1 to 100) lists the keys behind the counts: left only, right only, and each check's customers. Dates use asOf or the rules file's as_of, never today's clock. Read-only. " +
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
        asOf: asOfProp,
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
      "Before importing a list into a sending tool or CRM, find the rows that should not go in: blank key, a key Sift flags (an unusable email), a repeat of an earlier row's key, and rows already in other files or tables. " +
      "Give each file to check against a label, which becomes the reason: the sending tool's export (\"already in the sending tool\"), the CRM with a where such as {\"field\":\"right.status\",\"op\":\"eq\",\"value\":\"Cancelled\"}, an unsubscribe list. In where, right.<column> is that file and left.<column> the list (sift_match's grammar). " +
      "Keys are compared trimmed and lowercased by default. Returns rows per reason, ready and held counts, and held row IDs, never values. " +
      "write true (CSV lists only) writes two new files beside the list: ready (rows to import, each unchanged) and held (the rest, with a sift_reason column), every row in exactly one of them. The list itself is never changed. " +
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
        asOf: asOfProp,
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
    name: "sift_check",
    title: "Sift: pass or fail against the rules file's limits",
    description:
      "Check a file or table against the rules file's limits (largest share of rows allowed for duplicates, blanks, values off the allowed list, values not in standard form): pass or fail, with the count and share for each. " +
      "It also counts the rows breaking each of the rules file's row_rules, the team's own rules: a name and a must condition in sift_count's where grammar, e.g. {\"name\":\"won deals have a close date\",\"must\":{\"any\":[{\"field\":\"stage\",\"op\":\"neq\",\"value\":\"Won\"},{\"field\":\"close_date\",\"op\":\"not_blank\"}]}}. A rule allows no breaks unless limits.row_rules gives it a share. When a person states a rule about their data, write it here once rather than judging rows yourself. " +
      "With history, appends this run and says what moved since the last run of the same source. Use it before an import (on the ready file) and on a schedule. Without an agent: npx @heyife/siftdata@0.16.0 check <file> --rules <rules.json>, exit code 1 on a fail. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        file: fileProp("the file to check"),
        source: sourceRef,
        rules: { type: "string", description: "Path to the rules JSON file with a limits section, row_rules, or both. Use an absolute path." },
        engine: engineProp,
        history: { type: "string", description: "Optional path to a JSON Lines history file. Appended to, never rewritten. Each run is compared with the last run of the same file." },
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
      "Pick a repeatable sample of customers and follow each one through every file or table you name, e.g. 20 new and 10 won customers through the CRM, product, comms and orders, to check nothing is dropped at a handover. " +
      "Each group names its file, ID column, size and an optional where on its own rows (fields as left.<column>, sift_match's grammar; dates need asOf or the rules file's as_of). " +
      "The sample is ranked by the SHA-256 of seed and ID, so the same seed gives the same customers: record it in the audit. At most 100 customers. " +
      "For each customer and file: found or missing, the row count, and up to five distinct values for each field you list, in file order (repeats shown once, so not the first five rows). These are values from single records, so personal fields (email, phone, names, addresses) are refused unless allowPersonalFields is true and the person agreed. " +
      "write true saves the trace as a CSV beside the first group's file, as audit evidence. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        seed: { type: "string", description: "Any text. Default sift. The same seed gives the same sample." },
        asOf: asOfProp,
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
    name: "sift_review_change",
    title: "Sift: review a change to records, before against after",
    description:
      "After work that changed records (an import, an agent's updates through a connector, a sync), check the change: give the records as they were before and as they are after, matched by record ID. " +
      "Reports rows added, removed and changed and which fields changed on how many rows, and fails when a hands_off field changed or a record that met a row rule before breaks it now. " +
      "With expected (the fields and rows the work was meant to change), it also fails on anything else that changed. " +
      "Save the records before the work starts. It says a change was allowed and expected, not that each new value is right. Counts, field names and record IDs only, never a cell value. Read-only. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        before: fileProp("the records as they were before the work"),
        after: fileProp("the records as they are after it"),
        rules: rulesProp,
        key: { type: "string", description: "The record ID column, unique on every row. Defaults to the rules file's row_id_field." },
        expected: {
          type: "object",
          description: "What the work was meant to do. Anything else that changed fails.",
          properties: {
            fields: { type: "array", items: { type: "string" }, description: "The only fields it may change." },
            where: { type: "object", description: "The only rows it may change: a condition on the row as it was before, in the sift_count grammar. A definition can be asked for by name." },
            max_rows: { type: "integer", minimum: 0, description: "The most rows it may change." },
            rows_added: { type: "boolean", description: "May it add rows? Default false." },
            rows_removed: { type: "boolean", description: "May it remove rows? Default false." },
          },
          additionalProperties: false,
        },
        asOf: asOfProp,
        allowPersonalFields: { type: "boolean", description: "List record IDs even when they look personal. Only when the person agreed." },
      },
      required: ["before", "after"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => reviewChange({
      before: abs(str(args, "before")!), after: abs(str(args, "after")!),
      ...(str(args, "key", false) ? { key: str(args, "key", false) } : {}),
      ...(args.expected !== undefined ? { expected: args.expected as Expected } : {}),
      ...(str(args, "asOf", false) ? { asOf: str(args, "asOf", false) } : {}),
      allowPersonalFields: args.allowPersonalFields === true,
    }, rulesFrom(args)),
  },
  {
    name: "sift_definitions",
    title: "Sift: the team's approved definitions",
    description:
      "What the team's own terms mean (\"active\", \"paying\", \"churned\"), as a person approved them. Call it before you count or report anything that uses one, and use the approved version, never your own. " +
      "With rules alone: every definition, its meaning, source, when it was approved, and the exact approved query if it has one; run that query word for word with your own tool. " +
      "With query: whether a query is an approved one. Sift compares the text, setting aside comments, spacing and capitals; it can't read what a query means, so another query is \"not approved\", never \"wrong\". " +
      "With file and versions: when sources disagree about a term, count each version on the same file and how many rows each pair disagrees on, so the person can pick one. " +
      "With term: look one term up by name. " +
      "With sources: each source's wording as you read it now, against what was approved, to catch a source that changed; pass terms (Sift's terms file) too and the next session is told. " +
      "With results and key: two saved results for one term, such as two files the hook saved: how many records are in both, in only one, and what each gap's records have in common. " +
      "Sift connects to nothing here: you read the sources and run the queries. It changes no data. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        rules: { type: "string", description: "Absolute path to the rules file that holds the definitions. Not needed when Sift was set up with one." },
        query: { type: "string", maxLength: 20000, description: "Optional. A query's text, to ask whether it is an approved one." },
        file: fileProp("the data file to count versions on"),
        versions: {
          type: "array", minItems: 2, maxItems: 8,
          description: "With file: the versions of one term to compare. where uses the sift_count grammar.",
          items: { type: "object", properties: { label: { type: "string", maxLength: 200, description: "Where this version came from." }, where: { type: "object" } }, required: ["label", "where"] },
        },
        asOf: { type: "string", description: "With versions that test dates: \"today\", YYYY-MM-DD." },
        term: { type: "string", maxLength: 200, description: "Optional. A term's name or part of it, to list only the definitions that match." },
        terms: { type: "string", description: "With sources: absolute path to Sift's terms file, to keep what the check found." },
        results: {
          type: "array", minItems: 2, maxItems: 2,
          description: "With key: two saved results for one term, to compare record by record.",
          items: { type: "object", properties: { label: { type: "string", maxLength: 200 }, file: { type: "string", description: "Absolute path." } }, required: ["label", "file"] },
        },
        key: { type: "string", maxLength: 200, description: "With results: the column that identifies a record in both, e.g. account_id." },
        sources: {
          type: "array", minItems: 1, maxItems: 200,
          description: "Optional. Each source's wording as read now.",
          items: { type: "object", properties: { definition: { type: "string" }, wording: { type: "string", maxLength: 5000 } }, required: ["definition", "wording"] },
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (args) => {
      const rules = rulesFrom(args);
      const file = optAbs(args, "file");
      if ((file === undefined) !== (args.versions === undefined)) throw new Error("file and versions go together: the versions are counted on the file.");
      if (args.asOf !== undefined && file === undefined) throw new Error("asOf only goes with versions.");
      if ((args.results === undefined) !== (args.key === undefined)) throw new Error("results and key go together: key is the column that identifies a record in both results.");
      const termsFile = optAbs(args, "terms");
      if (termsFile !== undefined && args.sources === undefined) throw new Error("terms only goes with sources.");
      const asked = [args.query, file, args.sources, args.results, args.term].filter((v) => v !== undefined).length;
      if (asked > 1) throw new Error("Ask one thing per call: term, query, file with versions, results with key, or sources.");
      if (args.results !== undefined) {
        const r = args.results as Array<{ label: string; file: string }>;
        if (!Array.isArray(r) || r.length !== 2 || !r.every((x) => x && typeof x.label === "string" && typeof x.file === "string" && isAbsolute(x.file))) throw new Error("results needs two, each {\"label\": \"where it came from\", \"file\": \"/absolute/path\"}.");
        return compareResults(r[0], r[1], str(args, "key")!);
      }
      if (file) return compareVersions(file, rules, args.versions as Version[], str(args, "asOf", false));
      if (asked === 1 && !hasDefinitions(rules)) throw new Error(str(args, "rules", false) ? "That rules file has no definitions." : "No rules file was given, so there are no definitions to check against. Pass rules.");
      if (args.query !== undefined) return judgeQuery(rules, str(args, "query")!);
      if (args.sources !== undefined) {
        const sources = checkSources(rules, args.sources as SourceReading[]);
        if (termsFile) withTerms(termsFile, (store) => noteSources(store, sources, Date.now()));
        return { sources, ...(termsFile ? { kept: termsFile } : {}) };
      }
      let definitions = listDefinitions(rules);
      if (args.term !== undefined) {
        const want = termKey(str(args, "term")!);
        const hits = definitions.filter((d) => termKey(d.name).includes(want) || want.includes(termKey(d.name)));
        return {
          definitions: hits,
          note: hits.length === 0
            ? `No definition matches "${str(args, "term")}". The rules file has ${definitions.length}. A figure for this term comes from no approved definition: say so when you report it.`
            : "Use the approved version. For one with a query, run that query exactly as written.",
        };
      }
      return {
        definitions,
        note: definitions.length === 0
          ? "No definitions yet. They build up from use: sift_terms lists the terms seen in your queries, and the person approves the ones that are theirs."
          : definitions.some((d) => d.unapproved)
            ? "A definition marked unapproved has no approval date. Don't quote a figure from it as agreed."
            : "Use these by name. For one with a query, run that query exactly as written.",
      };
    },
  },
  {
    name: "sift_terms",
    title: "Sift: terms seen in use, and approving them",
    description:
      "The glossary builds from real work: Sift's hook notes each calculation a query names (count(*) AS activated_accounts) and says when one name is computed two ways. This tool acts on that. " +
      "With terms alone: only what needs the person, the most used first: terms with two versions nobody has settled, and approved terms with no query. Pass rules so what the rules file answers is left out. With name: one term in full. With all: every name. " +
      "With settle: record the person's answer about a term: keep (a version's id) for the version they mean, rename when a version is really another term, ignore when it is not one of their terms. Only record what the person said. " +
      "With propose: put a seen term into the proposals file, ready for the person to approve. " +
      "With approve: ask the person to approve proposals. Sift's hook makes Claude Code show the exact definitions with allow and deny; only their allow writes the rules file. Show them each count first. If it is refused, tell them the terminal command it gives. Never work around a refusal. " +
      "It changes Sift's own files and, on approval, the rules file. Never your data. " +
      WHY_SIFT,
    inputSchema: {
      type: "object",
      properties: {
        terms: { type: "string", description: "Absolute path to Sift's terms file, as named in the hooks file (terms). Not needed with approve." },
        rules: { type: "string", description: "Optional. Absolute path to the rules file. Not needed when Sift was set up with one." },
        name: { type: "string", maxLength: 200, description: "One term, in full." },
        all: { type: "boolean", description: "true: every term, one short line each." },
        settle: {
          type: "object",
          description: "The person's answer about one term.",
          properties: {
            name: { type: "string", maxLength: 200 },
            keep: { type: "string", maxLength: 40, description: "The id of the version they mean." },
            ignore: { type: "boolean", description: "true: this name is not one of their terms." },
            rename: { type: "object", properties: { id: { type: "string" }, to: { type: "string", maxLength: 200 } }, required: ["id", "to"] },
          },
          required: ["name"],
        },
        propose: {
          type: "object",
          description: "Put a seen term into a proposals file.",
          properties: {
            name: { type: "string", maxLength: 200 },
            id: { type: "string", maxLength: 40, description: "Which version, when the term has more than one and none is settled." },
            proposals: { type: "string", description: "Absolute path to the proposals file. Made if it is not there." },
            rules: { type: "string", description: "Optional. Absolute path to the rules file, so the proposal is checked against what is approved." },
          },
          required: ["name", "proposals"],
        },
        approve: {
          type: "object",
          description: "Ask the person to approve up to 5 proposals.",
          properties: {
            rules: { type: "string", description: "Absolute path to the rules file." },
            proposals: { type: "string", description: "Absolute path to the proposals file." },
            items: { type: "array", minItems: 1, maxItems: 5, items: { type: "string" }, description: "e.g. [\"definition:activated accounts\"]." },
          },
          required: ["rules", "proposals", "items"],
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (args) => {
      const asked = [args.settle, args.propose, args.approve].filter((v) => v !== undefined).length;
      if (asked > 1) throw new Error("Do one thing per call: settle, propose or approve.");
      const today = new Date().toISOString().slice(0, 10);
      if (args.approve !== undefined) {
        const a = readApproveArgs(args.approve);
        onlyPinned(a.rules);
        const seen = redeemTicket(a, Date.now());
        const done = approveProposals(a.rules, a.proposals, a.items, today, seen);
        const glossary = writeGlossary(a.rules, today, optAbs(args, "terms"));
        return { ...done, approvedBy: "the person, through Claude Code's prompt", ...(glossary.written ? { glossary: glossary.written } : { glossaryNote: glossary.skipped }) };
      }
      const termsFile = optAbs(args, "terms");
      if (!termsFile) throw new Error("Pass terms: the absolute path of Sift's terms file, as the hooks file names it (terms), e.g. /project/.sift/terms.json.");
      if (args.settle !== undefined) return { done: withTerms(termsFile, (store) => settle(store, args.settle as Settle)) };
      if (args.propose !== undefined) {
        const p = args.propose as { name?: unknown; id?: unknown; proposals?: unknown; rules?: unknown };
        if (typeof p.name !== "string" || typeof p.proposals !== "string" || !isAbsolute(p.proposals)) throw new Error("propose needs name and proposals, the absolute path of the proposals file.");
        if (p.rules !== undefined && (typeof p.rules !== "string" || !isAbsolute(p.rules))) throw new Error("propose.rules must be an absolute path.");
        if (typeof p.rules === "string") onlyPinned(p.rules);
        const held = p.rules && existsSync(p.rules as string) ? loadRules(p.rules as string) : rulesFrom(args);
        const { name, definition } = asProposal(readTerms(termsFile), p.name, typeof p.id === "string" ? p.id : undefined, held);
        const approved = Object.keys(held.definitions ?? {});
        const before: Proposals = existsSync(p.proposals) ? checkProposals(JSON.parse(readFileSync(p.proposals, "utf8")), p.proposals, approved) : { kind: "sift-proposals" };
        const after = checkProposals({ ...before, definitions: { ...(before.definitions ?? {}), [name]: definition } }, p.proposals, approved);
        const tmp = `${p.proposals}.tmp-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(after, null, 2) + "\n");
        renameSync(tmp, p.proposals);
        return { proposed: `definition:${name}`, proposals: p.proposals, next: "Show the person what it means and a figure from it, then ask them to approve it: sift_terms with approve." };
      }
      const name = str(args, "name", false);
      if (name !== undefined && args.all === true) throw new Error("Pass name for one term, or all for every name, not both.");
      return termsReport(readTerms(termsFile), rulesFrom(args), { name, all: args.all === true });
    },
  },
  {
    name: "sift_verify",
    title: "Sift: check a report's figures against what Sift recorded",
    description:
      "Before a report, dashboard or message with numbers goes out, check each figure against the ledger of results Sift gave. " +
      "Each Sift result carries a resultId. Tag the figure with it: 1,010 [sift:r_3f9a2c81d0], or name which figure, 64 [sift:r_3f9a2c81d0#checks.active stale.count]; in HTML, <span data-sift=\"r_3f9a2c81d0\">1,010</span>. For one of the team's terms, add it: 1,010 [sift:r_3f9a2c81d0 term=paying], and the figure fails unless that result used the approved definition. " +
      "Pass report (a .md, .txt or .html file up to 2 MB; a data file is refused) or claims. Each figure is a match, a mismatch with what Sift recorded, or an unknown result, and is marked when the file, a definition or the day it was counted against has changed since. A rounded figure matches (44.5% for 0.4451, 1.2k for 1,204). A report's figures come back by line, with a count of the numbers that carry no result. Fix the report to match Sift, never the other way round. Read-only.",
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
              term: { type: "string", maxLength: 200, description: "Optional. The team's term the figure is for. The result must have used its approved definition." },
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
