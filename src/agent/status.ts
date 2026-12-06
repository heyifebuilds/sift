import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { isBlank } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { evaluate, makeContext, validateCondition, type Condition, type RowView, type Side } from "./conditions";
import { encodeCell } from "./csvspans";
import {
  applyPlanned, guardrailMessage, loadCsvExact as load, pct, sha256,
  flaggedOut, type ApplyOptions, type ApplyResult, type DryRunOptions, type FlaggedOut, type Loaded, type PlannedChange, type PlannedFlag,
} from "./fix";
import { columnIndex, readCsvFile, requireColumn } from "./read";
import type { Rules } from "./types";

// Fix mode: set each record's status from a status rules file the client
// agreed. Rules are tried in order and the first that fits wins. A record with
// no key, no source record, or no rule that fits is flagged and left as it is:
// Sift never guesses a status.

export type StatusRule = { status: string; where: Condition };

export type StatusRules = {
  path: string;
  /** Hash of the rules file, so a dry run and an apply can't use different rules. */
  sha: string;
  as_of: string;
  /** The column to set, in the file being fixed. */
  field: string;
  /** The join column in the file being fixed. */
  key: string;
  source: { file: string; key: string };
  statuses: StatusRule[];
};

export function loadStatusRules(path: string): StatusRules {
  const abs = resolve(path);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    throw new Error(`Could not read the status rules file at ${abs}.`);
  }
  let d: Record<string, any>;
  try {
    d = JSON.parse(text);
  } catch {
    throw new Error(`The status rules file at ${abs} is not valid JSON.`);
  }
  if (typeof d.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.as_of)) {
    throw new Error("as_of is required in the status rules, as an ISO date like 2026-11-01. Sift never uses the clock.");
  }
  for (const f of ["field", "key"]) {
    if (typeof d[f] !== "string" || d[f].trim() === "") throw new Error(`${f} is required in the status rules.`);
  }
  if (typeof d.source?.file !== "string" || typeof d.source?.key !== "string") {
    throw new Error("source is required in the status rules, with file and key.");
  }
  if (!Array.isArray(d.statuses) || d.statuses.length === 0) {
    throw new Error("statuses must list at least one rule, like { \"status\": \"Cancelled\", \"where\": { ... } }.");
  }
  d.statuses.forEach((s: any, i: number) => {
    if (typeof s?.status !== "string" || s.status.trim() === "") throw new Error(`statuses[${i}].status must be a name.`);
    if (s.where === undefined) throw new Error(`statuses[${i}].where is required.`);
  });
  const here = dirname(abs);
  return {
    path: abs,
    sha: sha256(text),
    as_of: d.as_of,
    field: d.field,
    key: d.key,
    source: { file: isAbsolute(d.source.file) ? d.source.file : resolve(here, d.source.file), key: d.source.key },
    statuses: d.statuses,
  };
}

export type StatusPlan = {
  column: string;
  col: number;
  rows: number;
  changes: PlannedChange[];
  flags: PlannedFlag[];
  unchanged: number;
  statuses: Record<string, number>;
  moves: StatusMove[];
  moveKinds: Record<MoveKind, number>;
  flagReasons: Record<string, number>;
  share: number;
  limit: number | null;
  warnings: string[];
};

/**
 * What a change of status means. A move goes from one real stage to another
 * ("Paying to Cancelled"). cleared_invalid replaces a value that isn't a stage at
 * all ("TBC to Trial"), and filled_blank fills an empty one. The real stages are
 * the rules file's allowed_stages, else the statuses the status rules name.
 */
export type MoveKind = "move" | "cleared_invalid" | "filled_blank";
export type StatusMove = { from: string; to: string; rows: number; kind: MoveKind };

export function planStatus(file: Loaded, sr: StatusRules, rules: Rules): StatusPlan {
  const handsOff = (rules.hands_off ?? []).map((f) => f.toLowerCase());
  if (handsOff.includes(sr.field.toLowerCase())) {
    throw new Error(`The rules file lists ${sr.field} as hands-off, so Sift will not set it.`);
  }
  const allowed = rules.allowed_stages;
  if (allowed) {
    for (const s of sr.statuses) {
      if (!allowed.includes(s.status)) {
        throw new Error(`The status ${s.status} isn't one of the allowed stages in the rules file (${allowed.join(", ")}).`);
      }
    }
  }
  const ds = file.ds;
  const col = requireColumn(ds, sr.field, "The file");
  const keyCol = requireColumn(ds, sr.key, "The file");
  const source: Dataset = readCsvFile(sr.source.file);
  const srcKey = requireColumn(source, sr.source.key, "The source file");
  const sides: Record<Side, Dataset> = { left: ds, right: source };
  sr.statuses.forEach((s, i) =>
    validateCondition(s.where, (side, c) => columnIndex(sides[side], c) !== -1, `statuses[${i}].where`));
  if (file.spans.length < ds.rows.length + 1) {
    throw new Error("Sift could not line the file's cells up with its rows (is it comma-separated?). Nothing was changed.");
  }

  const byKey = new Map<string, number[]>();
  source.rows.forEach((r, i) => {
    const k = r[srcKey] ?? "";
    if (isBlank(k)) return;
    const list = byKey.get(k);
    if (list) list.push(i);
    else byKey.set(k, [i]);
  });

  const idCol = rules.row_id_field ? columnIndex(ds, rules.row_id_field) : -1;
  // Unreadable dates, counted once per row and field however many rules look.
  const badDates = new Map<string, number>();
  const changes: PlannedChange[] = [];
  const flags: PlannedFlag[] = [];
  const statuses: Record<string, number> = {};
  const moves = new Map<string, StatusMove>();
  const stages = new Set(rules.allowed_stages ?? sr.statuses.map((s) => s.status));
  const moveKinds: Record<MoveKind, number> = { move: 0, cleared_invalid: 0, filled_blank: 0 };
  let unchanged = 0;

  ds.rows.forEach((r, i) => {
    const recordId = idCol === -1 ? null : r[idCol] ?? null;
    const flag = (reason: string) => flags.push({ row: i + 1, recordId, reason });
    const k = r[keyCol] ?? "";
    if (isBlank(k)) return flag("no customer ID");
    const partners = byKey.get(k);
    if (!partners) return flag("no record in the source file");
    const view: RowView = {
      self: "left",
      matched: true,
      get(side, column) {
        if (side === "left") return [r[columnIndex(ds, column)] ?? ""];
        const c = columnIndex(source, column);
        return partners.map((p) => source.rows[p][c] ?? "");
      },
    };
    const ctx = makeContext(sr.as_of);
    const hit = sr.statuses.find((s) => evaluate(s.where, view, ctx));
    for (const field of ctx.badDates.keys()) badDates.set(field, (badDates.get(field) ?? 0) + 1);
    if (!hit) return flag("no rule fits");
    statuses[hit.status] = (statuses[hit.status] ?? 0) + 1;
    const value = r[col] ?? "";
    if (value === hit.status) {
      unchanged++;
      return;
    }
    const span = file.spans[i + 1]?.[col];
    if (!span || span.value !== value) {
      throw new Error(`Row ${i + 1}: Sift could not locate the ${sr.field} cell safely. Nothing was changed.`);
    }
    changes.push({
      row: i + 1, recordId,
      oldValue: value, newValue: hit.status,
      oldRaw: file.body.slice(span.start, span.end), newRaw: encodeCell(hit.status),
      start: span.start, end: span.end,
    });
    const blank = value === "";
    const from = blank ? "(blank)" : value;
    const kind: MoveKind = blank ? "filled_blank" : stages.has(value) ? "move" : "cleared_invalid";
    moveKinds[kind]++;
    const m = moves.get(`${from}\u0000${hit.status}`);
    if (m) m.rows++;
    else moves.set(`${from}\u0000${hit.status}`, { from, to: hit.status, rows: 1, kind });
  });

  const flagReasons: Record<string, number> = {};
  for (const f of flags) flagReasons[f.reason] = (flagReasons[f.reason] ?? 0) + 1;
  const warnings = [...badDates.entries()].map(
    ([field, n]) => `${n} value(s) in ${field} were not readable dates, so no date rule fitted those rows.`,
  );
  const rows = ds.rows.length;
  return {
    column: sr.field, col, rows, changes, flags, unchanged,
    statuses: Object.fromEntries(Object.entries(statuses).sort(([a], [b]) => a.localeCompare(b))),
    moves: [...moves.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    moveKinds,
    flagReasons: Object.fromEntries(Object.entries(flagReasons).sort(([a], [b]) => a.localeCompare(b))),
    share: rows === 0 ? 0 : changes.length / rows,
    limit: rules.guardrails?.stop_if_share_of_rows_changed_over ?? null,
    warnings,
  };
}

export function statusDryRunId(file: Loaded, sr: StatusRules): string {
  return `dry_${sha256(`dry-run\nstatus\n${file.sha}\n${sr.sha}`).slice(0, 16)}`;
}

export type StatusDryRunResult = {
  status: "dry_run";
  dryRunId: string;
  file: string;
  fix: "status";
  column: string;
  statusRules: string;
  rowsIn: number;
  wouldChange: number;
  alreadyRight: number;
  flagged: number;
  shareChanged: number;
  shareChangedPct: string;
  guardrail: { limit: number | null; wouldStop: boolean; message: string | null };
  /** How many rows each status would cover, changed or not. */
  statuses: Record<string, number>;
  /** From one status to another, with row counts and what kind of change it is.
   * Status names only, never other values. */
  moves: StatusMove[];
  /** Rows per kind: real moves between stages, invalid values cleared, blanks filled. */
  moveKinds: Record<MoveKind, number>;
  flagReasons: Record<string, number>;
  warnings: string[];
} & FlaggedOut;

export function dryRunStatus(path: string, statusRulesPath: string, rules: Rules = {}, options: DryRunOptions = {}): StatusDryRunResult {
  const file = load(path);
  const sr = loadStatusRules(statusRulesPath);
  const p = planStatus(file, sr, rules);
  const wouldStop = p.limit !== null && p.share > p.limit;
  const dryRunId = statusDryRunId(file, sr);
  return {
    status: "dry_run",
    dryRunId,
    file: file.path,
    fix: "status",
    column: p.column,
    statusRules: sr.path,
    rowsIn: p.rows,
    wouldChange: p.changes.length,
    alreadyRight: p.unchanged,
    flagged: p.flags.length,
    shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share),
    guardrail: { limit: p.limit, wouldStop, message: wouldStop ? guardrailMessage(p.share, p.limit!) : null },
    statuses: p.statuses,
    moves: p.moves,
    moveKinds: p.moveKinds,
    flagReasons: p.flagReasons,
    warnings: p.warnings,
    ...flaggedOut(file.path, "status", dryRunId, p.flags, options),
  };
}

/** Apply the status fix: the same guardrails, checks, receipt and undo as every Sift fix. */
export function applyStatus(path: string, statusRulesPath: string, rules: Rules = {}, options: ApplyOptions = {}): ApplyResult {
  const file = load(path);
  const sr = loadStatusRules(statusRulesPath);
  const p = planStatus(file, sr, rules);
  return applyPlanned(file, {
    fix: "status",
    column: p.column,
    standardForm: `status rules ${sr.path}`,
    col: p.col,
    rows: p.rows,
    changes: p.changes,
    flags: p.flags,
    share: p.share,
    limit: p.limit,
    dryRunId: statusDryRunId(file, sr),
    receiptId: `rcpt_${sha256(`receipt\nstatus\n${file.sha}\n${sr.sha}`).slice(0, 16)}`,
    statusRules: { path: sr.path, sha256: sr.sha },
  }, rules, options);
}
