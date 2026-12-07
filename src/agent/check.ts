import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { usesDates, validateSingleCondition, type Condition } from "./conditions";
import { countDataset, countTable, type CountRequest, type CountResult } from "./count";
import type { Source } from "./duck";
import { pickEngine, toSource, type Engine, type EngineChoice } from "./engine";
import { profileTable } from "./profile";
import { readTable } from "./read";
import { validateRowRules } from "./rules";
import type { ProfileResult, Rules } from "./types";

// A check that can fail. The rules file sets limits, each the largest share of
// rows allowed: duplicates, blank key fields, values off the allowed list,
// values not in standard form, and rows breaking the team's own row rules.
// Sift counts, compares, and says pass or fail.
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
  /** duplicates, missing.<field>, invalid.<field>, not_standard.<column> or rule.<name>. */
  name: string;
  /** For a row rule, its note from the rules file. */
  note?: string;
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
  /** Things the person should know about how a row rule read the data:
   * dates or numbers Sift could not read, values that only match once case
   * or spaces are ignored. Each starts with rule.<name>. */
  warnings: string[];
  /** What changed since the last run of the same source in the history file. */
  sincePrevious: null | {
    at: string;
    /** The source the earlier run was for. Not this one when this file is a
     * copy a Sift fix wrote: then it is the file the fix started from. */
    source: string;
    changes: Array<{ name: string; before: number; after: number }>;
  };
  /** Why there is nothing to compare with, when a history file was given. */
  historyNote?: string;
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

type RuleCount = { name: string; count: number; note?: string; warnings: string[] };

/** Count the rows that break each row rule, with the same counting code as
 * sift_count, so a rule gives the same number on every engine. */
async function countRowRules(req: CheckRequest, rules: Rules, engine: Engine, columns: string[]): Promise<RuleCount[]> {
  const list = rules.row_rules ?? [];
  if (list.length === 0) return [];
  const has = new Set(columns);
  list.forEach((r, i) => validateSingleCondition(r.must, (c) => has.has(c), `row_rules[${i}] (${r.name}).must`));
  const dated = list.find((r) => usesDates(r.must));
  if (dated && !rules.as_of) {
    throw new Error(`Row rule "${dated.name}" tests dates, so the rules file needs as_of ("today" for date checks, e.g. 2026-11-01). Sift never uses the clock, so checks stay repeatable.`);
  }
  // Only the rule's own count: no duplicates, blanks or allowed lists here.
  const ask = (must: Condition): CountRequest => ({ where: { not: must }, missing: [], invalid: [], duplicates: { fields: [] } });
  // A blank never meets a test, so it breaks a rule unless the rule allows it
  // (as "renewal date only for won deals" does). The rule has already decided
  // blanks, so the count's note about blank dates would only be noise here.
  // Unreadable dates and numbers, and near matches, are kept: those are data
  // problems the person should see.
  const keep = (w: string) => !/: \d+ value\(s\) are blank\. A blank date never passes/.test(w);
  const out: RuleCount[] = [];
  if (engine === "duckdb") {
    const d = await import("./duck");
    const src = toSource(req);
    for (const r of list) {
      const c = await d.duckCount(src, rules, ask(r.must));
      out.push({ name: r.name, count: c.where!.count, note: r.note, warnings: c.where!.warnings.filter(keep) });
    }
  } else {
    const ds = await readTable(req.file!);
    for (const r of list) {
      const c = countDataset(ds, req.file!, rules, ask(r.must));
      out.push({ name: r.name, count: c.where!.count, note: r.note, warnings: c.where!.warnings.filter(keep) });
    }
  }
  return out;
}

export async function checkSource(req: CheckRequest, rules: Rules = {}): Promise<CheckResult> {
  validateRowRules(rules);
  const limits = rules.limits ?? {};
  const rowRules = rules.row_rules ?? [];
  if (Object.keys(limits).length === 0 && rowRules.length === 0) {
    throw new Error("The rules file has no limits and no row rules, so there is nothing to pass or fail. Add a limits section, e.g. {\"duplicates\": 0.01, \"missing\": {\"email\": 0.02}}, or row_rules.");
  }
  if ((req.file === undefined) === (req.source === undefined)) throw new Error("A check needs a file or a source, one of the two.");
  const engine = pickEngine(req.engine, [req]);
  const { p, c, label } = await measure(req, rules, engine, Object.keys(limits.missing ?? {}));
  const rows = p.rows;

  const ruleCounts = await countRowRules(req, rules, engine, p.columnNames);

  const results: LimitResult[] = [];
  const add = (name: string, count: number, max: number, note?: string) => {
    const share = rows === 0 ? 0 : count / rows;
    // Four decimals, half up, in whole numbers so floating point never tips a half.
    const rounded = rows === 0 ? 0 : Math.floor((2 * count * 10000 + rows) / (2 * rows)) / 10000;
    results.push({ name, count, share: rounded, sharePct: pct(share), max, maxPct: pct(max), pass: share <= max, ...(note ? { note } : {}) });
  };
  if (limits.duplicates !== undefined) {
    if (!c.duplicates) throw new Error("limits.duplicates needs rules.duplicates.match_on, the fields that make two rows duplicates.");
    add("duplicates", (c.duplicates.normalised ?? c.duplicates.exact).duplicateRows, limits.duplicates);
  }
  for (const [field, max] of Object.entries(limits.missing ?? {})) add(`missing.${field}`, c.missing[field], max);
  for (const [field, max] of Object.entries(limits.invalid ?? {})) {
    const inv = c.invalid[field];
    if (!inv) throw new Error(`limits.invalid.${field}: Sift only knows an allowed list for stage or status (allowed_stages in the rules file).`);
    add(`invalid.${field}`, inv.invalid, max);
  }
  for (const [column, max] of Object.entries(limits.not_standard ?? {})) {
    const f = p.formats[column];
    if (!f) throw new Error(`limits.not_standard.${column}: the rules file has no format for ${column}, or the file has no such column.`);
    add(`not_standard.${column}`, f.notStandard, max);
  }
  // A rule with no limit allows no breaks at all: "must" means must.
  for (const r of ruleCounts) add(`rule.${r.name}`, r.count, limits.row_rules?.[r.name] ?? 0, r.note);
  const warnings = ruleCounts.flatMap((r) => r.warnings.map((w) => `rule.${r.name}: ${w}`));

  const failed = results.filter((r) => !r.pass).map((r) => r.name);
  const status = failed.length === 0 ? "pass" : "fail";

  let sincePrevious: CheckResult["sincePrevious"] = null;
  let historyWritten: string | null = null;
  let historyNote: string | undefined;
  if (req.history) {
    const path = resolve(req.history);
    if (req.file && resolve(req.file) === path) throw new Error("The history file cannot be the file being checked.");
    if (req.history.split(/[\\/]/).includes("..")) throw new Error("The history path can't use .. to climb out of a folder. Give the file's full path. Nothing was written.");
    // Append only to a file Sift wrote: every line must be one of its own.
    if (existsSync(path)) {
      const own = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "").every((l) => {
        try { const h = JSON.parse(l); return typeof h?.at === "string" && typeof h?.counts === "object" && h.counts !== null; } catch { return false; }
      });
      if (!own) throw new Error(`${path} is not a Sift history file, so Sift won't add to it. Give a new path, or one an earlier check wrote. Nothing was written.`);
    }
    const counts: Record<string, number> = { rows, ...Object.fromEntries(results.map((r) => [r.name, r.count])) };
    if (existsSync(path)) {
      const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "");
      const runs = lines
        .map((l) => { try { return JSON.parse(l) as HistoryLine; } catch { return null; } })
        .filter((h): h is HistoryLine => h !== null);
      const lastFor = (src: string) => runs.filter((h) => sameSource(h.source, src)).pop();
      let previous = lastFor(label);
      // A fix always writes a new file, so the fixed copy has no runs of its
      // own. Follow its receipts back to the file the fix started from.
      if (!previous && req.file) {
        for (const src of fixedFrom(req.file)) {
          previous = lastFor(src);
          if (previous) break;
        }
      }
      if (previous) {
        const before = previous.counts;
        const names = [...new Set([...Object.keys(before), ...Object.keys(counts)])];
        sincePrevious = {
          at: previous.at,
          source: previous.source,
          changes: names
            .filter((n) => before[n] !== counts[n] && before[n] !== undefined && counts[n] !== undefined)
            .map((n) => ({ name: n, before: before[n], after: counts[n] })),
        };
        warnings.push(...bigMoves(sincePrevious.changes, previous.at));
      } else if (runs.length > 0) {
        historyNote = `No earlier run of ${label} in the history file, so there is nothing to compare with. The history compares runs of the same file, or a copy a Sift fix wrote with the file it started from.`;
      }
    } else {
      historyNote = "First run in this history file: these counts are the baseline the next run is compared with.";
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

  return { status, source: label, rows, engine, limits: results, failed, warnings, sincePrevious, ...(historyNote ? { historyNote } : {}), historyWritten, summary };
}

const sameSource = (a: string, b: string) => a === b || resolve(a) === resolve(b);

/** Sift can't know which version of a file is the right one to compare with.
 * A big swing is the sign the earlier run may have read a partial or wrong
 * version, so say so next to the change: rows moving by a fifth or more, or
 * any count halving or growing by half, by at least 10. A note, never a fail. */
export function bigMoves(changes: Array<{ name: string; before: number; after: number }>, at: string): string[] {
  const out: string[] = [];
  for (const c of changes) {
    const diff = Math.abs(c.after - c.before);
    const share = c.before === 0 ? Infinity : diff / c.before;
    const big = c.name === "rows" ? share >= 0.2 && diff >= 10 : share >= 0.5 && diff >= 10;
    if (!big) continue;
    const by = c.before === 0 ? "from none" : `${c.after > c.before ? "+" : "-"}${pct(share)}`;
    out.push(`history: ${c.name} went from ${c.before} to ${c.after} (${by}) since the run at ${at}. ` +
      "A move this big can be real, or the earlier run read a partial or wrong version of the file. If that run is not a version you trust, start a new history file from one you do.");
  }
  return out;
}

/** The files a fixed copy came from, nearest first: its receipt names the
 * input, and that input may itself be a fixed copy. Only a receipt that names
 * this very file as its output counts. At most 10 steps back. */
export function fixedFrom(file: string): string[] {
  const out: string[] = [];
  let current = resolve(file);
  for (let i = 0; i < 10; i++) {
    const m = current.match(/^(.*\.sift-[a-z_]+-[0-9a-f]{8})\.[^./\\]+$/);
    if (!m) break;
    const receiptPath = `${m[1]}.receipt.json`;
    if (!existsSync(receiptPath)) break;
    let input: string | undefined;
    try {
      const r = JSON.parse(readFileSync(receiptPath, "utf8"));
      if (r?.kind === "sift-fix-receipt" && typeof r.output?.path === "string" && resolve(r.output.path) === current) input = r.input?.path;
    } catch { /* not a receipt Sift can read: stop here */ }
    if (typeof input !== "string") break;
    current = resolve(input);
    out.push(current);
  }
  return out;
}
