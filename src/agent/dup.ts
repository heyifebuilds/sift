import { existsSync } from "node:fs";
import Papa from "papaparse";
import { safeRows } from "../lib/formula";
import { isBlank } from "../lib/normalize";
import { normalizeMatrix } from "../lib/parse";
import { encodeCell, spliceText } from "./csvspans";
import {
  guardrailMessage, loadCsvExact, outputPaths, pct, sha256, writeNew,
  type ApplyOptions, type ApplyResult, type Loaded, type Receipt,
} from "./fix";
import { outputDir } from "./output";
import { columnIndex, requireColumn } from "./read";
import type { Rules } from "./types";

// Mark duplicates, never merge or delete them. A new last column,
// sift_duplicate_of, holds the record ID of the first row with the same match
// value. Every row gets the column, so a CRM import sees even rows, but only
// the duplicates count as changed. Undo takes the column off again, byte for
// byte. The match fields and normalising come from the rules file.

export const DUP_COLUMN = "sift_duplicate_of";

type DupPlan = {
  matchOn: string[];
  normalise: Array<"trim" | "lowercase">;
  /** 0-based data row to the record ID of its first copy. */
  marks: Map<number, string>;
  firstCopies: number;
  rows: number;
  share: number;
  limit: number | null;
  idName: string;
};

function planDuplicates(file: Loaded, rules: Rules): DupPlan {
  const ds = file.ds;
  if (columnIndex(ds, DUP_COLUMN) !== -1) {
    throw new Error(`The file already has a ${DUP_COLUMN} column, so its duplicates have been marked. Nothing was changed.`);
  }
  const idName = rules.row_id_field;
  if (!idName) throw new Error("Marking duplicates needs row_id_field in the rules file, to name each first copy.");
  const idCol = requireColumn(ds, idName, "The file");
  const matchOn = rules.duplicates?.match_on ?? [];
  if (matchOn.length === 0) throw new Error("The rules file's duplicates.match_on must name the fields that make rows duplicates.");
  const cols = matchOn.map((f) => requireColumn(ds, f, "The file"));
  const normalise = rules.duplicates?.normalise ?? [];
  const norm = (v: string) => normalise.reduce((x, s) => (s === "trim" ? x.trim() : x.toLowerCase()), v);
  if (file.spans.length < ds.rows.length + 1) {
    throw new Error("Sift could not line the file's cells up with its rows (is it comma-separated?). Nothing was changed.");
  }
  const first = new Map<string, string>();
  const marks = new Map<number, string>();
  const firsts = new Set<string>();
  ds.rows.forEach((r, i) => {
    const parts = cols.map((c) => r[c] ?? "");
    if (parts.some((p) => isBlank(p))) return;
    const k = parts.map(norm).join("\u0000");
    const seen = first.get(k);
    if (seen === undefined) first.set(k, r[idCol] ?? "");
    else {
      marks.set(i, seen);
      firsts.add(seen);
    }
  });
  const rows = ds.rows.length;
  return {
    matchOn, normalise, marks, firstCopies: firsts.size, rows,
    share: rows === 0 ? 0 : marks.size / rows,
    limit: rules.guardrails?.stop_if_share_of_rows_changed_over ?? null,
    idName,
  };
}

const dryId = (file: Loaded, rules: Rules, marks: Map<number, string>) =>
  `dry_${sha256(`dry-run\nmark_duplicates\n${file.sha}\n${JSON.stringify(rules.duplicates ?? {})}\n${[...marks].map(([r, k]) => `${r}:${k}`).join("\n")}\nlimit=${rules.guardrails?.stop_if_share_of_rows_changed_over ?? null}`).slice(0, 16)}`;

export type DupDryRunResult = {
  status: "dry_run";
  dryRunId: string;
  file: string;
  fix: "mark_duplicates";
  column: string;
  matchOn: string[];
  normalise: string[];
  rowsIn: number;
  wouldMark: number;
  /** Distinct first copies the marked rows point to. */
  firstCopies: number;
  shareChanged: number;
  shareChangedPct: string;
  guardrail: { limit: number | null; wouldStop: boolean; message: string | null };
  filesWritten: [];
};

export function dryRunDuplicates(path: string, rules: Rules = {}): DupDryRunResult {
  const file = loadCsvExact(path);
  const p = planDuplicates(file, rules);
  const wouldStop = p.limit !== null && p.share > p.limit;
  return {
    status: "dry_run",
    dryRunId: dryId(file, rules, p.marks),
    file: file.path,
    fix: "mark_duplicates",
    column: DUP_COLUMN,
    matchOn: p.matchOn,
    normalise: p.normalise,
    rowsIn: p.rows,
    wouldMark: p.marks.size,
    firstCopies: p.firstCopies,
    shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share),
    guardrail: { limit: p.limit, wouldStop, message: wouldStop ? guardrailMessage(p.share, p.limit!) : null },
    filesWritten: [],
  };
}

export function applyDuplicates(path: string, rules: Rules = {}, options: ApplyOptions = {}): ApplyResult {
  const file = loadCsvExact(path);
  const p = planDuplicates(file, rules);
  const stopped = (reason: string): ApplyResult => ({
    status: "stopped", reason, file: file.path, fix: "mark_duplicates", rowsIn: p.rows,
    wouldChange: p.marks.size, shareChanged: Math.round(p.share * 10000) / 10000,
    shareChangedPct: pct(p.share), limit: p.limit, filesWritten: [],
  });
  // The first run is report only, always, as for every other fix.
  if (!options.dryRunId) return stopped("The first run is report only. Run the dry run first, then apply with its dryRunId.");
  if (options.dryRunId !== dryId(file, rules, p.marks)) {
    return stopped("That dryRunId does not match this file and these rules. Run the dry run again.");
  }
  let limit = p.limit;
  let raised = false;
  if (options.maxShareChanged !== undefined) {
    raised = limit === null || options.maxShareChanged > limit;
    limit = options.maxShareChanged;
  }
  if (limit !== null && p.share > limit) return stopped(guardrailMessage(p.share, limit));

  // Add the column at the end of the header and of every data row.
  const splices = file.spans.slice(0, p.rows + 1).map((row, r) => {
    const end = row[row.length - 1].end;
    const text = r === 0 ? `,${encodeCell(DUP_COLUMN)}` : `,${p.marks.has(r - 1) ? encodeCell(p.marks.get(r - 1)!) : ""}`;
    return { start: end, end, text };
  });
  const newBody = spliceText(file.body, splices);
  const outBytes = Buffer.from(file.bom + newBody, "utf8");

  // Check before writing: same rows, every old cell unchanged, the new column right.
  const check = normalizeMatrix(Papa.parse<string[]>(newBody, { skipEmptyLines: false }).data as unknown[][]);
  if (check.rows.length !== p.rows) throw new Error("Internal check failed: row count changed. Nothing was written.");
  const n = file.ds.columns.length;
  if (check.columns.length !== n + 1 || check.columns[n] !== DUP_COLUMN) {
    throw new Error("Internal check failed: the new column isn't last. Nothing was written.");
  }
  for (let r = 0; r < p.rows; r++) {
    for (let c = 0; c < n; c++) {
      if ((check.rows[r][c] ?? "") !== (file.ds.rows[r][c] ?? "")) {
        throw new Error(`Internal check failed: row ${r + 1} column ${file.ds.columns[c]} changed. Nothing was written.`);
      }
    }
    if ((check.rows[r][n] ?? "") !== (p.marks.get(r) ?? "")) {
      throw new Error(`Internal check failed: row ${r + 1}'s ${DUP_COLUMN} is wrong. Nothing was written.`);
    }
  }

  const receiptId = `rcpt_${sha256(`receipt\nmark_duplicates\n${file.sha}\n${JSON.stringify(rules.duplicates ?? {})}`).slice(0, 16)}`;
  const paths = outputPaths(file.path, "mark_duplicates", receiptId, outputDir(file.path, options.outputDir));
  const idCol = columnIndex(file.ds, p.idName);
  const changes = [...p.marks.entries()].map(([r, firstId]) => ({
    row: r + 1, recordId: file.ds.rows[r][idCol] ?? null, column: DUP_COLUMN,
    old: "", new: firstId, oldRaw: "", newRaw: encodeCell(firstId),
  }));
  const changesText = Papa.unparse([
    ["record_id", "field", "old", "new", "row"],
    ...safeRows(changes.map((c) => [c.recordId ?? "", DUP_COLUMN, "", c.new, String(c.row)])),
  ]) + "\n";
  const receipt: Receipt = {
    receiptId,
    kind: "sift-fix-receipt",
    version: 1,
    appliedAt: new Date().toISOString(),
    fix: "mark_duplicates",
    column: DUP_COLUMN,
    standardForm: `mark rows whose ${p.matchOn.join(" + ")} repeats${p.normalise.length ? ` (${p.normalise.join(", ")})` : ""}`,
    input: { path: file.path, sha256: file.sha, rows: p.rows },
    output: { path: paths.output, sha256: sha256(outBytes), rows: check.rows.length },
    rowsChanged: p.marks.size,
    rowsFlagged: 0,
    shareChanged: Math.round(p.share * 10000) / 10000,
    limitUsed: limit,
    limitRaisedForThisJob: raised,
    guardrails: [
      "never_delete_rows: rows in equals rows out",
      "never_merge: duplicates are marked, not merged",
      `added_column: ${DUP_COLUMN}, last; every other cell unchanged`,
      "never_overwrite_input: output written to a new file",
    ],
    changes,
    flagged: [],
    appendedColumn: DUP_COLUMN,
    recordIdColumn: p.idName,
    changesFile: { path: paths.changes, sha256: sha256(changesText) },
  };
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
    fix: "mark_duplicates",
    rowsIn: p.rows,
    rowsOut: check.rows.length,
    rowsChanged: p.marks.size,
    rowsFlagged: 0,
    shareChanged: receipt.shareChanged,
    shareChangedPct: pct(p.share),
    limitUsed: limit,
    limitRaisedForThisJob: raised,
    filesWritten: [paths.output, paths.changes, paths.receipt],
  };
}
