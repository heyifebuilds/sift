import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import Papa from "papaparse";
import { isBlank } from "../lib/normalize";
import { normalizeMatrix, parseCsvText } from "../lib/parse";
import type { Dataset } from "../lib/types";
import { FORMULA_FLAG, makesFormula, safeRows } from "../lib/formula";
import { encodeCell, scanCsv, spliceText, type CellSpan } from "./csvspans";
import { GENERAL_FIXES, type FixParams } from "./cellfixes";
import { companyNameCase, email, ukPhone, ukPostcode, type FormatChecker } from "./formats";
import { maskReceipts, maskValue, newSalt, outputDir } from "./output";
import { columnIndex, tableKind } from "./read";
import type { Rules } from "./types";
import { looksPersonal, PERSONAL, showValue } from "./profile";
import { showName } from "./shown";

// Slices 4 and 5: one fix, run as a dry run, then applied to a new file with a
// receipt, and undone from that receipt. Fixes in this build: UK phone,
// email, UK postcode and company name casing, plus the general fixes in
// cellfixes.ts (trim, case, map_values, number) for any column. The input
// file is never written to.

type FixDef = {
  column: string;
  checker: FormatChecker;
  label: string;
  make?: (rules: Rules) => FormatChecker;
  /** General fixes build their checker once the file is read, so they can
   * see its columns (set_if) or the whole column (strip_currency). */
  build?: (ds: Dataset, col: number) => FormatChecker;
  /** Only ever fills blank cells (blank_to). Checked again before writing. */
  fillBlanksOnly?: boolean;
};

/** Which column a fix edits and its settings. Contact fixes default to their
 * own column; general fixes need one named. */
export type FixSpec = { column?: string; params?: FixParams };

const FIXES: Record<string, FixDef> = {
  phone: { column: "phone", checker: ukPhone, label: "UK phone format" },
  email: { column: "email", checker: email, label: "email format" },
  postcode: { column: "postcode", checker: ukPostcode, label: "UK postcode format" },
  company_name: {
    column: "company_name", checker: companyNameCase(), label: "company name casing",
    make: (rules) => companyNameCase(rules.keep_capitals ?? []),
  },
};

export const SUPPORTED_FIXES = [...Object.keys(FIXES), ...Object.keys(GENERAL_FIXES)];

/** The part of a dry run or receipt ID that says which fix: the fix name
 * alone for a contact fix on its own column with no settings (so IDs from
 * earlier builds still match), and the column and settings otherwise. */
function fixKey(fix: string, spec: FixSpec): string {
  if (spec.column === undefined && spec.params === undefined) return fix;
  return `${fix}\n${canonical({ column: spec.column ?? null, params: spec.params ?? null })}`;
}

/** JSON with object keys sorted, so the same settings always give the same ID. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
export const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
const mask = (v: string) => v.replace(/\d/g, "9");

// --- Shared planning -------------------------------------------------------

export type Loaded = {
  path: string;
  bytes: Buffer;
  sha: string;
  bom: string;
  body: string; // text after any BOM
  ds: Dataset;
  spans: CellSpan[][]; // header first, offsets into body
};

/**
 * Biggest CSV a fix will load. A fix holds the file several times over (the
 * bytes, the text, the parsed rows and every cell's position), about 20 times
 * its size in memory: a 160MB file peaked near 3.4GB, and a 320MB one ran Node
 * out of memory and took the whole MCP server down with it. Refusing with a
 * plain message is better than a crash. The person can raise it with
 * SIFT_MAX_FIX_MB in their MCP config if the machine has the memory.
 */
export const DEFAULT_MAX_FIX_MB = 250;
export function maxFixBytes(): number {
  const raw = Number((process.env.SIFT_MAX_FIX_MB ?? "").trim());
  return (Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_FIX_MB) * 1024 * 1024;
}

/** Read a CSV for writing: its exact bytes, parsed rows and cell positions. */
export function loadCsvExact(path: string): Loaded {
  const abs = resolve(path);
  if (tableKind(abs) !== "csv") {
    throw new Error(
      "Fixes work on CSV files. Sift writes a fix by swapping only the changed cells in the original text, which is what makes undo exact. Save the sheet or export as CSV, then run the fix on that. Profile, count and match read every format.",
    );
  }
  let size = -1;
  try {
    size = statSync(abs).size;
  } catch {
    throw new Error(`Could not read the file at ${abs}.`);
  }
  const limit = maxFixBytes();
  if (size > limit) {
    const mb = (n: number) => `${Math.round(n / 1024 / 1024)}MB`;
    throw new Error(
      `This file is ${mb(size)}, over the ${mb(limit)} a fix will load. A fix holds the whole file in memory several times over, so a file this size could run the machine out of memory. Nothing was read or changed. Profile and count still read it (they switch to DuckDB on big files). To fix it, split it into smaller files, or, if this machine has the memory, the person can raise the limit with SIFT_MAX_FIX_MB in the MCP config.`,
    );
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(abs);
  } catch {
    throw new Error(`Could not read the file at ${abs}.`);
  }
  // A fatal decoder rejects invalid UTF-8 without the full second copy a
  // re-encode-and-compare would make. ignoreBOM keeps a BOM in the text so it
  // is written back exactly.
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("The file is not valid UTF-8, so Sift cannot promise a byte-for-byte undo. Nothing was changed.");
  }
  const bom = text.charCodeAt(0) === 0xfeff ? "﻿" : "";
  const body = text.slice(bom.length);
  // Fixes splice cells by comma position (see csvspans), so a file split on
  // anything else would be edited in the wrong place. Refuse it plainly.
  const parsed = parseCsvText(body);
  if (parsed.delimiter !== ",") {
    const shown = parsed.delimiter === "\t" ? "tabs" : `"${parsed.delimiter}"`;
    throw new Error(
      `This file separates columns with ${shown}, not commas. Sift's fixes only edit comma-separated files, so nothing was changed. Profile, count and match still read it. Re-save it as a comma CSV to fix it.`,
    );
  }
  const ds = normalizeMatrix(parsed.data as unknown[][]);
  const spans = scanCsv(body);
  checkSpansMatch(ds, spans);
  return { path: abs, bytes, sha: sha256(bytes), bom, body, ds, spans };
}

/**
 * A fix reads the file one way (to decide each new value) and edits it
 * another (by the byte position of each cell). If the two disagree on any
 * row or cell, say a line ending mixed inside one row, the fix would stop
 * part-way or edit the wrong cell. Refuse instead, and say where.
 */
export function checkSpansMatch(ds: { columns: string[]; rows: string[][] }, spans: CellSpan[][]): void {
  let last = spans.length;
  while (last > 1 && spans[last - 1].every((c) => c.value === "")) last--;
  const spanRows = last - 1;
  const refuse = (where: string) => {
    throw new Error(
      `Sift reads this file two ways, to decide each change and to make it in place, and the two disagree ${where}. ` +
      "That usually means mixed line endings or a stray quote. Nothing was changed. Re-save the file as a plain CSV (one line ending throughout) and try again; profile, count and match still read it.",
    );
  };
  if (spanRows !== ds.rows.length) refuse(`on the number of rows (${ds.rows.length} and ${spanRows})`);
  for (let i = 0; i < ds.rows.length; i++) {
    const row = ds.rows[i];
    const cells = spans[i + 1];
    for (let j = 0; j < row.length; j++) {
      if ((cells[j]?.value ?? "") !== row[j]) refuse(`at row ${i + 1}`);
    }
  }
}

export type PlannedChange = {
  /** 1-based data row: row 1 is the line after the header. */
  row: number;
  recordId: string | null;
  oldValue: string;
  newValue: string;
  oldRaw: string;
  newRaw: string;
  start: number;
  end: number;
};

export type PlannedFlag = { row: number; recordId: string | null; reason: string };

type Plan = {
  fix: string;
  key: string;
  def: FixDef;
  col: number;
  rows: number;
  changes: PlannedChange[];
  flags: PlannedFlag[];
  unchanged: number;
  blank: number;
  share: number;
  limit: number | null;
  /** Things the person should know about how the fix read the file. */
  notes: string[];
};

/** A rules file naming a row ID column the file doesn't have would leave
 * every change and flag without an ID, so the landed check can't run. */
export function missingIdNote(rules: Rules, columns: string[], idCol: number): string[] {
  if (!rules.row_id_field || idCol !== -1) return [];
  return [`The rules file names ${rules.row_id_field} as row_id_field, but this file has no such column (columns: ${columns.map(showName).join(", ")}). Changes and flags carry no record ID, so the landed check can't run on this fix. Set row_id_field to this file's ID column in a rules file for it.`];
}

function resolveFix(fix: string, rules: Rules, spec: FixSpec): FixDef {
  if (spec.column !== undefined && (typeof spec.column !== "string" || spec.column === "")) {
    throw new Error("column must be the name of a column in the file.");
  }
  if (spec.params !== undefined && (typeof spec.params !== "object" || spec.params === null || Array.isArray(spec.params))) {
    throw new Error("params must be an object of settings for the fix.");
  }
  let def: FixDef;
  const general = Object.hasOwn(GENERAL_FIXES, fix) ? GENERAL_FIXES[fix] : undefined;
  if (general) {
    if (spec.column === undefined) throw new Error(`The ${fix} fix needs column: the name of the column to change.`);
    const params = spec.params ?? {};
    // Settings are checked now, before the file is read, so a typo fails first.
    general.validate(params, rules);
    def = {
      column: spec.column, label: general.label, checker: { name: general.label, check: () => ({ status: "standard" }) },
      build: (ds, col) => general.build(params, rules, ds, col),
      fillBlanksOnly: general.fillBlanksOnly === true,
    };
  } else {
    const known = Object.hasOwn(FIXES, fix) ? FIXES[fix] : undefined;
    if (!known) throw new Error(`Sift has no fix called ${fix}. Fixes in this build: ${SUPPORTED_FIXES.join(", ")}.`);
    if (spec.params !== undefined && Object.keys(spec.params).length > 0) {
      throw new Error(`The ${fix} fix takes no params.`);
    }
    def = { ...known, column: spec.column ?? known.column };
    if (def.make) def.checker = def.make(rules);
  }
  const handsOff = (rules.hands_off ?? []).map((f) => f.toLowerCase());
  if (handsOff.includes(def.column.toLowerCase())) {
    throw new Error(`The rules file lists ${def.column} as hands-off, so Sift will not edit it.`);
  }
  return def;
}

function plan(file: Loaded, fix: string, rules: Rules, spec: FixSpec = {}): Plan {
  const def = resolveFix(fix, rules, spec);
  const col = columnIndex(file.ds, def.column);
  if (col === -1) {
    throw new Error(`The file has no column called ${def.column}. Columns are: ${file.ds.columns.join(", ")}.`);
  }
  // Hands-off is checked by the column the file really has, so a fix named
  // by a different spelling of the same column is still refused.
  const handsOffCols = (rules.hands_off ?? []).map((h) => columnIndex(file.ds, h));
  if (handsOffCols.includes(col)) {
    throw new Error(`The rules file lists ${file.ds.columns[col]} as hands-off, so Sift will not edit it.`);
  }
  if (def.build) def.checker = def.build(file.ds, col);
  const idCol = rules.row_id_field ? columnIndex(file.ds, rules.row_id_field) : -1;
  if (file.spans.length < file.ds.rows.length + 1) {
    throw new Error("Sift could not line the file's cells up with its rows (is it comma-separated?). Nothing was changed.");
  }

  const changes: PlannedChange[] = [];
  const flags: PlannedFlag[] = [];
  let unchanged = 0;
  let blank = 0;
  file.ds.rows.forEach((r, i) => {
    const value = r[col] ?? "";
    const span = file.spans[i + 1]?.[col];
    const recordId = idCol === -1 ? null : r[idCol] ?? null;
    const blankCell = isBlank(value);
    if (blankCell && !def.checker.blanks) { blank++; return; }
    const verdict = def.checker.checkRow ? def.checker.checkRow(value, r) : def.checker.check(value);
    if (verdict.status === "standard") {
      if (blankCell) blank++;
      else unchanged++;
      return;
    }
    if (verdict.status === "flag") { flags.push({ row: i + 1, recordId, reason: verdict.reason }); return; }
    if (makesFormula(value, verdict.fixed)) { flags.push({ row: i + 1, recordId, reason: FORMULA_FLAG }); return; }
    // Safety: the cell we will splice must hold exactly the value we checked.
    if (!span || span.value !== value) {
      throw new Error(`Row ${i + 1}: Sift could not locate the ${def.column} cell safely. Nothing was changed.`);
    }
    changes.push({
      row: i + 1,
      recordId,
      oldValue: value,
      newValue: verdict.fixed,
      oldRaw: file.body.slice(span.start, span.end),
      newRaw: encodeCell(verdict.fixed),
      start: span.start,
      end: span.end,
    });
  });
  const rows = file.ds.rows.length;
  const limit = rules.guardrails?.stop_if_share_of_rows_changed_over ?? null;
  const key = fixKey(fix, spec);
  const notes = missingIdNote(rules, file.ds.columns, idCol);
  return { fix, key, def, col, rows, changes, flags, unchanged, blank, share: rows === 0 ? 0 : changes.length / rows, limit, notes };
}

/** A fingerprint of exactly what a fix would write: every changed cell, where
 * it is and its new text. Part of the dry run ID, so an apply that would write
 * anything other than what the dry run showed (the rules, as_of, a lookup
 * table or a source file changed since) does not match and stops. */
export function changesDigest(changes: Array<{ start: number; end: number; newRaw: string }>): string {
  return sha256(changes.map((c) => `${c.start}:${c.end}:${c.newRaw}`).join("\n"));
}

/** The dry run ID: the fix, the file's bytes, exactly what would be written,
 * and the share-of-rows limit the dry run was judged against. A looser rules
 * file at apply time is a different decision, so it needs its own dry run. */
function dryRunIdFor(file: Loaded, fix: string, changes: Array<{ start: number; end: number; newRaw: string }>, limit: number | null): string {
  return `dry_${sha256(`dry-run\n${fix}\n${file.sha}\n${changesDigest(changes)}\nlimit=${limit}`).slice(0, 16)}`;
}

function receiptIdFor(file: Loaded, fix: string): string {
  return `rcpt_${sha256(`receipt\n${fix}\n${file.sha}`).slice(0, 16)}`;
}

export function guardrailMessage(share: number, limit: number): string {
  return `This fix would change ${pct(share)} of rows, over the ${pct(limit)} limit in the rules file. Sift stopped. To run it anyway, raise the limit for this job only by passing maxShareChanged.`;
}

// --- Slice 4: dry run ------------------------------------------------------

export type DryRunResult = {
  status: "dry_run";
  dryRunId: string;
  file: string;
  fix: string;
  column: string;
  standardForm: string;
  rowsIn: number;
  wouldChange: number;
  flagged: number;
  alreadyFine: number;
  blank: number;
  shareChanged: number;
  shareChangedPct: string;
  guardrail: { limit: number | null; wouldStop: boolean; message: string | null };
  /** What kinds of value would change, digits masked as 9. Never real values. */
  changePatterns: Array<{ from: string; to: string; rows: number }>;
  /** The rows that would change, by row number and row ID, the first 50.
   * With showValues, each also has the value before and after, unless the
   * column is personal (phone, email, names, postcodes). */
  changedRows: Array<{ row: number; recordId: string | null; from?: string; to?: string }>;
  changedRowsTruncated: boolean;
  /** Set when showValues was asked for but the column is personal. */
  changedValuesWithheld?: string;
  /** Things the person should know, such as a row_id_field the file doesn't have. */
  notes?: string[];
  /** How many rows each reason flagged. */
  flagReasons: Record<string, number>;
  /** Extra counts some fixes give, such as set_if's conditionMet. */
  details?: Record<string, number>;
  /** The fix's settings, echoed back when it had any. */
  params?: FixParams;
} & FlaggedOut;

// --- Flagged rows: the first 50 inline, every one in a file on request ------

export const MAX_FLAGGED_ROWS = 50;

export type DryRunOptions = FixSpec & {
  /** Show the value before and after on each changed row. Never for a personal column. */
  showValues?: boolean;
  /** Also write every flagged row (row, record_id, reason) to a CSV. */
  flaggedFile?: boolean;
  /** Folder for that file. Default: SIFT_OUTPUT_DIR, else next to the input. */
  outputDir?: string;
};

export type FlaggedOut = {
  /** Rows that need a person, by row number and row ID. The first 50. */
  flaggedRows: PlannedFlag[];
  flaggedRowsTruncated: boolean;
  /** Every flagged row, as a CSV, when flaggedFile was asked for. */
  flaggedPath: string | null;
  filesWritten: string[];
};

export function flagReasons(flags: PlannedFlag[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of flags) out[f.reason] = (out[f.reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

/** The flagged rows for a dry run: 50 inline, and with flaggedFile, all of them in a CSV. */
export function flaggedOut(inputPath: string, fix: string, dryRunId: string, flags: PlannedFlag[], options: DryRunOptions = {}): FlaggedOut {
  const inline = { flaggedRows: flags.slice(0, MAX_FLAGGED_ROWS), flaggedRowsTruncated: flags.length > MAX_FLAGGED_ROWS };
  if (!options.flaggedFile) return { ...inline, flaggedPath: null, filesWritten: [] };
  const dir = outputDir(inputPath, options.outputDir);
  const tag = sha256(dryRunId).slice(0, 8);
  const path = join(dir, `${basename(inputPath, extname(inputPath))}.sift-${fix}-${tag}.flagged.csv`);
  const text = Papa.unparse(
    { fields: ["row", "record_id", "reason"], data: safeRows(flags.map((f) => [String(f.row), f.recordId ?? "", f.reason])) },
    { newline: "\n" },
  ) + "\n";
  writeNew(path, text, [resolve(inputPath)]);
  return { ...inline, flaggedPath: path, filesWritten: [path] };
}

export function dryRunFix(path: string, fix: string, rules: Rules = {}, options: DryRunOptions = {}): DryRunResult {
  const file = loadCsvExact(path);
  const p = plan(file, fix, rules, options);
  const patterns = new Map<string, { from: string; to: string; rows: number }>();
  for (const c of p.changes) {
    const described = p.def.checker.describeChange?.(c.oldValue, c.newValue);
    const from = described ? described.from : mask(c.oldValue);
    const to = described ? described.to : mask(c.newValue);
    const key = `${from}\u0000${to}`;
    const hit = patterns.get(key);
    if (hit) hit.rows++;
    else patterns.set(key, { from, to, rows: 1 });
  }
  const wouldStop = p.limit !== null && p.share > p.limit;
  const dryRunId = dryRunIdFor(file, p.key, p.changes, p.limit);
  const first = p.changes.slice(0, MAX_FLAGGED_ROWS);
  const personal = PERSONAL.test(p.def.column) || looksPersonal(first.flatMap((c) => [c.oldValue, c.newValue]));
  const show = options.showValues === true && !personal;
  const changedRows = first.map((c) => ({
    row: c.row,
    recordId: c.recordId,
    ...(show ? { from: showValue(c.oldValue), to: showValue(c.newValue) } : {}),
  }));
  return {
    status: "dry_run",
    dryRunId,
    file: file.path,
    fix,
    column: p.def.column,
    ...(options.params !== undefined ? { params: options.params } : {}),
    standardForm: p.def.checker.name,
    rowsIn: p.rows,
    wouldChange: p.changes.length,
    flagged: p.flags.length,
    alreadyFine: p.unchanged,
    blank: p.blank,
    shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share),
    guardrail: {
      limit: p.limit,
      wouldStop,
      message: wouldStop ? guardrailMessage(p.share, p.limit!) : null,
    },
    changePatterns: [...patterns.values()].sort((a, b) => b.rows - a.rows || a.from.localeCompare(b.from)),
    changedRows,
    changedRowsTruncated: p.changes.length > first.length,
    ...(options.showValues && personal ? { changedValuesWithheld: `${p.def.column} holds personal data, so its values are not shown. The rows and IDs are.` } : {}),
    flagReasons: flagReasons(p.flags),
    ...(p.notes.length ? { notes: p.notes } : {}),
    ...(p.def.checker.report ? { details: p.def.checker.report() } : {}),
    ...flaggedOut(file.path, fix, dryRunId, p.flags, options),
  };
}

// --- Slice 5: apply with a receipt -----------------------------------------

export type ApplyOptions = FixSpec & {
  /** The dryRunId from a dry run of this same file and fix. Required when the
   * rules say the first run is report only. */
  dryRunId?: string;
  /** Raise the share-of-rows limit for this job only, 0 to 1. The rules file
   * is not changed. */
  maxShareChanged?: number;
  /** Folder for the new files. Default: SIFT_OUTPUT_DIR, else next to the input. */
  outputDir?: string;
  /** Leave values out of the receipt (salted hashes instead) and the old
   * values out of the changes file. Undo then needs the original file.
   * Default: SIFT_MASK_RECEIPTS=1. */
  maskReceipt?: boolean;
};

export type Receipt = {
  receiptId: string;
  kind: "sift-fix-receipt";
  version: 1;
  appliedAt: string;
  fix: string;
  column: string;
  standardForm: string;
  input: { path: string; sha256: string; rows: number };
  output: { path: string; sha256: string; rows: number };
  rowsChanged: number;
  rowsFlagged: number;
  shareChanged: number;
  limitUsed: number | null;
  limitRaisedForThisJob: boolean;
  guardrails: string[];
  changes: Array<{ row: number; recordId: string | null; column: string; old: string; new: string; oldRaw: string; newRaw: string; oldHash?: string; newHash?: string }>;
  /** Set when the values were left out: old and new are blank, and oldHash
   * and newHash hold maskValue(salt, value) instead. */
  masked?: { salt: string };
  flagged: PlannedFlag[];
  /** For a fix with settings (map_values, number, case): the settings used. */
  params?: FixParams;
  /** For the status fix: the rules file it applied, so the receipt names them exactly. */
  statusRules?: { path: string; sha256: string };
  /** For fill_id: the fill rules file it applied. */
  fillRules?: { path: string; sha256: string };
  /** The column that names each record, so a re-export can be checked. null when there is none. */
  recordIdColumn?: string | null;
  /** For mark_duplicates: the column the fix added at the end of every row. Undo takes it off. */
  appendedColumn?: string;
  /** The changes-only file for a CRM import: record_id, field, old, new, row. */
  changesFile?: { path: string; sha256: string };
};

/** What any fix hands to the shared apply step. */
export type ApplyPlan = {
  fix: string;
  column: string;
  standardForm: string;
  col: number;
  rows: number;
  changes: PlannedChange[];
  flags: PlannedFlag[];
  share: number;
  limit: number | null;
  dryRunId: string;
  receiptId: string;
  statusRules?: { path: string; sha256: string };
  fillRules?: { path: string; sha256: string };
  params?: FixParams;
  /** The fix may only fill blank cells. Then a hands-off column may be filled,
   * and any change to a cell that wasn't blank stops the job. */
  fillBlanksOnly?: boolean;
};

export type ApplyResult =
  | {
      status: "stopped";
      reason: string;
      file: string;
      fix: string;
      rowsIn: number;
      wouldChange: number;
      shareChanged: number;
      shareChangedPct: string;
      limit: number | null;
      filesWritten: [];
    }
  | {
      status: "applied";
      receiptId: string;
      receiptPath: string;
      outputPath: string;
      /** One row per change (record_id, field, old, new, row), for the CRM import. */
      changesPath: string;
      file: string;
      fix: string;
      rowsIn: number;
      rowsOut: number;
      rowsChanged: number;
      rowsFlagged: number;
      shareChanged: number;
      shareChangedPct: string;
      limitUsed: number | null;
      limitRaisedForThisJob: boolean;
      filesWritten: string[];
    };

export function outputPaths(inputPath: string, fix: string, receiptId: string, dir: string = dirname(inputPath)) {
  const ext = extname(inputPath) || ".csv";
  const base = basename(inputPath, extname(inputPath));
  const tag = receiptId.slice(5, 13);
  return {
    output: join(dir, `${base}.sift-${fix}-${tag}${ext}`),
    receipt: join(dir, `${base}.sift-${fix}-${tag}.receipt.json`),
    changes: join(dir, `${base}.sift-${fix}-${tag}.changes.csv`),
    restored: join(dir, `${base}.sift-undo-${tag}${ext}`),
  };
}

/** Write a new file, never over the input, and never over a different file. */
export function writeNew(path: string, data: Buffer | string, forbidden: string[]): void {
  if (forbidden.includes(resolve(path))) throw new Error("Internal error: refused to overwrite the input file.");
  // lstat, not exists: existsSync follows a symlink, so a link planted at the
  // (predictable) output name, even a dangling one, looked absent and the write
  // went wherever it pointed. Sift writes only new regular files.
  const entry = lstatOrNull(path);
  if (entry?.isSymbolicLink()) {
    throw new Error(`${path} is a symbolic link. Sift writes only new files, never through a link, so nothing was written. Remove the link and run again.`);
  }
  if (entry) {
    const current = readFileSync(path);
    const next = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    if (current.equals(next)) return; // same bytes already there: nothing to do
    throw new Error(`${path} already exists with different contents. Sift will not overwrite it. Move it and run again.`);
  }
  // "wx" creates the file only if nothing is there (O_CREAT|O_EXCL), so a file
  // or link that appears between the check above and this write is refused too.
  try {
    writeFileSync(path, data, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${path} appeared while Sift was writing it. Nothing was overwritten. Check what created it and run again.`);
    }
    throw e;
  }
}

export function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

export function applyFix(path: string, fix: string, rules: Rules = {}, options: ApplyOptions = {}): ApplyResult {
  const file = loadCsvExact(path);
  const p = plan(file, fix, rules, options);
  return applyPlanned(file, {
    fix, column: p.def.column, standardForm: p.def.checker.name, col: p.col, rows: p.rows,
    changes: p.changes, flags: p.flags, share: p.share, limit: p.limit,
    dryRunId: dryRunIdFor(file, p.key, p.changes, p.limit), receiptId: receiptIdFor(file, p.key),
    ...(options.params !== undefined ? { params: options.params } : {}),
    ...(p.def.fillBlanksOnly ? { fillBlanksOnly: true } : {}),
  }, rules, options);
}

/** The shared apply step: guardrails, a new file, checks before writing, a receipt. */
export function applyPlanned(file: Loaded, p: ApplyPlan, rules: Rules, options: ApplyOptions): ApplyResult {
  const fix = p.fix;
  const stopped = (reason: string): ApplyResult => ({
    status: "stopped",
    reason,
    file: file.path,
    fix,
    rowsIn: p.rows,
    wouldChange: p.changes.length,
    shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share),
    limit: p.limit,
    filesWritten: [],
  });

  // Guardrail: the first run is report only, always. Applying needs the ID
  // from a dry run of these exact bytes, fix and settings, which also proves
  // the file has not changed since.
  if (!options.dryRunId) {
    return stopped("The first run is report only. Run the dry run first, then apply with its dryRunId.");
  }
  if (options.dryRunId !== p.dryRunId) {
    return stopped("That dryRunId does not match this file and fix. The file, the fix settings or the rules may have changed since the dry run. Run the dry run again.");
  }

  // Guardrail: share of rows changed.
  let limit = p.limit;
  let raised = false;
  if (options.maxShareChanged !== undefined) {
    const m = options.maxShareChanged;
    if (typeof m !== "number" || Number.isNaN(m) || m < 0 || m > 1) {
      throw new Error("maxShareChanged must be a number from 0 to 1, e.g. 0.25 for 25%.");
    }
    raised = limit === null || m > limit;
    limit = m;
  }
  if (limit !== null && p.share > limit) {
    return stopped(raised || options.maxShareChanged !== undefined
      ? `This fix would change ${pct(p.share)} of rows, over the ${pct(limit)} limit set for this job. Sift stopped.`
      : guardrailMessage(p.share, limit));
  }

  // Build the new file by splicing only the changed cells.
  const newBody = spliceText(file.body, p.changes.map((c) => ({ start: c.start, end: c.end, text: c.newRaw })));
  const outBytes = Buffer.from(file.bom + newBody, "utf8");

  // Verify before writing: same row count, only the fixed column changed, and
  // hands-off fields untouched.
  const check = normalizeMatrix(Papa.parse<string[]>(newBody, { skipEmptyLines: false }).data as unknown[][]);
  if (check.rows.length !== p.rows) throw new Error("Internal check failed: row count changed. Nothing was written.");
  const handsOff = new Set((rules.hands_off ?? []).map((h) => columnIndex(file.ds, h)).filter((i) => i !== -1));
  const changedRows = new Set(p.changes.map((c) => c.row - 1));
  for (let r = 0; r < p.rows; r++) {
    for (let c = 0; c < file.ds.columns.length; c++) {
      const before = file.ds.rows[r][c] ?? "";
      const after = check.rows[r][c] ?? "";
      if (before === after) continue;
      const filling = p.fillBlanksOnly === true && c === p.col && isBlank(before);
      if (p.fillBlanksOnly && c === p.col && !isBlank(before)) {
        throw new Error(`Internal check failed: row ${r + 1} ${file.ds.columns[c]} wasn't blank, and this fix only fills blanks. Nothing was written.`);
      }
      if (c !== p.col || !changedRows.has(r) || (handsOff.has(c) && !filling)) {
        throw new Error(`Internal check failed: row ${r + 1} column ${file.ds.columns[c]} changed unexpectedly. Nothing was written.`);
      }
    }
  }

  const receiptId = p.receiptId;
  const paths = outputPaths(file.path, fix, receiptId, outputDir(file.path, options.outputDir));
  const mask = maskReceipts(options.maskReceipt);
  const salt = mask ? newSalt() : "";
  const guardrails = [
    "never_delete_rows: rows in equals rows out",
    "never_edit_hands_off_fields: only the fixed column changed",
    "never_overwrite_input: output written to a new file",
  ];
  if (p.fillBlanksOnly) guardrails.push("fill_blanks_only: only blank cells were filled; no existing value changed");
  if (rules.guardrails?.report_only_on_first_run) guardrails.push("report_only_on_first_run: dry run ID matched");
  if (limit !== null) guardrails.push(`stop_if_share_of_rows_changed_over: ${pct(p.share)} within ${pct(limit)}${raised ? " (raised for this job)" : ""}`);

  const receipt: Receipt = {
    receiptId,
    kind: "sift-fix-receipt",
    version: 1,
    appliedAt: new Date().toISOString(),
    fix,
    column: p.column,
    standardForm: p.standardForm,
    input: { path: file.path, sha256: file.sha, rows: p.rows },
    output: { path: paths.output, sha256: sha256(outBytes), rows: check.rows.length },
    rowsChanged: p.changes.length,
    rowsFlagged: p.flags.length,
    shareChanged: Math.round(p.share * 10000) / 10000,
    limitUsed: limit,
    limitRaisedForThisJob: raised,
    guardrails,
    changes: p.changes.map((c) => mask
      ? {
          row: c.row, recordId: c.recordId, column: p.column, old: "", new: "", oldRaw: "", newRaw: "",
          oldHash: maskValue(salt, c.oldValue), newHash: maskValue(salt, c.newValue),
        }
      : {
          row: c.row, recordId: c.recordId, column: p.column,
          old: c.oldValue, new: c.newValue, oldRaw: c.oldRaw, newRaw: c.newRaw,
        }),
    ...(mask ? { masked: { salt } } : {}),
    flagged: p.flags,
    ...(p.params !== undefined ? { params: p.params } : {}),
    ...(p.statusRules ? { statusRules: p.statusRules } : {}),
    ...(p.fillRules ? { fillRules: p.fillRules } : {}),
    recordIdColumn: rules.row_id_field && columnIndex(file.ds, rules.row_id_field) !== -1 ? rules.row_id_field : null,
  };

  // The changes-only file: what a CRM import needs, and nothing else.
  const changesText = Papa.unparse([
    ["record_id", "field", "old", "new", "row"],
    ...safeRows(p.changes.map((c) => [c.recordId ?? "", p.column, mask ? "" : c.oldValue, c.newValue, String(c.row)])),
  ]) + "\n";
  receipt.changesFile = { path: paths.changes, sha256: sha256(changesText) };

  writeNew(paths.output, outBytes, [file.path]);
  writeNew(paths.changes, changesText, [file.path]);
  // A re-run on the same input gives the same output; keep the first receipt.
  if (!existsSync(paths.receipt)) writeNew(paths.receipt, JSON.stringify(receipt, null, 2) + "\n", [file.path]);

  return {
    status: "applied",
    receiptId,
    receiptPath: paths.receipt,
    outputPath: paths.output,
    changesPath: paths.changes,
    file: file.path,
    fix,
    rowsIn: p.rows,
    rowsOut: check.rows.length,
    rowsChanged: p.changes.length,
    rowsFlagged: p.flags.length,
    shareChanged: receipt.shareChanged,
    shareChangedPct: pct(p.share),
    limitUsed: limit,
    limitRaisedForThisJob: raised,
    filesWritten: [paths.output, paths.changes, paths.receipt],
  };
}

// --- Slice 5: undo ---------------------------------------------------------

export type UndoResult = {
  status: "undone";
  receiptId: string;
  restoredPath: string;
  rowsRestored: number;
  /** True when the restored file is byte for byte the original input. */
  matchesOriginal: boolean;
  originalSha256: string;
  restoredSha256: string;
  filesWritten: string[];
};

export function undoFix(receiptPath: string): UndoResult {
  let receipt: Receipt;
  try {
    receipt = JSON.parse(readFileSync(resolve(receiptPath), "utf8"));
  } catch {
    throw new Error(`Could not read a receipt at ${receiptPath}.`);
  }
  if (receipt.kind !== "sift-fix-receipt") throw new Error(`${receiptPath} is not a Sift receipt.`);
  if (receipt.masked) {
    throw new Error(
      `This receipt was written with values masked, so it can't undo the fix. Sift never changes the input: the original is ${receipt.input.path} (sha256 ${receipt.input.sha256}). Nothing was written.`,
    );
  }

  const fixed = loadCsvExact(receipt.output.path);
  if (fixed.sha !== receipt.output.sha256) {
    throw new Error("The fixed file has changed since Sift wrote it, so an exact undo is not possible. Nothing was written.");
  }
  const col = columnIndex(fixed.ds, receipt.column);
  if (col === -1) throw new Error(`The fixed file has no ${receipt.column} column. Nothing was written.`);
  // An added column comes off every row, header included, comma and all.
  const appended = receipt.appendedColumn
    ? fixed.spans.slice(0, fixed.ds.rows.length + 1).map((row, r) => {
        if (row.length < 2 || row.length - 1 !== col) {
          throw new Error(`Row ${r} doesn't end with the ${receipt.appendedColumn} column. Nothing was written.`);
        }
        return { start: row[row.length - 2].end, end: row[row.length - 1].end, text: "" };
      })
    : null;
  const splices = appended ?? receipt.changes.map((c) => {
    const span = fixed.spans[c.row]?.[col];
    if (!span || fixed.body.slice(span.start, span.end) !== c.newRaw) {
      throw new Error(`Row ${c.row} does not hold the value the receipt says Sift wrote. Nothing was written.`);
    }
    return { start: span.start, end: span.end, text: c.oldRaw };
  });
  const restored = Buffer.from(fixed.bom + spliceText(fixed.body, splices), "utf8");
  const restoredSha = sha256(restored);
  if (restoredSha !== receipt.input.sha256) {
    throw new Error(`Undoing this receipt would not give back the original file (sha256 ${restoredSha}, the original was ${receipt.input.sha256}). Sift never changes the input: the original is ${receipt.input.path}. Nothing was written.`);
  }
  const paths = outputPaths(receipt.input.path, receipt.fix, receipt.receiptId, dirname(receipt.output.path));
  writeNew(paths.restored, restored, [resolve(receipt.input.path), fixed.path]);
  return {
    status: "undone",
    receiptId: receipt.receiptId,
    restoredPath: paths.restored,
    rowsRestored: appended ? receipt.changes.length : splices.length,
    matchesOriginal: restoredSha === receipt.input.sha256,
    originalSha256: receipt.input.sha256,
    restoredSha256: restoredSha,
    filesWritten: [paths.restored],
  };
}
