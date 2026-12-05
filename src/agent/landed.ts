import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Receipt } from "./fix";
import { maskValue } from "./output";
import { readCsvFile, requireColumn } from "./read";

// Fix mode: did the changes land? Given a receipt and a fresh export from the
// tool after its import, find each changed record by its ID (rows may come
// back in any order, columns may move) and say whether it now holds the new
// value. Read-only: writes nothing.

export type LandedResult = {
  receiptId: string;
  export: string;
  column: string;
  checked: number;
  landed: number;
  /** The record still holds the value from before the fix: the import missed it. */
  stillOld: number;
  /** The record holds neither the old nor the new value: someone changed it since. */
  changedSince: number;
  /** The record isn't in the export at all. */
  notFound: number;
  allLanded: boolean;
  /** Records that didn't land, by row and record ID, with why. Capped at 50. */
  notLanded: Array<{ row: number; recordId: string; reason: string }>;
  notLandedTruncated: boolean;
  /** Records that landed, by row and record ID. Capped at 50. */
  landedRows: Array<{ row: number; recordId: string }>;
  landedRowsTruncated: boolean;
  filesWritten: [];
};

export function checkLanded(receiptPath: string, exportPath: string, options: { recordIdColumn?: string } = {}): LandedResult {
  let receipt: Receipt;
  try {
    receipt = JSON.parse(readFileSync(resolve(receiptPath), "utf8"));
  } catch {
    throw new Error(`Could not read a receipt at ${receiptPath}.`);
  }
  if (receipt.kind !== "sift-fix-receipt") throw new Error(`${receiptPath} is not a Sift receipt.`);
  const idName = options.recordIdColumn ?? receipt.recordIdColumn ?? null;
  if (!idName || receipt.changes.some((c) => !c.recordId)) {
    throw new Error(
      "Checking a re-export needs a record ID on every change, so each record can be found again in any order. " +
      "This receipt has none: set row_id_field in the rules file and apply the fix again.",
    );
  }
  const ds = readCsvFile(resolve(exportPath));
  const idCol = requireColumn(ds, idName, "The export");
  const col = requireColumn(ds, receipt.column, "The export");
  const values = new Map<string, Set<string>>();
  for (const r of ds.rows) {
    const id = (r[idCol] ?? "").trim();
    if (id === "") continue;
    const raw = (r[col] ?? "").trim();
    const v = receipt.masked ? maskValue(receipt.masked.salt, raw) : raw;
    const set = values.get(id);
    if (set) set.add(v);
    else values.set(id, new Set([v]));
  }

  let landed = 0, stillOld = 0, changedSince = 0, notFound = 0;
  const notLanded: LandedResult["notLanded"] = [];
  const landedRows: LandedResult["landedRows"] = [];
  for (const c of receipt.changes) {
    const id = c.recordId!.trim();
    const seen = values.get(id);
    const miss = (reason: string) => notLanded.push({ row: c.row, recordId: id, reason });
    if (!seen) {
      notFound++;
      miss("record not in the export");
    } else if (seen.size === 1 && seen.has(receipt.masked ? c.newHash! : c.new.trim())) {
      landed++;
      landedRows.push({ row: c.row, recordId: id });
    } else if (seen.size === 1 && seen.has(receipt.masked ? c.oldHash! : c.old.trim())) {
      stillOld++;
      miss("still shows the old value");
    } else {
      changedSince++;
      miss("shows a different value from both the old and the new");
    }
  }
  return {
    receiptId: receipt.receiptId,
    export: resolve(exportPath),
    column: receipt.column,
    checked: receipt.changes.length,
    landed, stillOld, changedSince, notFound,
    allLanded: landed === receipt.changes.length,
    notLanded: notLanded.slice(0, 50),
    notLandedTruncated: notLanded.length > 50,
    landedRows: landedRows.slice(0, 50),
    landedRowsTruncated: landedRows.length > 50,
    filesWritten: [],
  };
}
