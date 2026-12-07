import { readFileSync, openSync, readSync, closeSync } from "node:fs";
import { extname } from "node:path";
import { isShownFormOf } from "./shown";
import * as XLSX from "xlsx";
import { EMPTY_FILE, decodeBytes, excelTotalFormulaNote, excelTotalFormulaRows, oneLineEnding, pickSheet, sheetNote, NOT_XLSX, excelCellsAsStored, isZip, normalizeMatrix, parseCsvText } from "../lib/parse";
import type { Dataset } from "../lib/types";

// Read a CSV from disk into the same Dataset shape the site uses, through the
// same PapaParse and normalizeMatrix path, so the site and the agent tool count
// the same rows. Read-only: nothing here writes.

export function readCsvFile(path: string): Dataset {
  let text: string;
  let encoding = "utf-8";
  try {
    const decoded = decodeBytes(readFileSync(path));
    text = decoded.text;
    encoding = decoded.encoding;
  } catch {
    throw new Error(`Could not read the file at ${path}.`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip a UTF-8 BOM
  if (text.trim() === "") throw new Error(`${path}: ${EMPTY_FILE}`);
  const result = parseCsvText(oneLineEnding(text), path.toLowerCase().endsWith(".tsv") ? "\t" : undefined);
  if ((!result.data || result.data.length === 0) && result.errors.length > 0) {
    throw new Error(`Could not parse ${path} as CSV: ${result.errors[0].message}`);
  }
  const ds = normalizeMatrix(result.data as unknown[][]);
  // Rows that don't have the header's number of cells: say so, since a stray
  // or unquoted comma shifts every value after it into the wrong column.
  const lines = (result.data as string[][]).slice(1).filter((r) => !(r.length === 1 && r[0] === ""));
  const width = (result.data[0] as string[] | undefined)?.length ?? 0;
  const long = lines.filter((r) => r.length > width).length;
  const short = lines.filter((r) => r.length < width).length;
  const ragged = long + short === 0 ? [] : [
    `${[long ? `${long} row(s) have more cells than the header` : "", short ? `${short} row(s) have fewer` : ""].filter(Boolean).join(" and ")}. ` +
    `${long ? "Extra cells are kept in added columns. " : ""}${short ? "Missing cells read as blank. " : ""}` +
    "A stray comma, or a comma inside a value with no quotes round it, shifts the values after it into the wrong columns, so check those rows in the export.",
  ];
  if (ragged.length) ds.notes = ragged;
  const also = (note: string) => { ds.notes = [note, ...(ds.notes ?? [])]; };
  if (encoding === "windows-1252") also("This file isn't UTF-8, so Sift read it as Windows-1252 (Excel's usual CSV on Windows). Fixes need UTF-8 and will refuse it.");
  if (encoding === "utf-16") also("This file is UTF-16 (Excel's \"Unicode text\"), and Sift read it as that. Fixes need UTF-8 and will refuse it.");
  if (encoding === "gb18030") also("This file is Chinese text in GBK/GB18030, not UTF-8, and Sift read it as that. Fixes need UTF-8 and will refuse it.");
  return ds;
}

/** Column index by name, or -1. Exact match first, then case-insensitive. */
export function columnIndex(ds: Dataset, name: string): number {
  const exact = ds.columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  const loose = ds.columns.findIndex((c) => c.toLowerCase() === lower);
  if (loose !== -1) return loose;
  // The cut form Sift showed for a very long name (see shown.ts).
  return ds.columns.findIndex((c) => isShownFormOf(c, name));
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

// --- Other formats ----------------------------------------------------------
// Excel, JSON and Parquet are read into the same Dataset the CSV reader makes:
// every cell as text, the first row as the header. So every check runs the same
// code and gives the same answer whatever the file format.

export type TableKind = "csv" | "excel" | "json" | "jsonl" | "parquet";

const KINDS: Record<string, TableKind> = {
  ".csv": "csv", ".tsv": "csv", ".txt": "csv",
  ".xlsx": "excel", ".xlsm": "excel", ".xls": "excel",
  ".json": "json", ".jsonl": "jsonl", ".ndjson": "jsonl",
  ".parquet": "parquet", ".pq": "parquet",
};

export const SUPPORTED_EXTENSIONS = Object.keys(KINDS);

export function tableKind(path: string): TableKind {
  const kind = KINDS[extname(path).toLowerCase()];
  if (!kind) {
    const what = extname(path) ? `${extname(path)} files` : "a file with no extension";
    throw new Error(`Sift can't read ${what}. It reads ${SUPPORTED_EXTENSIONS.join(", ")}.`);
  }
  return kind;
}

function readBytes(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch {
    throw new Error(`Could not read the file at ${path}.`);
  }
}

/** A JSON value as cell text: numbers and booleans as written, null as blank,
 * nested objects as compact JSON. */
/** A JSON number kept as the text it was written with, so 9007199254740993
 * stays itself (a double would make it ...992) and 1e21 or 12345678901234567.89
 * add up exactly. */
class JsonNumber {
  constructor(readonly text: string) {}
  toJSON(): number {
    return Number(this.text);
  }
}

const MARK = "\u0000#";
let sourceTextSupported: boolean | undefined;

/** JSON.parse, with every number kept as its source text. Node 21+ hands the
 * reviver the source; older Node gets the numbers quoted first, outside
 * strings, by a small scanner. */
export function parseJsonExact(text: string): unknown {
  if (sourceTextSupported === undefined) {
    sourceTextSupported = JSON.parse("[1]", (_k, v, ctx?: { source?: string }) => (typeof v === "number" ? ctx?.source === "1" : v))[0] === true;
  }
  if (sourceTextSupported) {
    return JSON.parse(text, (_k, v, ctx?: { source?: string }) => (typeof v === "number" && ctx?.source !== undefined ? new JsonNumber(ctx.source) : v));
  }
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[++i] ?? "";
      } else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
      if (m) {
        out += JSON.stringify(MARK + m[0]);
        i += m[0].length - 1;
        continue;
      }
    }
    out += c;
  }
  return JSON.parse(out, (_k, v) => (typeof v === "string" && v.startsWith(MARK) ? new JsonNumber(v.slice(MARK.length)) : v));
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof JsonNumber) return v.text;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return JSON.stringify(v);
}

/** Records to a Dataset: columns are every key, in the order first seen. */
export function datasetFromRecords(records: unknown[], label: string): Dataset {
  const columns: string[] = [];
  const seen = new Set<string>();
  records.forEach((r, i) => {
    if (!isPlainObject(r)) {
      throw new Error(`${label}: record ${i + 1} is not an object with named fields.`);
    }
    for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); columns.push(k); }
  });
  const rows = records.map((r) => columns.map((c) => cellText((r as Record<string, unknown>)[c])));
  return normalizeMatrix([columns, ...rows]);
}

function readJson(path: string): Dataset {
  let parsed: unknown;
  try {
    parsed = parseJsonExact(readBytes(path).toString("utf8"));
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Could not read")) throw e;
    throw new Error(`${path} is not valid JSON.`);
  }
  return datasetFromJson(parsed, path);
}

// --- JSON shapes --------------------------------------------------------------
// A JSON file holds a table in one of three shapes, at the top or anywhere
// inside: a list of records ([{"id": 1, ...}]), a list of rows of values
// ([[1, "a"], ...], from code that writes data compactly), or records keyed by
// ID ({"A1": {...}, "A2": {...}}). Sift finds it, so nobody has to know the
// layout first, and says in a note which part it read. When a file holds more
// than one table it reads none and lists them, rather than guessing.

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof JsonNumber);
const isScalar = (v: unknown) => !Array.isArray(v) && !isPlainObject(v);

type JsonTable = { at: string; rows: number; read: () => Dataset };

/** Records keyed by ID: two or more, each an object of mostly plain values,
 * sharing field names with the first. A settings object of sub-objects is not one. */
function keyedRecords(o: Record<string, unknown>): boolean {
  const values = Object.values(o);
  if (values.length < 2 || !values.every(isPlainObject)) return false;
  const first = new Set(Object.keys(values[0] as object));
  return values.every((v) => {
    const entries = Object.entries(v as Record<string, unknown>);
    const plain = entries.filter(([, x]) => isScalar(x)).length;
    return entries.length > 0 && plain * 2 >= entries.length && entries.some(([k]) => first.has(k));
  });
}

function tableAt(value: unknown, at: string, label: string): JsonTable | null {
  const where = at ? `${label} at ${at}` : label;
  if (Array.isArray(value) && value.length > 0) {
    if (value.every(isPlainObject)) return { at, rows: value.length, read: () => datasetFromRecords(value, where) };
    if (value.every(Array.isArray)) return { at, rows: value.length, read: () => datasetFromRows(value as unknown[][], where) };
    return null;
  }
  if (isPlainObject(value) && keyedRecords(value)) {
    return { at, rows: Object.keys(value).length, read: () => datasetFromKeyed(value, where) };
  }
  return null;
}

function findJsonTables(value: unknown, at: string, label: string, depth: number, out: JsonTable[]): void {
  const here = tableAt(value, at, label);
  if (here) { out.push(here); return; }
  if (!isPlainObject(value) || depth >= 6) return;
  for (const [k, v] of Object.entries(value)) {
    findJsonTables(v, at ? `${at}.${k}` : k, label, depth + 1, out);
  }
}

/** The one table a parsed JSON value holds, read into a Dataset. */
export function datasetFromJson(parsed: unknown, label: string): Dataset {
  // An empty list is an empty table, and a list that mixes records with other
  // values gets the message that names the first one that isn't a record.
  if (Array.isArray(parsed) && !tableAt(parsed, "", label)) return datasetFromRecords(parsed, label);
  const tables: JsonTable[] = [];
  findJsonTables(parsed, "", label, 0, tables);
  if (tables.length === 0) {
    throw new Error(
      `${label} holds no table Sift can read. It reads a list of records like [{"id": 1, ...}, ...], ` +
      `a list of rows like [[1, "a"], ...], or records keyed by ID like {"A1": {...}, "A2": {...}}, at the top or inside the file.`,
    );
  }
  if (tables.length > 1) {
    const list = tables.map((t) => `${t.at} (${t.rows} ${t.rows === 1 ? "row" : "rows"})`).join(", ");
    throw new Error(`${label} holds ${tables.length} tables: ${list}. Sift reads one table per file, so it read none. Save the one you want as its own file and run again. Nothing was returned.`);
  }
  const [table] = tables;
  const ds = table.read();
  if (table.at) ds.notes = [`Sift read the table at ${table.at} in this file, ${table.rows} rows. It is the only table in the file.`, ...(ds.notes ?? [])];
  return ds;
}

/** Rows of values to a Dataset. The first row is the column names when every
 * cell in it is distinct, non-empty text, as a spreadsheet export writes it.
 * Otherwise the columns are named by position: column_1 is each row's first value. */
export function datasetFromRows(rows: unknown[][], label: string): Dataset {
  const first = rows[0];
  const names = first.map((c) => (typeof c === "string" ? c.trim() : ""));
  const header = rows.length > 1 && first.length > 0 && names.every((n) => n !== "")
    && new Set(names.map((n) => n.toLowerCase())).size === names.length;
  const body = header ? rows.slice(1) : rows;
  const width = body.reduce((w, r) => Math.max(w, r.length), header ? first.length : 0);
  const columns = header
    ? [...names, ...Array.from({ length: width - names.length }, (_, i) => `column_${names.length + i + 1}`)]
    : Array.from({ length: width }, (_, i) => `column_${i + 1}`);
  const ds = normalizeMatrix([columns, ...body.map((r) => r.map(cellText))]);
  const note = header
    ? `${label}: each row is a list of values, and the first row named the columns.`
    : `${label}: each row is a list of values with no names, so the columns are named by position: column_1 is each row's first value, column_${width} its last.`;
  ds.notes = [note, ...(ds.notes ?? [])];
  return ds;
}

/** Records keyed by ID to a Dataset, with the key as the first column so no ID is lost. */
export function datasetFromKeyed(o: Record<string, unknown>, label: string): Dataset {
  const fields = new Set<string>();
  for (const v of Object.values(o)) for (const k of Object.keys(v as object)) fields.add(k);
  let keyName = "key";
  for (let n = 2; fields.has(keyName); n++) keyName = `key_${n}`;
  const records = Object.entries(o).map(([k, v]) => ({ [keyName]: k, ...(v as Record<string, unknown>) }));
  const ds = datasetFromRecords(records, label);
  ds.notes = [`${label}: the records are keyed by ID, so the key is in a column called ${keyName}.`, ...(ds.notes ?? [])];
  return ds;
}

function readJsonLines(path: string): Dataset {
  const lines = readBytes(path).toString("utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
  const records = lines.map((l, i) => {
    try {
      return parseJsonExact(l);
    } catch {
      throw new Error(`${path}: line ${i + 1} is not valid JSON.`);
    }
  });
  // Each line a record, or each line a row of values.
  if (records.length > 0 && records.every(Array.isArray)) return datasetFromRows(records as unknown[][], path);
  return datasetFromRecords(records, path);
}

/** What a CSV's bytes hold, read in 1 MB chunks so a large file isn't loaded
 * whole: empty (nothing but spaces), valid UTF-8, or not UTF-8. */
export function csvBytesKind(path: string): "empty" | "utf-8" | "other" {
  const fd = openSync(path, "r");
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const buf = Buffer.alloc(1 << 20);
    let blank = true;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      let text: string;
      try {
        text = decoder.decode(buf.subarray(0, n), { stream: true });
      } catch {
        return "other";
      }
      if (blank && text.replace(/^\uFEFF/, "").trim() !== "") blank = false;
    }
    try {
      decoder.decode();
    } catch {
      return "other";
    }
    return blank ? "empty" : "utf-8";
  } finally {
    closeSync(fd);
  }
}

function readExcel(path: string): Dataset {
  const bytes = readBytes(path);
  if (path.toLowerCase().endsWith(".xlsx") && !isZip(bytes)) throw new Error(`${path} ${NOT_XLSX}`);
  const book = XLSX.read(bytes, { type: "buffer", cellNF: true });
  const pick = pickSheet(book);
  const sheet = book.Sheets[pick.name];
  if (!sheet) throw new Error(`${path} has no sheets.`);
  excelCellsAsStored(XLSX, sheet, Boolean(book.Workbook?.WBProps?.date1904));
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "" });
  const ds = normalizeMatrix(matrix);
  const notes = [sheetNote(pick), excelTotalFormulaNote(excelTotalFormulaRows(XLSX, sheet))].filter(Boolean);
  if (notes.length) ds.notes = notes;
  return ds;
}

/** Read any supported file except Parquet, which needs DuckDB (see readTable). */
/**
 * A first row that holds an email address or a phone number is a record, not
 * a header row. Its cells would go to the agent as column names, so the file
 * is refused before anything is returned.
 */
export function checkHeader(columns: string[], label: string): void {
  const n = columns.filter((c) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.trim()) || (/^[\d\s()+.-]+$/.test(c.trim()) && c.replace(/\D/g, "").length >= 9)).length;
  if (n > 0) {
    throw new Error(`${label}: the first row looks like a record, not column names (${n} of its ${columns.length} cells ${n === 1 ? "is" : "are"} an email address or phone number). Add a header row and run again. Nothing was returned.`);
  }
}

export function readTableSync(path: string): Dataset {
  const ds = readAnySync(path);
  checkHeader(ds.columns, path);
  return ds;
}

function readAnySync(path: string): Dataset {
  switch (tableKind(path)) {
    case "csv": return readCsvFile(path);
    case "excel": return readExcel(path);
    case "json": return readJson(path);
    case "jsonl": return readJsonLines(path);
    case "parquet":
      throw new Error("Internal: Parquet files are read with readTable.");
  }
}

/** Read any supported file, Parquet included. */
export async function readTable(path: string): Promise<Dataset> {
  if (tableKind(path) === "parquet") {
    const { readParquetDataset } = await import("./duck");
    return readParquetDataset(path);
  }
  return readTableSync(path);
}
