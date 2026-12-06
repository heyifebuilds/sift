import { basename, extname, join } from "node:path";
import Papa from "papaparse";
import { isBlank } from "../lib/normalize";
import { normalizeMatrix } from "../lib/parse";
import type { Dataset } from "../lib/types";
import { evaluate, makeContext, usesDates, validateCondition, type Condition, type RowView } from "./conditions";
import { encodeCell } from "./csvspans";
import type { Source } from "./duck";
import { loadCsvExact, sha256, SUPPORTED_FIXES, writeNew } from "./fix";
import { checkerFor } from "./formats";
import { normaliseKey } from "./match";
import { outputDir } from "./output";
import { columnIndex, readTable, requireColumn } from "./read";
import type { Rules } from "./types";

// Before an import: which rows of a list should not go in. A row is held back
// when its key is blank, when the key is not usable (an email Sift would flag),
// when the same key appeared on an earlier row, or when it is already in
// another file or table: the sending tool, the CRM with status Cancelled, the
// unsubscribe list. Read-only unless asked to write, and then it writes two new
// files, ready and held, that together hold every row of the list exactly
// once. The list itself is never changed and no row is lost.

export type PrepareRequest = {
  list: { file?: string; source?: Source; key: string };
  /** What the list is checked against. A label names the reason. A where
   * condition (fields as right.<column> for this file, left.<column> for the
   * list) narrows it, e.g. CRM rows with status Cancelled. */
  against: Array<{ label: string; file?: string; source?: Source; key: string; where?: Condition }>;
  /** Applied to every key before comparing. Default trim and lowercase. */
  normaliseKeys?: Array<"trim" | "lowercase">;
  /** "Today" for date conditions. Defaults to the rules file's as_of. */
  asOf?: string;
  /** Write the ready and held files next to the list. CSV lists only. */
  write?: boolean;
  /** Folder for those files. Default: SIFT_OUTPUT_DIR, else next to the list. */
  outputDir?: string;
};

export type PrepareResult = {
  list: string;
  key: string;
  rows: number;
  /** Rows with no reason to hold them back. */
  ready: number;
  /** Rows with at least one reason. */
  held: number;
  /** Rows per reason. A row can have more than one reason. */
  reasons: Record<string, number>;
  /** Held rows by row number and row ID, at most 50. Never the row's values. */
  heldRows: Array<{ row: number; recordId: string | null; reasons: string[] }>;
  heldRowsTruncated: boolean;
  warnings: string[];
  readyPath: string | null;
  heldPath: string | null;
  filesWritten: string[];
};

const MAX_HELD_ROWS = 50;

type Loaded = { ds: Dataset; label: string };

export async function loadAny(where: { file?: string; source?: Source }): Promise<Loaded> {
  if (where.source) {
    const { readSourceDataset } = await import("./duck");
    const ds = await readSourceDataset(where.source);
    return { ds, label: ds.label };
  }
  if (!where.file) throw new Error("Each input needs a file or a source.");
  return { ds: await readTable(where.file), label: where.file };
}

export async function prepareImport(request: PrepareRequest, rules: Rules = {}): Promise<PrepareResult> {
  if (!request.list || typeof request.list.key !== "string") throw new Error("list needs a key, and a file or a source.");
  if (!Array.isArray(request.against)) throw new Error("against must be a list of files or tables to check the list against.");
  const labels = new Set<string>();
  const list = await loadAny(request.list);
  const keyCol = requireColumn(list.ds, request.list.key, "The list");
  const key = list.ds.columns[keyCol];
  const steps = request.normaliseKeys ?? ["trim", "lowercase"];
  const asOf = request.asOf ?? rules.as_of;
  const BLANK = `blank ${key}`;
  const UNUSABLE = `${key} not usable`;
  const DUPLICATE = `same ${key} as an earlier row`;
  for (const fixed of [BLANK, UNUSABLE, DUPLICATE]) labels.add(fixed);

  // The other files, each indexed by normalised key.
  const others = await Promise.all(request.against.map(async (a, i) => {
    if (typeof a.label !== "string" || a.label.trim() === "") throw new Error(`against[${i}] needs a label, the reason shown for rows it holds back.`);
    if (labels.has(a.label)) throw new Error(`against[${i}].label "${a.label}" is used twice. Each reason needs its own label.`);
    labels.add(a.label);
    if (typeof a.key !== "string") throw new Error(`against[${i}] needs a key.`);
    const o = await loadAny(a);
    const col = requireColumn(o.ds, a.key, `against[${i}] (${a.label})`);
    if (a.where !== undefined) {
      validateCondition(a.where, (side, column) => columnIndex(side === "left" ? list.ds : o.ds, column) !== -1, `against[${i}].where`);
      if (!asOf && usesDates(a.where)) throw new Error(`against[${i}].where uses a date, so it needs asOf or as_of in the rules file.`);
    }
    const byKey = new Map<string, number[]>();
    o.ds.rows.forEach((r, n) => {
      const raw = r[col] ?? "";
      if (isBlank(raw)) return;
      const k = normaliseKey(raw, steps);
      const hit = byKey.get(k);
      if (hit) hit.push(n);
      else byKey.set(k, [n]);
    });
    return { ...a, ds: o.ds, byKey };
  }));

  // Is the key a format Sift checks? Then unusable values are held, and
  // fixable ones are worth fixing first. An email key is always checked: an
  // address with no @ or no domain can't be sent to, whatever the rules say.
  // Other formats (UK phone, postcode) only when the rules file names them.
  const listed = rules.formats && Object.keys(rules.formats).some((c) => c.toLowerCase() === key.toLowerCase());
  const checker = listed ? checkerFor(key) : /e-?mail/i.test(key) ? checkerFor("email") : null;
  let fixable = 0;

  const idCol = rules.row_id_field ? columnIndex(list.ds, rules.row_id_field) : -1;
  const reasons: Record<string, number> = { [BLANK]: 0 };
  if (checker) reasons[UNUSABLE] = 0;
  for (const o of others) reasons[o.label] = 0;
  reasons[DUPLICATE] = 0;
  const seen = new Set<string>();
  const perRow: string[][] = [];
  const ctx = makeContext(asOf);

  list.ds.rows.forEach((r) => {
    const raw = r[keyCol] ?? "";
    const why: string[] = [];
    if (isBlank(raw)) why.push(BLANK);
    else {
      if (checker) {
        const verdict = checker.check(raw);
        if (verdict.status === "flag") why.push(UNUSABLE);
        else if (verdict.status === "fixable") fixable++;
      }
      const k = normaliseKey(raw, steps);
      for (const o of others) {
        const partners = o.byKey.get(k);
        if (!partners) continue;
        if (o.where === undefined) { why.push(o.label); continue; }
        const view: RowView = {
          self: "left",
          matched: true,
          get(side, column) {
            if (side === "left") return [r[columnIndex(list.ds, column)] ?? ""];
            const c = columnIndex(o.ds, column);
            return partners.map((p) => o.ds.rows[p][c] ?? "");
          },
        };
        if (evaluate(o.where, view, ctx)) why.push(o.label);
      }
      if (seen.has(k)) why.push(DUPLICATE);
      seen.add(k);
    }
    for (const w of why) reasons[w]++;
    perRow.push(why);
  });

  const heldIdx = perRow.map((w, n) => (w.length > 0 ? n : -1)).filter((n) => n !== -1);
  const warnings: string[] = [];
  if (fixable > 0) {
    const fix = SUPPORTED_FIXES.includes(key.toLowerCase()) ? ` Run the ${key.toLowerCase()} fix first (sift_fix_dry_run, then sift_fix_apply), then prepare the fixed file, so they compare and import cleanly.` : "";
    warnings.push(`${fixable} ${key} value(s) are not in standard form but can be fixed.${fix}`);
  }
  for (const [field, count] of ctx.badDates) warnings.push(`${field}: ${count} value(s) were not readable dates and counted as not meeting the condition.`);

  const result: PrepareResult = {
    list: list.label,
    key,
    rows: list.ds.rows.length,
    ready: list.ds.rows.length - heldIdx.length,
    held: heldIdx.length,
    reasons,
    heldRows: heldIdx.slice(0, MAX_HELD_ROWS).map((n) => ({
      row: n + 1,
      recordId: idCol === -1 ? null : list.ds.rows[n][idCol] ?? null,
      reasons: perRow[n],
    })),
    heldRowsTruncated: heldIdx.length > MAX_HELD_ROWS,
    warnings,
    readyPath: null,
    heldPath: null,
    filesWritten: [],
  };
  if (request.write) writeSplit(request, list.label, perRow, result);
  return result;
}

/** Write ready and held files from the list's own text, so every ready row is
 * byte for byte the row that was in the list. */
function writeSplit(request: PrepareRequest, path: string, perRow: string[][], result: PrepareResult): void {
  if (!request.list.file) throw new Error("Writing the ready and held files needs the list as a CSV file, not a database table.");
  const file = loadCsvExact(path);
  if (file.ds.rows.length !== perRow.length || file.spans.length < file.ds.rows.length + 1) {
    throw new Error("Sift could not line the list's rows up with its text (is it comma-separated?). Nothing was written.");
  }
  const lineText = (cells: typeof file.spans[number]) =>
    cells.length === 0 ? "" : file.body.slice(cells[0].start, cells[cells.length - 1].end);
  const eol = file.body.includes("\r\n") ? "\r\n" : "\n";
  const header = lineText(file.spans[0]);
  const ready: string[] = [header];
  const held: string[] = [`${header},sift_reason`];
  perRow.forEach((why, n) => {
    const text = lineText(file.spans[n + 1]);
    if (why.length === 0) ready.push(text);
    else held.push(`${text},${encodeCell(why.join("; "))}`);
  });
  const readyText = file.bom + ready.join(eol) + eol;
  const heldText = file.bom + held.join(eol) + eol;

  // Check before writing: every row in exactly one file.
  const count = (t: string) => normalizeMatrix(Papa.parse<string[]>(t.replace(/^﻿/, ""), { skipEmptyLines: false }).data as unknown[][]).rows.length;
  if (count(readyText) + count(heldText) !== file.ds.rows.length) {
    throw new Error("Internal check failed: the ready and held files do not add up to the list. Nothing was written.");
  }

  const tag = sha256(file.sha + JSON.stringify({ against: request.against.map((a) => [a.label, a.key, a.file ?? a.source, a.where]), steps: request.normaliseKeys, asOf: request.asOf })).slice(0, 8);
  const base = basename(path, extname(path));
  const dir = outputDir(path, request.outputDir);
  const readyPath = join(dir, `${base}.sift-ready-${tag}.csv`);
  const heldPath = join(dir, `${base}.sift-held-${tag}.csv`);
  writeNew(readyPath, readyText, [file.path]);
  writeNew(heldPath, heldText, [file.path]);
  result.readyPath = readyPath;
  result.heldPath = heldPath;
  result.filesWritten = [readyPath, heldPath];
}
