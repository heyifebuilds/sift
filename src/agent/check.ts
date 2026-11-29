import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { countTable, type CountRequest, type CountResult } from "./count";
import type { Source } from "./duck";
import { pickEngine, toSource, type Engine, type EngineChoice } from "./engine";
import { profileTable } from "./profile";
import type { ProfileResult, Rules } from "./types";

// A check that can fail. The rules file sets limits, each the largest share of
// rows allowed: duplicates, blank key fields, values off the allowed list,
// values not in standard form. Sift counts, compares, and says pass or fail.
// The same check can run from an agent, from n8n or a scheduled job through
// the command line, or before every import.
//
// With a history file, each run is appended as one JSON line, and the result
// says what moved since the last run of the same source. That is how data
// quality is watched over time: the counts are deterministic, so a change in a
// count is a change in the data.

export type CheckRequest = {
  file?: string;
  source?: Source;
  engine?: EngineChoice;
  /** Path to a JSON Lines history file. Appended to, never rewritten. */
  history?: string;
};

export type LimitResult = {
  /** duplicates, missing.<field>, invalid.<field> or not_standard.<column>. */
  name: string;
  count: number;
  /** count / rows, four decimals. */
  share: number;
  sharePct: string;
  max: number;
  maxPct: string;
  pass: boolean;
};

export type CheckResult = {
  status: "pass" | "fail";
  source: string;
  rows: number;
  engine: Engine;
  limits: LimitResult[];
  failed: string[];
  /** What changed since the last run of the same source in the history file. */
  sincePrevious: null | { at: string; changes: Array<{ name: string; before: number; after: number }> };
  historyWritten: string | null;
  summary: string;
};

type HistoryLine = { at: string; source: string; rows: number; status: string; counts: Record<string, number> };

const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

async function measure(req: CheckRequest, rules: Rules, engine: Engine, extraMissing: string[]): Promise<{ p: ProfileResult; c: CountResult; label: string }> {
  const missing = [...new Set([...(rules.key_fields ?? []), ...extraMissing])];
  const request: CountRequest = { missing };
  if (engine === "duckdb") {
    const d = await import("./duck");
    const src = toSource(req);
    const [p, c] = [await d.duckProfile(src, rules), await d.duckCount(src, rules, request)];
    return { p, c, label: p.file };
  }
  const [p, c] = await Promise.all([profileTable(req.file!, rules), countTable(req.file!, rules, request)]);
  return { p, c, label: req.file! };
}

export async function checkSource(req: CheckRequest, rules: Rules = {}): Promise<CheckResult> {
  const limits = rules.limits;
  if (!limits || Object.keys(limits).length === 0) {
    throw new Error("The rules file has no limits, so there is nothing to pass or fail. Add a limits section, e.g. {\"duplicates\": 0.01, \"missing\": {\"email\": 0.02}}.");
  }
  if ((req.file === undefined) === (req.source === undefined)) throw new Error("A check needs a file or a source, one of the two.");
  const engine = pickEngine(req.engine, [req]);
  const { p, c, label } = await measure(req, rules, engine, Object.keys(limits.missing ?? {}));
  const rows = p.rows;

  const results: LimitResult[] = [];
  const add = (name: string, count: number, max: number) => {
    const share = rows === 0 ? 0 : count / rows;
    // Four decimals, half up, in whole numbers so floating point never tips a half.
    const rounded = rows === 0 ? 0 : Math.floor((2 * count * 10000 + rows) / (2 * rows)) / 10000;
    results.push({ name, count, share: rounded, sharePct: pct(share), max, maxPct: pct(max), pass: share <= max });
  };
  if (limits.duplicates !== undefined) {
    if (!c.duplicates) throw new Error("limits.duplicates needs rules.duplicates.match_on, the fields that make two rows duplicates.");
    add("duplicates", (c.duplicates.normalised ?? c.duplicates.exact).duplicateRows, limits.duplicates);
  }
  for (const [field, max] of Object.entries(limits.missing ?? {})) add(`missing.${field}`, c.missing[field], max);
  for (const [field, max] of Object.entries(limits.invalid ?? {})) {
    const inv = c.invalid[field];
    if (!inv) throw new Error(`limits.invalid.${field}: Sift only knows an allowed list for stage (allowed_stages in the rules file).`);
    add(`invalid.${field}`, inv.invalid, max);
  }
  for (const [column, max] of Object.entries(limits.not_standard ?? {})) {
    const f = p.formats[column];
    if (!f) throw new Error(`limits.not_standard.${column}: the rules file has no format for ${column}, or the file has no such column.`);
    add(`not_standard.${column}`, f.notStandard, max);
  }

  const failed = results.filter((r) => !r.pass).map((r) => r.name);
  const status = failed.length === 0 ? "pass" : "fail";

  let sincePrevious: CheckResult["sincePrevious"] = null;
  let historyWritten: string | null = null;
  if (req.history) {
    const path = resolve(req.history);
    if (req.file && resolve(req.file) === path) throw new Error("The history file cannot be the file being checked.");
    const counts: Record<string, number> = { rows, ...Object.fromEntries(results.map((r) => [r.name, r.count])) };
    if (existsSync(path)) {
      const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "");
      const previous = lines
        .map((l) => { try { return JSON.parse(l) as HistoryLine; } catch { return null; } })
        .filter((h): h is HistoryLine => h !== null && h.source === label)
        .pop();
      if (previous) {
        const names = [...new Set([...Object.keys(previous.counts), ...Object.keys(counts)])];
        sincePrevious = {
          at: previous.at,
          changes: names
            .filter((n) => previous.counts[n] !== counts[n] && previous.counts[n] !== undefined && counts[n] !== undefined)
            .map((n) => ({ name: n, before: previous.counts[n], after: counts[n] })),
        };
      }
    }
    // The clock is used only to date the history line. Counts never depend on it.
    const line: HistoryLine = { at: new Date().toISOString(), source: label, rows, status, counts };
    appendFileSync(path, JSON.stringify(line) + "\n");
    historyWritten = path;
  }

  const broken = results.filter((r) => !r.pass).map((r) => `${r.name} ${r.sharePct} (max ${r.maxPct})`);
  const summary = status === "pass"
    ? `Pass: all ${results.length} limits met on ${rows} rows.`
    : `Fail: ${failed.length} of ${results.length} limits broken on ${rows} rows: ${broken.join(", ")}.`;

  return { status, source: label, rows, engine, limits: results, failed, sincePrevious, historyWritten, summary };
}
