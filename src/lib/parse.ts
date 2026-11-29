import Papa from "papaparse";
import type { Dataset } from "./types";

// Turn an imported file into a Dataset. CSV/TSV go through PapaParse; .xlsx /
// .xls go through SheetJS. Both run entirely in the browser — the File is read
// locally and never uploaded.

export type ParseOutcome =
  | { ok: true; dataset: Dataset }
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
export function parseCsvText(text: string): CsvParse {
  let result = Papa.parse<string[]>(text, { skipEmptyLines: false, delimitersToGuess: GUESS });
  const width = (result.data as string[][]).reduce((w, r) => Math.max(w, r.length), 0);
  if (width <= 1) {
    const d = consistentDelimiter(text);
    if (d) result = Papa.parse<string[]>(text, { skipEmptyLines: false, delimiter: d });
  }
  return { data: result.data as string[][], delimiter: result.meta.delimiter, errors: result.errors };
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
      const wb = XLSX.read(buf, { type: "array" });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        raw: false, // keep displayed text (dates as shown), good for cleaning
        defval: "",
      });
      return { ok: true, dataset: normalizeMatrix(matrix) };
    }

    // CSV / TSV
    const text = await file.text();
    const result = parseCsvText(text);
    if (result.errors.length > 0) {
      // PapaParse recovers from most issues; surface only if nothing parsed.
      if (!result.data || result.data.length === 0) {
        return { ok: false, error: result.errors[0].message };
      }
    }
    return { ok: true, dataset: normalizeMatrix(result.data as unknown[][]) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not read that file." };
  }
}
