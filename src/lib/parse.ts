import Papa from "papaparse";
import type { Dataset } from "./types";
import type * as XLSXModule from "xlsx";

/** Excel number cells are read as the value stored, never as the text a
 * format shows. A date cell's display follows the workbook's locale (often US
 * m/d/yy), which a day-first reader would turn round, so it is written as ISO
 * (11 March is never 3 November; a time of day is kept, so a date fix still
 * flags it). Any other number is written in full: a cell formatted "0.00" that
 * holds 12.345 is 12.345, not 12.35, so a sum is the sum of what is stored.
 * Needs cellNF: true. */
/** The sheet Sift reads: the first one Excel shows. A hidden first sheet (an
 * old draft, a lookup) is skipped. Returns its name and the sheets not read. */
export function pickSheet(wb: XLSXModule.WorkBook): { name: string; skipped: string[]; hidden: string[] } {
  const meta = wb.Workbook?.Sheets ?? [];
  const isHidden = (i: number) => (meta[i]?.Hidden ?? 0) !== 0;
  const first = wb.SheetNames.findIndex((_, i) => !isHidden(i));
  const idx = first === -1 ? 0 : first;
  return {
    name: wb.SheetNames[idx],
    skipped: wb.SheetNames.filter((_, i) => i !== idx && !isHidden(i)),
    hidden: wb.SheetNames.filter((_, i) => i !== idx && isHidden(i)),
  };
}

/** What a note says about the sheets Sift did not read, or "" for one sheet. */
export function sheetNote(pick: { name: string; skipped: string[]; hidden: string[] }): string {
  const parts: string[] = [];
  if (pick.skipped.length) parts.push(`not read: ${pick.skipped.map((n) => `"${n}"`).join(", ")}`);
  if (pick.hidden.length) parts.push(`hidden, not read: ${pick.hidden.map((n) => `"${n}"`).join(", ")}`);
  if (!parts.length) return "";
  return `This workbook has more than one sheet. Sift read "${pick.name}" (the first one Excel shows); ${parts.join("; ")}. To use another, move it to the front in Excel or save it as its own file.`;
}

export function excelCellsAsStored(XLSX: typeof XLSXModule, sheet: XLSXModule.WorkSheet, date1904 = false): void {
  for (const [ref, cell] of Object.entries(sheet)) {
    if (ref.startsWith("!") || !cell) continue;
    // An error cell (#DIV/0!, #N/A, #REF!) keeps its error text: it is not a
    // blank, and turning it into one would hide a broken formula.
    if (cell.t === "e") {
      const text = typeof cell.w === "string" && cell.w !== "" ? cell.w : XLSX.SSF.format("General", cell.v as number);
      cell.t = "s";
      cell.v = text;
      cell.w = text;
      continue;
    }
    if (cell.t !== "n" || typeof cell.v !== "number") continue;
    const fmt = typeof cell.z === "string" ? cell.z : XLSX.SSF.get_table()[(cell as { z?: number }).z as number];
    if (fmt && XLSX.SSF.is_date(fmt)) {
      const hasTime = Math.abs(cell.v - Math.floor(cell.v)) > 1e-9;
      // Workbooks made on old Macs count days from 1904, not 1900: without
      // this, every date would be 4 years and a day early.
      cell.w = XLSX.SSF.format(hasTime ? "yyyy-mm-dd hh:mm:ss" : "yyyy-mm-dd", cell.v, { date1904 });
    } else {
      // Excel keeps 15 significant digits; this drops float noise like
      // 0.30000000000000004 without rounding anything Excel stored.
      const stored = String(Number(cell.v.toPrecision(15)));
      // A display that only pads or punctuates the stored value (000417 for
      // 417, £1,234.50 for 1234.5) loses nothing and keeps what the person
      // sees, such as an ID's leading zeros. A display that rounds (12.35 for
      // 12.345) or rescales (25% for 0.25) is not the value, so the stored
      // value is used.
      const shown = typeof cell.w === "string" ? cell.w.trim() : "";
      const bare = shown.replace(/^[£$€¥]|[£$€¥]$/g, "").replace(/,/g, "");
      const lossless = /^-?\d+(\.\d+)?$/.test(bare) && Number(bare) === Number(stored);
      cell.w = lossless ? shown : stored;
    }
  }
}

/** An .xlsx file is a zip, so it starts with "PK". Anything else named .xlsx
 * is not a workbook, and reading it anyway would invent a sheet. */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/** Text from a file's bytes. UTF-8 when the bytes are valid UTF-8; otherwise
 * Windows-1252, which is what Excel on Windows writes for "CSV" and which
 * covers Latin-1. Decoding non-UTF-8 bytes as UTF-8 would silently turn every
 * accent into a replacement character. */
/** Chinese text saved by Excel on a Chinese Windows (GBK / GB18030). Chosen
 * only when the bytes decode cleanly as GB18030 and turn into mostly Chinese
 * characters; a Latin file with accents almost never does (an accented letter
 * is followed by plain text, which GB18030 rejects). */
function looksGb18030(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  // GBK lets the second byte of a character be a plain letter, so "é" + "n"
  // in a Latin file also decodes. Real Chinese text almost always uses two
  // high bytes per character; Latin accents are followed by plain letters.
  let pairs = 0;
  let highPairs = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 0x81) continue;
    const next = bytes[i + 1] ?? 0;
    if (next >= 0x30 && next <= 0x39) {
      i += 3; // a four-byte GB18030 sequence
      continue;
    }
    pairs++;
    if (next >= 0xa1) highPairs++;
    i++;
  }
  if (pairs < 2 || highPairs / pairs < 0.9) return null;
  const nonAscii = [...text].filter((c) => c.charCodeAt(0) > 0x7f);
  const cjk = nonAscii.filter((c) => /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/.test(c)).length;
  return nonAscii.length > 0 && cjk / nonAscii.length >= 0.8 ? text : null;
}

export function decodeBytes(bytes: Uint8Array): { text: string; encoding: "utf-8" | "windows-1252" | "utf-16" | "gb18030" } {
  // "Unicode text" from Excel is UTF-16 with a byte-order mark.
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "utf-16" };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = new Uint8Array(bytes.length - (bytes.length % 2));
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      swapped[i] = bytes[i + 1];
      swapped[i + 1] = bytes[i];
    }
    return { text: new TextDecoder("utf-16le").decode(swapped), encoding: "utf-16" };
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    const gb = looksGb18030(bytes);
    if (gb !== null) return { text: gb, encoding: "gb18030" };
    return { text: decodeWindows1252(bytes), encoding: "windows-1252" };
  }
}

// Windows-1252 is Latin-1 except 0x80 to 0x9F, which hold the euro sign,
// curly quotes, dashes and a few letters. Decoded by hand so every runtime
// agrees (Node's TextDecoder treats this label as plain Latin-1). Unassigned
// bytes (0x81, 0x8D, 0x8F, 0x90, 0x9D) map to the same code point.
const CP1252_HIGH = "\u20AC\u0081\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u008D\u017D\u008F\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u009D\u017E\u0178";

function decodeWindows1252(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    const chunk = bytes.subarray(i, i + 8192);
    const codes = new Array<number>(chunk.length);
    for (let j = 0; j < chunk.length; j++) {
      const b = chunk[j];
      codes[j] = b >= 0x80 && b < 0xa0 ? CP1252_HIGH.charCodeAt(b - 0x80) : b;
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

export const WINDOWS_1252_NOTE =
  "This file isn't UTF-8, so Sift read it as Windows-1252 (Excel's usual CSV on Windows). Check a few accented names look right. Exports are UTF-8.";

/** Two columns with the same name are easy to mix up: a fix, a mapping or a
 * count can quietly use one and not the other. Say so. */
export function duplicateHeaderNote(columns: string[]): string {
  const seen = new Map<string, number>();
  for (const c of columns) {
    const k = c.trim().toLowerCase();
    if (k !== "") seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const dups = columns.filter((c, i) => (seen.get(c.trim().toLowerCase()) ?? 0) > 1 && columns.findIndex((x) => x.trim().toLowerCase() === c.trim().toLowerCase()) === i);
  if (dups.length === 0) return "";
  return `More than one column is called ${dups.map((d) => `“${d}”`).join(", ")}. Fixes, mapping and counts can mix them up, so rename one in the source file before you rely on the result.`;
}

/** A cell that labels a totals row: "TOTAL", "Total:", "Grand total",
 * "Subtotal", "Totals". */
export const TOTAL_LABEL = /^(grand\s+|sub\s*-?\s*)?totals?\s*:?$/i;
export const TOTAL_LABEL_SQL = "^(?i)(grand\\s+|sub\\s*-?\\s*)?totals?\\s*:?$";

/** Data rows (1 = first after the header) with a cell that labels a total. */
export function totalsRows(rows: string[][]): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => {
    if (r.some((c) => TOTAL_LABEL.test((c ?? "").trim()))) out.push(i + 1);
  });
  return out;
}

export function totalsNote(rows: number[]): string {
  if (rows.length === 0) return "";
  const shown = rows.slice(0, 5).join(", ") + (rows.length > 5 ? ", ..." : "");
  return `${rows.length === 1 ? "Row" : "Rows"} ${shown} ${rows.length === 1 ? "looks like a totals row" : "look like totals rows"} (a cell says Total). A sum or count over the whole file includes ${rows.length === 1 ? "it" : "them"}, so totals would be counted twice. Leave ${rows.length === 1 ? "it" : "them"} out with a where condition, or remove ${rows.length === 1 ? "it" : "them"} from a copy.`;
}

/** Excel rows holding a formula that adds up other rows (=SUM, =SUBTOTAL). */
export function excelTotalFormulaRows(XLSX: typeof XLSXModule, sheet: XLSXModule.WorkSheet): number[] {
  const rows = new Set<number>();
  for (const [ref, cell] of Object.entries(sheet)) {
    if (ref.startsWith("!") || !cell || typeof cell.f !== "string") continue;
    if (/\b(SUM|SUBTOTAL|AGGREGATE)\s*\(/i.test(cell.f)) rows.add(XLSX.utils.decode_cell(ref).r);
  }
  return [...rows].sort((a, b) => a - b);
}

export function excelTotalFormulaNote(sheetRows: number[]): string {
  if (sheetRows.length === 0) return "";
  // Sheet row r (0-based, header on row 0) is data row r.
  const shown = sheetRows.slice(0, 5).map((r) => r).join(", ") + (sheetRows.length > 5 ? ", ..." : "");
  return `Data ${sheetRows.length === 1 ? "row" : "rows"} ${shown} ${sheetRows.length === 1 ? "holds" : "hold"} an Excel formula that adds up other rows (=SUM or =SUBTOTAL). A sum over the file would count those rows twice.`;
}

export const NOT_XLSX = "is not a readable Excel file (an .xlsx file is a zip, and this one isn't). Save it again from Excel, or as a CSV.";
export const EMPTY_FILE = "That file is empty: it has no header and no rows.";

// Turn an imported file into a Dataset. CSV/TSV go through PapaParse; .xlsx /
// .xls go through SheetJS. Both run entirely in the browser — the File is read
// locally and never uploaded.

export type ParseOutcome =
  | { ok: true; dataset: Dataset; note?: string }
  | { ok: false; error: string };

const MAX_PREVIEW_BYTES = 150 * 1024 * 1024; // 150MB; parsing runs in a worker

export function normalizeMatrix(matrix: unknown[][]): Dataset {
  // Drop trailing fully-undefined columns and stringify every cell.
  const rows = matrix.map((r) => r.map((c) => (c == null ? "" : String(c))));
  if (rows.length === 0) return { columns: [], rows: [] };

  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const padded = rows.map((r) => {
    const copy = r.slice();
    while (copy.length < width) copy.push("");
    return copy;
  });

  const [header, ...body] = padded;
  // A trailing newline (or trailing blank lines) yields phantom all-empty rows
  // that would inflate the row count ("18 rows" shown as 19). Those carry no
  // data, so drop them here. Interior empty rows are kept on purpose, so the
  // "remove empty rows" fix can surface and remove them audit-first.
  while (body.length > 0 && body[body.length - 1].every((c) => c === "")) {
    body.pop();
  }
  // Header whitespace is never meaningful and breaks name-based matching (e.g.
  // recipe replay), so normalise it up front.
  const columns = header.map((h, i) => {
    const t = h.replace(/\s+/g, " ").trim();
    return t === "" ? `Column ${i + 1}` : t;
  });
  return { columns, rows: body };
}

// Separators PapaParse does not try on its own. Chinese and Japanese locale
// exports often use full-width punctuation, and a file split on one of these
// used to load as a single column with "no problems", which reads as clean.
const WIDE_DELIMITERS = ["，", "；", "、"];
const GUESS = [",", "\t", "|", ";", "，", "；", Papa.RECORD_SEP, Papa.UNIT_SEP];

/** The separator a single-column parse missed, if one splits the first lines
 * into the same number (2+) of fields. Quoted cells are ignored for counting. */
function consistentDelimiter(text: string): string | null {
  const lines = text
    .split(/\r\n|\n|\r/)
    .filter((l) => l.trim() !== "")
    .slice(0, 50)
    .map((l) => l.replace(/"[^"]*"/g, ""));
  if (lines.length < 2) return null;
  for (const d of [",", ";", "\t", "|", ...WIDE_DELIMITERS]) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const header = counts[0];
    if (header < 1) continue;
    const same = counts.filter((c) => c === header).length;
    if (same / counts.length >= 0.9) return d;
  }
  return null;
}

export type CsvParse = { data: string[][]; delimiter: string; errors: Papa.ParseError[] };

/** Parse CSV text with separator detection, shared by the site and the agent
 * tool so both read a file into the same columns. */
export function parseCsvText(text: string, delimiter?: string): CsvParse {
  if (delimiter) {
    const forced = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter });
    return { data: forced.data as string[][], delimiter, errors: forced.errors };
  }
  let result = Papa.parse<string[]>(text, { skipEmptyLines: false, delimitersToGuess: GUESS });
  const rows = (result.data as string[][]).filter((r) => !(r.length === 1 && r[0] === ""));
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  // Papa's guess can pick a separator that only appears inside quoted cells
  // (commas in "Smith, Jo" in a semicolon file), giving ragged rows. When rows
  // disagree with the header, a separator that splits every line the same
  // way, ignoring quoted text, wins.
  const ragged = rows.length > 1 && rows.filter((r) => r.length !== rows[0].length).length / rows.length > 0.1;
  if (width <= 1 || ragged) {
    const d = consistentDelimiter(text);
    if (d && d !== result.meta.delimiter) result = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter: d });
  }
  return { data: result.data as string[][], delimiter: result.meta.delimiter, errors: result.errors };
}

/** Line endings as plain \n. A file mixing \r\n and \n (pasted together
 * from two exports) otherwise reads as half its rows. Only for reading; fixes
 * edit the original bytes. */
export function oneLineEnding(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export async function parseFile(file: File): Promise<ParseOutcome> {
  if (file.size > MAX_PREVIEW_BYTES) {
    return {
      ok: false,
      error: `That file is ${(file.size / 1024 / 1024).toFixed(0)}MB. The normal flow handles up to 150MB; use Large file mode for bigger CSVs.`,
    };
  }

  const name = file.name.toLowerCase();
  try {
    if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
      const XLSX = await import("xlsx"); // loaded only when an Excel file is opened
      const buf = await file.arrayBuffer();
      if (name.endsWith(".xlsx") && !isZip(new Uint8Array(buf))) {
        return { ok: false, error: `${file.name} ${NOT_XLSX}` };
      }
      const wb = XLSX.read(buf, { type: "array", cellNF: true });
      const pick = pickSheet(wb);
      const sheet = wb.Sheets[pick.name];
      excelCellsAsStored(XLSX, sheet, Boolean(wb.Workbook?.WBProps?.date1904)); // stored values: ISO dates, full numbers
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        raw: false, // displayed text for everything else, good for cleaning
        defval: "",
      });
      const dataset = normalizeMatrix(matrix);
      const notes = [sheetNote(pick), duplicateHeaderNote(dataset.columns)].filter(Boolean);
      return notes.length ? { ok: true, dataset, note: notes.join(" ") } : { ok: true, dataset };
    }

    // CSV / TSV
    const decoded = decodeBytes(new Uint8Array(await file.arrayBuffer()));
    const text = oneLineEnding(decoded.text.replace(/^\uFEFF/, ""));
    const encoding = decoded.encoding;
    if (text.replace(/^\uFEFF/, "").trim() === "") return { ok: false, error: EMPTY_FILE };
    const result = parseCsvText(text, name.endsWith(".tsv") ? "\t" : undefined);
    if (result.errors.length > 0) {
      // PapaParse recovers from most issues; surface only if nothing parsed.
      if (!result.data || result.data.length === 0) {
        return { ok: false, error: result.errors[0].message };
      }
    }
    const dataset = normalizeMatrix(result.data as unknown[][]);
    const notes = [
      encoding === "windows-1252" ? WINDOWS_1252_NOTE
        : encoding === "utf-16" ? "This file is UTF-16 (Excel's \"Unicode text\"). Sift read it as that. Exports are UTF-8."
        : encoding === "gb18030" ? "This file isn't UTF-8: it is Chinese text in GBK/GB18030 (Excel's CSV on a Chinese Windows), and Sift read it as that. Check a few names look right. Exports are UTF-8."
        : "",
      duplicateHeaderNote(dataset.columns),
    ].filter(Boolean);
    return notes.length ? { ok: true, dataset, note: notes.join(" ") } : { ok: true, dataset };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that file." };
  }
}
