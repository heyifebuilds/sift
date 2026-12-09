import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { normalizeMatrix, parseCsvText } from "../lib/parse";
import type { Dataset } from "../lib/types";
import { scanCsv, type CellSpan } from "./csvspans";
import { tableKind } from "./read";

// Reading a CSV exactly, and writing a new file safely. sift_prepare_import
// copies rows out of a list byte for byte, so it needs each cell's position
// in the original text. Sift only ever writes new files, never over an input
// and never through a link.

export const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
export const pct = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;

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
 * Biggest CSV Sift will load this way. The file is held several times over
 * (the bytes, the text, the parsed rows and every cell's position), about 20
 * times its size in memory. Refusing with a plain message is better than a
 * crash. The person can raise it with SIFT_MAX_FIX_MB in their MCP config if
 * the machine has the memory.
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
      "Preparing an import works on CSV files: Sift copies each row out of the list byte for byte. Save the sheet or export as CSV, then prepare that. Profile, count and match read every format.",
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
      `This file is ${mb(size)}, over the ${mb(limit)} Sift will load to prepare an import. It holds the whole file in memory several times over, so a file this size could run the machine out of memory. Nothing was read or written. Profile and count still read it (they switch to DuckDB on big files). Split it into smaller files, or, if this machine has the memory, the person can raise the limit with SIFT_MAX_FIX_MB in the MCP config.`,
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
    throw new Error("The file is not valid UTF-8, so Sift cannot copy its rows exactly. Nothing was written.");
  }
  const bom = text.charCodeAt(0) === 0xfeff ? "﻿" : "";
  const body = text.slice(bom.length);
  // Rows are copied by comma position (see csvspans), so a file split on
  // anything else would be cut in the wrong place. Refuse it plainly.
  const parsed = parseCsvText(body);
  if (parsed.delimiter !== ",") {
    const shown = parsed.delimiter === "\t" ? "tabs" : `"${parsed.delimiter}"`;
    throw new Error(
      `This file separates columns with ${shown}, not commas. Sift prepares an import only from a comma-separated file, so nothing was written. Profile, count and match still read it. Re-save it as a comma CSV first.`,
    );
  }
  const ds = normalizeMatrix(parsed.data as unknown[][]);
  const spans = scanCsv(body);
  checkSpansMatch(ds, spans);
  return { path: abs, bytes, sha: sha256(bytes), bom, body, ds, spans };
}

/**
 * The file is read one way (to judge each row) and copied another (by the
 * byte position of each cell). If the two disagree on any row or cell, say a
 * line ending mixed inside one row, the wrong text would be copied. Refuse
 * instead, and say where.
 */
export function checkSpansMatch(ds: { columns: string[]; rows: string[][] }, spans: CellSpan[][]): void {
  let last = spans.length;
  while (last > 1 && spans[last - 1].every((c) => c.value === "")) last--;
  const spanRows = last - 1;
  const refuse = (where: string) => {
    throw new Error(
      `Sift reads this file two ways, to judge each row and to copy it exactly, and the two disagree ${where}. ` +
      "That usually means mixed line endings or a stray quote. Nothing was written. Re-save the file as a plain CSV (one line ending throughout) and try again; profile, count and match still read it.",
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

