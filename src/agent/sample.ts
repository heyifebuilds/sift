import { createHash } from "node:crypto";
import { basename, extname, join } from "node:path";
import Papa from "papaparse";
import { safeRows } from "../lib/formula";
import { isBlank } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { evaluate, makeContext, usesDates, validateCondition, type Condition, type RowView } from "./conditions";
import type { Source } from "./duck";
import { writeNew } from "./exact";
import { normaliseKey } from "./match";
import { looksPersonal, PERSONAL, showValue } from "./profile";
import { outputDir } from "./output";
import { loadAny } from "./prepare";
import { columnIndex, requireColumn } from "./read";
import type { Rules } from "./types";

// Sample and trace. The audit follows a handful of real customers through
// every tool: 20 new and 10 won, end to end. This picks them repeatably and
// says, for each one, where it shows up, where it is missing, and what each
// tool holds for the fields you name.
//
// Repeatable: every eligible ID is ranked by the SHA-256 of "<seed>:<id>" and
// the lowest are taken. Same seed and files, same customers, whatever order
// the rows come in; a new seed, a fresh sample. No clock, no randomness.
//
// This is the one Sift tool that returns cell values, because a trace has to
// show what each tool holds. Only for the sampled customers, only the fields
// named, at most five values each, and never personal fields (email, phone,
// names, addresses) unless asked for in so many words. Read-only unless asked
// to write the trace as evidence.

export type SampleRequest = {
  /** Any text. Default "sift". Record it with the audit so the sample can be re-run. */
  seed?: string;
  /** "Today" for date conditions. Defaults to the rules file's as_of. */
  asOf?: string;
  /** Who to sample. A where condition uses left.<column> for the group's own file. */
  groups: Array<{ name: string; file?: string; source?: Source; key: string; where?: Condition; size: number }>;
  /** Where to follow each sampled customer, matched on the customer ID. */
  trace: Array<{ label: string; file?: string; source?: Source; key: string; fields?: string[] }>;
  /** Applied to every ID before comparing. Default trim. */
  normaliseKeys?: Array<"trim" | "lowercase">;
  /** Allow fields that hold personal data, such as email or names. Default false. */
  allowPersonalFields?: boolean;
  /** Write the trace as a CSV next to the first group's file, as audit evidence. */
  write?: boolean;
  /** Folder for that CSV. Default: SIFT_OUTPUT_DIR, else next to the first group's file. */
  outputDir?: string;
};

export type TraceHit = {
  found: boolean;
  /** Rows for this customer in that file. */
  rows: number;
  /** Per field: distinct non-blank values, in file order, at most five. */
  values: Record<string, string[]>;
};

export type SampleResult = {
  seed: string;
  asOf: string | null;
  groups: Array<{ name: string; eligible: number; sampled: number; ids: string[] }>;
  /** Customers picked for more than one group. */
  inMoreThanOneGroup: string[];
  /** Per group, per traced file: how many sampled customers were found and missing. */
  summary: Record<string, Record<string, { found: number; missing: number }>>;
  records: Array<{
    group: string;
    id: string;
    traces: Record<string, TraceHit>;
    /** Labels of the files this customer is not in: a possible drop at a handover. */
    missingFrom: string[];
    /** label.field where the customer was found but the field was blank. */
    blankFields: string[];
  }>;
  warnings: string[];
  samplePath: string | null;
  filesWritten: string[];
};

const MAX_SAMPLE = 100;
const MAX_VALUES = 5;

const rank = (seed: string, key: string) => createHash("sha256").update(`${seed}:${key}`, "utf8").digest("hex");

/** A group's condition may only look at its own file. */
function onlyLeft(c: Condition, path: string): void {
  if ("all" in c) return c.all.forEach((x, i) => onlyLeft(x, `${path}.all[${i}]`));
  if ("any" in c) return c.any.forEach((x, i) => onlyLeft(x, `${path}.any[${i}]`));
  if ("not" in c) return onlyLeft(c.not, `${path}.not`);
  if ("matched" in c) throw new Error(`${path}: a group's where has no other file to match, so it can't use matched.`);
  const fields = "days_between" in c ? c.days_between : [c.field];
  for (const f of fields) {
    if (typeof f === "string" && !f.startsWith("left.")) {
      throw new Error(`${path}: a group's where can only use its own file, written as left.<column>, got ${f}.`);
    }
  }
}

export async function sampleAndTrace(request: SampleRequest, rules: Rules = {}): Promise<SampleResult> {
  const seed = request.seed ?? "sift";
  const steps = request.normaliseKeys ?? ["trim"];
  const asOf = request.asOf ?? rules.as_of ?? null;
  if (asOf !== null && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error(`asOf must be an ISO date like 2026-11-01, got ${asOf}.`);
  if (!Array.isArray(request.groups) || request.groups.length === 0) throw new Error("groups must list at least one group to sample.");
  if (!Array.isArray(request.trace) || request.trace.length === 0) throw new Error("trace must list at least one file to follow the sample through.");

  // Check the ask before reading anything.
  const names = new Set<string>();
  let total = 0;
  request.groups.forEach((g, i) => {
    if (typeof g.name !== "string" || g.name.trim() === "") throw new Error(`groups[${i}] needs a name, such as new or won.`);
    if (names.has(g.name)) throw new Error(`groups[${i}]: the name ${g.name} is used twice.`);
    names.add(g.name);
    if (!Number.isInteger(g.size) || g.size < 1) throw new Error(`groups[${i}].size must be a whole number of customers, 1 or more.`);
    total += g.size;
    if (g.where !== undefined) {
      onlyLeft(g.where, `groups[${i}].where`);
      if (asOf === null && usesDates(g.where)) {
        throw new Error(`groups[${i}].where uses a date, so it needs asOf or as_of in the rules file. Sift never uses the clock.`);
      }
    }
  });
  if (total > MAX_SAMPLE) throw new Error(`A sample is at most ${MAX_SAMPLE} customers in all, so it stays small enough to read. This asked for ${total}.`);
  const labels = new Set<string>();
  const personal: string[] = [];
  request.trace.forEach((t, i) => {
    if (typeof t.label !== "string" || t.label.trim() === "") throw new Error(`trace[${i}] needs a label, such as CRM or comms.`);
    if (labels.has(t.label)) throw new Error(`trace[${i}]: the label ${t.label} is used twice.`);
    labels.add(t.label);
    for (const f of t.fields ?? []) if (PERSONAL.test(f)) personal.push(`${t.label}.${f}`);
  });
  // The group keys come back as the sampled IDs, so a personal key would send
  // emails or phone numbers through the model.
  request.groups.forEach((g) => { if (typeof g.key === "string" && PERSONAL.test(g.key)) personal.push(`${g.name} key ${g.key}`); });
  if (personal.length > 0 && !request.allowPersonalFields) {
    throw new Error(
      `${personal.join(", ")} look like personal data. A trace sends its values through the model, so Sift leaves them out. ` +
      "Trace by ID and dates instead, or pass allowPersonalFields: true if the person has agreed.",
    );
  }

  // Read each file once, however often it is named.
  const cache = new Map<string, Promise<{ ds: Dataset; label: string }>>();
  const load = (x: { file?: string; source?: Source }) => {
    const k = JSON.stringify(x.file ?? x.source);
    if (!cache.has(k)) cache.set(k, loadAny(x));
    return cache.get(k)!;
  };

  const ctx = makeContext(asOf ?? undefined);
  const groups: SampleResult["groups"] = [];
  for (const [i, g] of request.groups.entries()) {
    const { ds } = await load(g);
    const keyCol = requireColumn(ds, g.key, `groups[${i}] (${g.name})`);
    if (g.where !== undefined) validateCondition(g.where, (side, col) => side === "left" && columnIndex(ds, col) !== -1, `groups[${i}].where`);
    const eligible = new Set<string>();
    for (const row of ds.rows) {
      const raw = row[keyCol] ?? "";
      if (isBlank(raw)) continue;
      const k = normaliseKey(raw, steps);
      if (eligible.has(k)) continue;
      if (g.where !== undefined) {
        const view: RowView = {
          self: "left",
          matched: true,
          get: (side, col) => (side === "left" ? [row[columnIndex(ds, col)] ?? ""] : null),
        };
        if (!evaluate(g.where, view, ctx)) continue;
      }
      eligible.add(k);
    }
    const ids = [...eligible]
      .map((k) => ({ k, r: rank(seed, k) }))
      .sort((a, b) => (a.r < b.r ? -1 : a.r > b.r ? 1 : a.k < b.k ? -1 : 1))
      .slice(0, g.size)
      .map((x) => x.k);
    if (!request.allowPersonalFields && looksPersonal(ids)) {
      throw new Error(`The ${g.name} key ${g.key} holds values that look like emails or phone numbers, and the sampled IDs would send them through the model. Sample by a record ID instead, or pass allowPersonalFields: true if the person has agreed.`);
    }
    groups.push({ name: g.name, eligible: eligible.size, sampled: ids.length, ids });
  }

  // Index every traced file by ID.
  const traces = await Promise.all(request.trace.map(async (t, i) => {
    const { ds } = await load(t);
    const keyCol = requireColumn(ds, t.key, `trace[${i}] (${t.label})`);
    const fieldCols = (t.fields ?? []).map((f) => ({ f, c: requireColumn(ds, f, `trace[${i}] (${t.label})`) }));
    const byKey = new Map<string, number[]>();
    ds.rows.forEach((row, n) => {
      const raw = row[keyCol] ?? "";
      if (isBlank(raw)) return;
      const k = normaliseKey(raw, steps);
      const hit = byKey.get(k);
      if (hit) hit.push(n);
      else byKey.set(k, [n]);
    });
    return { label: t.label, ds, fieldCols, byKey };
  }));

  const records: SampleResult["records"] = [];
  const summary: SampleResult["summary"] = {};
  for (const g of groups) {
    summary[g.name] = Object.fromEntries(traces.map((t) => [t.label, { found: 0, missing: 0 }]));
    for (const id of g.ids) {
      const rec: SampleResult["records"][number] = { group: g.name, id, traces: {}, missingFrom: [], blankFields: [] };
      for (const t of traces) {
        const rows = t.byKey.get(id) ?? [];
        const values: Record<string, string[]> = {};
        for (const { f, c } of t.fieldCols) {
          const seen: string[] = [];
          for (const n of rows) {
            const v = t.ds.rows[n][c] ?? "";
            const shown = showValue(v);
            if (!isBlank(v) && !seen.includes(shown)) seen.push(shown);
            if (seen.length === MAX_VALUES) break;
          }
          values[f] = seen;
          if (rows.length > 0 && seen.length === 0) rec.blankFields.push(`${t.label}.${f}`);
        }
        rec.traces[t.label] = { found: rows.length > 0, rows: rows.length, values };
        if (rows.length > 0) summary[g.name][t.label].found++;
        else {
          summary[g.name][t.label].missing++;
          rec.missingFrom.push(t.label);
        }
      }
      records.push(rec);
    }
  }

  const counts = new Map<string, number>();
  for (const g of groups) for (const id of g.ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  const inMoreThanOneGroup = [...counts].filter(([, n]) => n > 1).map(([id]) => id);

  const warnings: string[] = [];
  for (const g of groups) {
    const asked = request.groups.find((x) => x.name === g.name)!.size;
    if (g.sampled < asked) warnings.push(`${g.name}: only ${g.eligible} customer(s) are eligible, so all were taken, not ${asked}.`);
  }
  if (personal.length > 0) warnings.push(`This trace includes personal fields (${personal.join(", ")}). Their values passed through the model.`);
  for (const [field, n] of ctx.badDates) warnings.push(`${field}: ${n} value(s) were not readable dates and counted as not meeting the condition.`);

  const result: SampleResult = {
    seed, asOf, groups, inMoreThanOneGroup, summary, records, warnings, samplePath: null, filesWritten: [],
  };

  if (request.write) {
    const first = request.groups[0];
    if (!first.file) throw new Error("Writing the trace needs the first group to come from a file, so it has somewhere to go.");
    const data: string[][] = [];
    for (const rec of records) {
      for (const t of traces) {
        const hit = rec.traces[t.label];
        const base = [rec.group, rec.id, t.label, hit.found ? "yes" : "no", String(hit.rows)];
        if (t.fieldCols.length === 0) data.push([...base, "", ""]);
        for (const { f } of t.fieldCols) data.push([...base, f, hit.values[f].join("; ")]);
      }
    }
    const text = Papa.unparse({ fields: ["group", "id", "source", "found", "rows", "field", "values"], data: safeRows(data) }, { newline: "\n" }) + "\n";
    const tag = createHash("sha256").update(JSON.stringify({ seed, asOf, groups, trace: request.trace.map((t) => [t.label, t.key, t.fields]) })).digest("hex").slice(0, 8);
    const path = join(outputDir(first.file, request.outputDir), `${basename(first.file, extname(first.file))}.sift-sample-${tag}.csv`);
    writeNew(path, text, [first.file]);
    result.samplePath = path;
    result.filesWritten = [path];
  }
  return result;
}
