// A comma-CSV reader that remembers where every cell sits in the original
// text. Fixes splice new values into exactly those spots and leave every other
// byte alone, so quoting, line endings and spacing survive, and undo can put
// the original back byte for byte.

export type CellSpan = {
  /** Offset of the cell's first character, quotes included. */
  start: number;
  /** Offset just past the cell's last character. */
  end: number;
  /** The cell's value with any CSV quoting removed. */
  value: string;
};

/** Rows of cell spans, header row first. Offsets are into `text`. */
export function scanCsv(text: string): CellSpan[][] {
  const rows: CellSpan[][] = [];
  let row: CellSpan[] = [];
  let i = 0;
  const n = text.length;
  if (n === 0) return rows;
  for (;;) {
    const start = i;
    let value = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        if (i >= n) throw new Error("The file has a quoted cell that never closes.");
        if (text[i] === '"') {
          if (text[i + 1] === '"') { value += '"'; i += 2; continue; }
          i++;
          break;
        }
        value += text[i++];
      }
      // Anything after a closing quote up to the delimiter is kept as written.
      while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    } else {
      while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    }
    row.push({ start, end: i, value });
    if (i >= n) { rows.push(row); break; }
    if (text[i] === ",") { i++; continue; }
    // Line ending: \r\n, \n or \r.
    if (text[i] === "\r" && text[i + 1] === "\n") i += 2;
    else i++;
    rows.push(row);
    row = [];
    if (i >= n) break;
  }
  return rows;
}

/** Write a value as a CSV cell, quoting only when it has to. */
export function encodeCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export type Splice = { start: number; end: number; text: string };

/** Replace spans in one pass. Spans must not overlap. */
export function spliceText(text: string, splices: Splice[]): string {
  const sorted = splices.slice().sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const s of sorted) {
    if (s.start < at) throw new Error("Internal error: overlapping edits.");
    out += text.slice(at, s.start) + s.text;
    at = s.end;
  }
  return out + text.slice(at);
}
