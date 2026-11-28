import { readFileSync } from "node:fs";
import Papa from "papaparse";
import { normalizeMatrix } from "../lib/parse";
import type { Dataset } from "../lib/types";

// Read a CSV from disk into the same Dataset shape the site uses, through the
// same PapaParse and normalizeMatrix path, so the site and the agent tool count
// the same rows. Read-only: nothing here writes.

export function readCsvFile(path: string): Dataset {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`Could not read the file at ${path}.`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip a UTF-8 BOM
  const result = Papa.parse<string[]>(text, { skipEmptyLines: false });
  if ((!result.data || result.data.length === 0) && result.errors.length > 0) {
    throw new Error(`Could not parse ${path} as CSV: ${result.errors[0].message}`);
  }
  return normalizeMatrix(result.data as unknown[][]);
}

/** Column index by name, or -1. Exact match first, then case-insensitive. */
export function columnIndex(ds: Dataset, name: string): number {
  const exact = ds.columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  return ds.columns.findIndex((c) => c.toLowerCase() === lower);
}

export function columnValues(ds: Dataset, index: number): string[] {
  return ds.rows.map((r) => r[index] ?? "");
}

/** Column index by name, or throw a plain message naming the real columns. */
export function requireColumn(ds: Dataset, name: string, fileLabel = "The file"): number {
  const idx = columnIndex(ds, name);
  if (idx === -1) {
    throw new Error(`${fileLabel} has no column called ${name}. Columns are: ${ds.columns.join(", ")}.`);
  }
  return idx;
}
