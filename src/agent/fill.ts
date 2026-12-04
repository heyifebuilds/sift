import { FORMULA_FLAG, makesFormula } from "../lib/formula";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { isBlank } from "../lib/normalize";
import { encodeCell } from "./csvspans";
import {
  applyPlanned, changesDigest, guardrailMessage, loadCsvExact as load, pct, sha256,
  flaggedOut, type ApplyOptions, type ApplyResult, type DryRunOptions, type FlaggedOut, type Loaded, type PlannedChange, type PlannedFlag,
} from "./fix";
import { readCsvFile, requireColumn } from "./read";
import type { Rules } from "./types";

// Fix mode: fill a blank ID by matching another field to a file that has the
// ID. It only ever fills blanks. A match that points to two IDs, or to an ID
// another record already has, is flagged, not filled: those are decisions.

export type FillRules = {
  path: string;
  sha: string;
  /** The column to fill, in the file being fixed. */
  field: string;
  /** The column to match on, in the file being fixed. */
  match_on: string;
  source: { file: string; match_on: string; value: string };
  normalise: Array<"trim" | "lowercase">;
};

export function loadFillRules(path: string): FillRules {
  const abs = resolve(path);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    throw new Error(`Could not read the fill rules file at ${abs}.`);
  }
  let d: Record<string, any>;
  try {
    d = JSON.parse(text);
  } catch {
    throw new Error(`The fill rules file at ${abs} is not valid JSON.`);
  }
  for (const f of ["field", "match_on"]) {
    if (typeof d[f] !== "string" || d[f].trim() === "") throw new Error(`${f} is required in the fill rules.`);
  }
  const s = d.source ?? {};
  for (const f of ["file", "match_on", "value"]) {
    if (typeof s[f] !== "string" || s[f].trim() === "") throw new Error(`source.${f} is required in the fill rules.`);
  }
  if (d.field === d.match_on) throw new Error("The field to fill can't be the field it matches on.");
  const normalise = d.normalise ?? [];
  if (!Array.isArray(normalise) || normalise.some((n: unknown) => n !== "trim" && n !== "lowercase")) {
    throw new Error('normalise must be a list of "trim" and "lowercase", or left out for an exact match.');
  }
  return {
    path: abs,
    sha: sha256(text),
    field: d.field,
    match_on: d.match_on,
    source: { file: isAbsolute(s.file) ? s.file : resolve(dirname(abs), s.file), match_on: s.match_on, value: s.value },
    normalise,
  };
}

type FillPlan = {
  column: string;
  col: number;
  rows: number;
  changes: PlannedChange[];
  flags: PlannedFlag[];
  alreadyFilled: number;
  flagReasons: Record<string, number>;
  share: number;
  limit: number | null;
};

function planFill(file: Loaded, fr: FillRules, rules: Rules): FillPlan {
  const ds = file.ds;
  const col = requireColumn(ds, fr.field, "The file");
  const matchCol = requireColumn(ds, fr.match_on, "The file");
  const source = readCsvFile(fr.source.file);
  const sMatch = requireColumn(source, fr.source.match_on, "The source file");
  const sValue = requireColumn(source, fr.source.value, "The source file");
  if (file.spans.length < ds.rows.length + 1) {
    throw new Error("Sift could not line the file's cells up with its rows (is it comma-separated?). Nothing was changed.");
  }
  const norm = (v: string) => fr.normalise.reduce((x, step) => (step === "trim" ? x.trim() : x.toLowerCase()), v);

  // Every distinct ID each match value points to.
  const ids = new Map<string, Set<string>>();
  for (const r of source.rows) {
    const m = r[sMatch] ?? "";
    const v = (r[sValue] ?? "").trim();
    if (isBlank(m) || v === "") continue;
    const k = norm(m);
    const set = ids.get(k);
    if (set) set.add(v);
    else ids.set(k, new Set([v]));
  }
  const existing = new Set(ds.rows.map((r) => (r[col] ?? "").trim()).filter((v) => v !== ""));
  const idCol = rules.row_id_field ? ds.columns.findIndex((c) => c.toLowerCase() === rules.row_id_field!.toLowerCase()) : -1;

  const changes: PlannedChange[] = [];
  const flags: PlannedFlag[] = [];
  let alreadyFilled = 0;
  ds.rows.forEach((r, i) => {
    const value = r[col] ?? "";
    if (!isBlank(value)) {
      alreadyFilled++;
      return;
    }
    const recordId = idCol === -1 ? null : r[idCol] ?? null;
    const flag = (reason: string) => flags.push({ row: i + 1, recordId, reason });
    const m = r[matchCol] ?? "";
    if (isBlank(m)) return flag("nothing to match on");
    const found = ids.get(norm(m));
    if (!found) return flag("no match in the source file");
    if (found.size > 1) return flag("matches more than one ID");
    const id = [...found][0];
    if (existing.has(id)) return flag("that ID is already on another record");
    if (makesFormula(value, id)) return flag(FORMULA_FLAG);
    const span = file.spans[i + 1]?.[col];
    if (!span || span.value !== value) {
      throw new Error(`Row ${i + 1}: Sift could not locate the ${fr.field} cell safely. Nothing was changed.`);
    }
    changes.push({
      row: i + 1, recordId,
      oldValue: value, newValue: id,
      oldRaw: file.body.slice(span.start, span.end), newRaw: encodeCell(id),
      start: span.start, end: span.end,
    });
  });
  const flagReasons: Record<string, number> = {};
  for (const f of flags) flagReasons[f.reason] = (flagReasons[f.reason] ?? 0) + 1;
  const rows = ds.rows.length;
  return {
    column: fr.field, col, rows, changes, flags, alreadyFilled,
    flagReasons: Object.fromEntries(Object.entries(flagReasons).sort(([a], [b]) => a.localeCompare(b))),
    share: rows === 0 ? 0 : changes.length / rows,
    limit: rules.guardrails?.stop_if_share_of_rows_changed_over ?? null,
  };
}

const fillDryRunId = (file: Loaded, fr: FillRules, changes: Array<{ start: number; end: number; newRaw: string }>, limit: number | null) =>
  `dry_${sha256(`dry-run\nfill_id\n${file.sha}\n${fr.sha}\n${changesDigest(changes)}\nlimit=${limit}`).slice(0, 16)}`;

export type FillDryRunResult = {
  status: "dry_run";
  dryRunId: string;
  file: string;
  fix: "fill_id";
  column: string;
  fillRules: string;
  rowsIn: number;
  wouldFill: number;
  alreadyFilled: number;
  flagged: number;
  shareChanged: number;
  shareChangedPct: string;
  guardrail: { limit: number | null; wouldStop: boolean; message: string | null };
  flagReasons: Record<string, number>;
} & FlaggedOut;

export function dryRunFill(path: string, fillRulesPath: string, rules: Rules = {}, options: DryRunOptions = {}): FillDryRunResult {
  const file = load(path);
  const fr = loadFillRules(fillRulesPath);
  const p = planFill(file, fr, rules);
  const wouldStop = p.limit !== null && p.share > p.limit;
  const dryRunId = fillDryRunId(file, fr, p.changes, p.limit);
  return {
    status: "dry_run",
    dryRunId,
    file: file.path,
    fix: "fill_id",
    column: p.column,
    fillRules: fr.path,
    rowsIn: p.rows,
    wouldFill: p.changes.length,
    alreadyFilled: p.alreadyFilled,
    flagged: p.flags.length,
    shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share),
    guardrail: { limit: p.limit, wouldStop, message: wouldStop ? guardrailMessage(p.share, p.limit!) : null },
    flagReasons: p.flagReasons,
    ...flaggedOut(file.path, "fill_id", dryRunId, p.flags, options),
  };
}

/** Apply fill_id: the shared apply step, allowed to fill blank cells only. */
export function applyFill(path: string, fillRulesPath: string, rules: Rules = {}, options: ApplyOptions = {}): ApplyResult {
  const file = load(path);
  const fr = loadFillRules(fillRulesPath);
  const p = planFill(file, fr, rules);
  return applyPlanned(file, {
    fix: "fill_id",
    column: p.column,
    standardForm: `fill from ${fr.source.file} by ${fr.match_on}`,
    col: p.col,
    rows: p.rows,
    changes: p.changes,
    flags: p.flags,
    share: p.share,
    limit: p.limit,
    dryRunId: fillDryRunId(file, fr, p.changes, p.limit),
    receiptId: `rcpt_${sha256(`receipt\nfill_id\n${file.sha}\n${fr.sha}`).slice(0, 16)}`,
    fillBlanksOnly: true,
    fillRules: { path: fr.path, sha256: fr.sha },
  }, rules, options);
}
