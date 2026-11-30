import type { PdfTextItem } from "./pdf";

// Record extraction for PDFs that are not a table. Many contact PDFs (attendee
// lists, directories, CRM printouts, invoices) are a run of repeated blocks:
//
//   Ada Lovelace                    Name:    Ada Lovelace
//   Northwind Events          or    Company: Northwind Events
//   ada@example.com                 Email:   ada@example.com
//   020 7946 0000
//
// Two deterministic passes turn those into one row per block:
//   1. Labelled fields: "Label: value" lines (or a short label, a wide gap, then
//      a value) whose label repeats across blocks become columns.
//   2. Patterns: in blocks without labels, emails, phone numbers, websites and
//      postcodes are pulled into their own columns; the other lines become
//      Text 1, Text 2, ... in reading order.
// Blocks are split on vertical gaps larger than normal line spacing, on page
// breaks, and (for labelled records) when a label repeats inside a block.
// No AI, no network: plain geometry and regular expressions.
//
// Never guess a field. A value goes into a column only when it is clearly
// labelled on the page, or matches a strict pattern (an email, a phone number
// with nothing else on its line, a www/http website, a postcode). Values are
// copied exactly as they appear: nothing is reworded, reformatted or joined.
// Anything that could not be placed with certainty is left out of the field
// and reported as a flag with a reason, so a person or an agent decides.

/** One visual line of a page, built by pdf.ts from grouped text runs. */
export type PdfLine = {
  text: string;
  items: PdfTextItem[];
  page: number;
  y: number;
  x: number;
};

export type RecordMode = "records" | "patterns";

export type RecordResult = {
  mode: RecordMode;
  matrix: string[][];
  /** Labelled field names found (records mode), in column order. */
  labels: string[];
  /** Pattern columns that were filled at least once. */
  patterns: string[];
  /** Share of non-empty lines that were "Label: value" lines. */
  labelCoverage: number;
  /** Lines not read into a field (or read only as plain text), with why. */
  flags: PdfFlag[];
};

/** A line the extractor did not place in a field, and the reason. */
export type PdfFlag = { page: number; text: string; reason: string };

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

const EMAIL_RE = /[A-Z0-9._%+'-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/i;
// Only an explicit http(s):// or www. address. A bare "acme.co" could be part
// of a company name, so it is not taken as a website.
const URL_RE = /\b(?:https?:\/\/[^\s,;]+|www\.[^\s,;]+)/i;
// UK, Canadian, and US ZIP (only after a two-letter state, so a bare 5-digit
// number such as an invoice id is not taken as a ZIP).
const UK_POSTCODE_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/;
const CA_POSTCODE_RE = /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/;
const US_ZIP_RE = /\b[A-Z]{2}\s+(\d{5}(?:-\d{4})?)\b/;
// A run of digits with phone punctuation. Digit count and shape are checked
// separately: it must start with +, ( or 0, or be a US 3-3-4 number.
const PHONE_RE = /(?:\+\s?\d{1,3}[\s.-]?)?(?:\(\d{1,5}\)[\s.-]?)?\d[\d\s.()-]{5,}\d/;
const DATE_RE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

type Hit = { column: string; value: string; start: number; end: number };

function findPhone(s: string): Hit | null {
  const m = PHONE_RE.exec(s);
  if (!m) return null;
  const value = m[0].trim();
  const digits = value.replace(/\D/g, "").length;
  if (digits < 7 || digits > 15) return null;
  if (DATE_RE.test(value.replace(/\s/g, ""))) return null;
  // A money amount or plain number ("1,250.00", "2026") is not a phone.
  if (!/^[+(0]/.test(value) && !/^\d{3}[\s.-]\d{3}[\s.-]\d{4}$/.test(value)) return null;
  return { column: "Phone", value, start: m.index, end: m.index + m[0].length };
}

function findPostcode(s: string): Hit | null {
  for (const re of [UK_POSTCODE_RE, CA_POSTCODE_RE]) {
    const m = re.exec(s);
    if (m) return { column: "Postcode", value: m[0], start: m.index, end: m.index + m[0].length };
  }
  const us = US_ZIP_RE.exec(s);
  if (us) {
    const start = us.index + us[0].length - us[1].length;
    return { column: "Postcode", value: us[1], start, end: start + us[1].length };
  }
  return null;
}

function findEmail(s: string): Hit | null {
  const m = EMAIL_RE.exec(s);
  return m ? { column: "Email", value: m[0], start: m.index, end: m.index + m[0].length } : null;
}

function findUrl(s: string): Hit | null {
  const m = URL_RE.exec(s);
  if (!m) return null;
  // Skip a domain that is really an email's tail.
  if (m.index > 0 && s[m.index - 1] === "@") return null;
  return { column: "Website", value: m[0].replace(/[.)]+$/, ""), start: m.index, end: m.index + m[0].length };
}

/** Pull every strict pattern out of a line. Order matters: emails first (so
 *  their domain is not read as a website), then websites, postcodes, phones.
 *  Each match is blanked out before the next search. `rest` is the words left
 *  once the matches and any hint word for a matched field ("Tel", "E:") are
 *  removed; it is only used to decide, never written to a cell. */
export function extractPatterns(line: string): { hits: Hit[]; rest: string } {
  let s = line;
  const hits: Hit[] = [];
  const finders = [findEmail, findUrl, findPostcode, findPhone];
  for (const find of finders) {
    for (let guard = 0; guard < 5; guard++) {
      const h = find(s);
      if (!h) break;
      hits.push(h);
      s = s.slice(0, h.start) + " ".repeat(h.end - h.start) + s.slice(h.end);
    }
  }
  const hinted = new Set(hits.map((h) => h.column));
  const rest = s
    .split(/[\s,;|•·/()]+/)
    .map((w) => w.replace(/[:.\-]+$/, "").replace(/^[:\-]+/, ""))
    .filter((w) => w !== "" && !Object.entries(HINTS).some(([col, re]) => hinted.has(col) && re.test(w)))
    .join(" ");
  return { hits, rest };
}

// Words that only introduce a value of that field ("Tel 020 ...", "E: a@b.co").
// "Fax" is deliberately not a phone hint: a fax number is not a phone number.
const HINTS: Record<string, RegExp> = {
  Phone: /^(?:t|tel|telephone|phone|ph|m|mob|mobile|cell|dd|direct|office|work|home)$/i,
  Email: /^(?:e|email|e-mail|mail)$/i,
  Website: /^(?:w|web|website|url|site)$/i,
  Postcode: /^(?:postcode|post|code|zip|pc)$/i,
};

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

type LabelHit = { label: string; key: string; value: string; valueX: number; colon: boolean };

const LABEL_TEXT_RE = /^[A-Za-z][A-Za-z0-9 &/().'#-]{0,30}$/;

function plausibleLabel(label: string): boolean {
  const t = label.trim();
  if (!LABEL_TEXT_RE.test(t)) return false;
  if (t.split(/\s+/).length > 4) return false;
  return !/\d{2,}/.test(t);
}

/** Read "Label: value" (colon form), or a short label run followed by a wide
 *  gap and a value (gap form). Gap form needs exactly one wide gap on the line,
 *  so a row of a real multi-column table never qualifies. */
export function parseLabelLine(line: PdfLine, charWidth: number): LabelHit | null {
  const colon = /^([^:：]{1,32}?)\s*[:：]\s*(.*)$/.exec(line.text);
  if (colon && plausibleLabel(colon[1]) && !colon[2].startsWith("//") && !(/\d$/.test(colon[1]) && /^\d/.test(colon[2]))) {
    const label = colon[1].trim();
    const first = line.items[0];
    const prefix = line.text.length - colon[2].length;
    let valueX = line.x;
    if (first && first.str.length > 0) {
      valueX =
        first.str.trim().length >= prefix
          ? first.x + (first.width * prefix) / Math.max(first.str.length, 1)
          : (line.items.find((it, i) => i > 0 && it.x > first.x)?.x ?? first.x + first.width);
    }
    return { label, key: label.toLowerCase().replace(/\s+/g, " "), value: colon[2].trim(), valueX, colon: true };
  }

  // Gap form.
  if (line.items.length < 2) return null;
  const bigGap = Math.max(charWidth * 2, 8);
  const gaps: number[] = [];
  for (let i = 1; i < line.items.length; i++) {
    const prev = line.items[i - 1];
    if (line.items[i].x - (prev.x + prev.width) >= bigGap) gaps.push(i);
  }
  if (gaps.length !== 1) return null;
  const split = gaps[0];
  const label = line.items
    .slice(0, split)
    .map((i) => i.str.trim())
    .join(" ")
    .trim();
  const value = line.items
    .slice(split)
    .map((i) => i.str.trim())
    .join(" ")
    .trim();
  if (!value || !plausibleLabel(label) || EMAIL_RE.test(label)) return null;
  return { label, key: label.toLowerCase().replace(/\s+/g, " "), value, valueX: line.items[split].x, colon: false };
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Split lines into blocks wherever the vertical gap is clearly larger than
 *  normal line spacing, and at page breaks. Returns null-free arrays; when no
 *  gap stands out, everything is one block per page. */
export function splitByGaps(lines: PdfLine[]): PdfLine[][] {
  if (lines.length === 0) return [];
  const steps: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].page === lines[i - 1].page) steps.push(lines[i - 1].y - lines[i].y);
  }
  const step = median(steps.filter((g) => g > 0));
  const threshold = step > 0 ? step * 1.5 : Infinity;
  const blocks: PdfLine[][] = [[lines[0]]];
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const cur = lines[i];
    const gap = prev.y - cur.y;
    if (cur.page !== prev.page || gap > threshold) blocks.push([cur]);
    else blocks[blocks.length - 1].push(cur);
  }
  return blocks;
}

type Field = { column: string; value: string };

/** Build a matrix from per-block field lists. Column order: Text 1..N first
 *  (unlabelled lines are usually the record's heading, such as a name), then
 *  labelled fields in first-seen order, then pattern columns. A field that repeats
 *  inside one block gets a numbered column ("Email 2"). */
function toMatrix(records: Field[][], labelOrder: string[], textCols: number): string[][] {
  const patternOrder = ["Email", "Phone", "Website", "Postcode"];
  const textNames = textCols === 1 ? ["Text"] : Array.from({ length: textCols }, (_, i) => `Text ${i + 1}`);
  const order: string[] = [...textNames, ...labelOrder];
  const extra: string[] = [];
  const rows: Map<string, string>[] = records.map((fields) => {
    const row = new Map<string, string>();
    for (const f of fields) {
      let name = f.column;
      for (let n = 2; row.has(name); n++) name = `${f.column} ${n}`;
      row.set(name, f.value);
      if (!order.includes(name) && !extra.includes(name)) extra.push(name);
    }
    return row;
  });
  // Pattern columns (and their numbered spill-overs) go after text, in a fixed order.
  const base = (c: string) => c.replace(/ \d+$/, "");
  extra.sort((a, b) => {
    const pa = patternOrder.indexOf(base(a));
    const pb = patternOrder.indexOf(base(b));
    if (pa !== pb) return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb);
    return a.localeCompare(b, undefined, { numeric: true });
  });
  // A numbered repeat of a labelled or text column ("Phone 2") sits right after
  // its family; pattern columns and their repeats follow at the end.
  const all = [...order];
  for (const c of extra) {
    const at = all.map(base).lastIndexOf(base(c));
    if (at >= 0 && order.includes(base(c))) all.splice(at + 1, 0, c);
    else all.push(c);
  }
  const columns = all.filter((c) => rows.some((r) => (r.get(c) ?? "") !== ""));
  return [columns, ...rows.map((r) => columns.map((c) => r.get(c) ?? ""))];
}

/** An unlabelled line. Emails, websites and postcodes are strict enough to
 *  take wherever they appear. A phone-shaped number is taken only when nothing
 *  else is on the line (bar a hint like "Tel"); next to other words ("Fax",
 *  "Ref", "Order") it could be something else, so it is flagged instead. If
 *  the line has other words, the whole line is also kept, exactly, as text. */
function freeLineFields(
  line: PdfLine,
  labelKeys: Map<string, string>,
): { fields: Field[]; text: string | null; flag: string | null } {
  const { hits, rest } = extractPatterns(line.text);
  let flag: string | null = null;
  const kept = hits.filter((h) => {
    if (h.column !== "Phone" || rest === "") return true;
    flag = `Has a number that could be a phone (${h.value}), but the line also says "${rest}", so it was not put in Phone.`;
    return false;
  });
  const fields = kept.map((h) => ({ column: labelKeys.get(h.column.toLowerCase()) ?? h.column, value: h.value }));
  return { fields, text: rest !== "" ? line.text.trim() : null, flag };
}

// ---------------------------------------------------------------------------
// Pass 1: labelled records
// ---------------------------------------------------------------------------

export function extractLabelledRecords(lines: PdfLine[], charWidth: number): RecordResult | null {
  const parsed = lines.map((l) => parseLabelLine(l, charWidth));
  const counts = new Map<string, number>();
  for (const p of parsed) if (p) counts.set(p.key, (counts.get(p.key) ?? 0) + 1);
  let accepted = new Set([...counts].filter(([, n]) => n >= 2).map(([k]) => k));
  // One record (a trader's quote, a job sheet, a single form): no label
  // repeats across blocks, but several distinct labels are present. Read the
  // whole document as one record. A label used twice ("Phone" for office and
  // mobile) becomes "Phone 2" rather than starting a new record.
  // Only "Label:" lines count here: with nothing repeating to confirm them, a
  // short text followed by a gap is not clear enough to be read as a label.
  const colonKeys = new Set(parsed.filter((p) => p?.colon).map((p) => p!.key));
  const single = accepted.size < 2 && colonKeys.size >= 3;
  if (single) accepted = colonKeys;
  else if (accepted.size < 2) return null;
  const labelOf = (i: number) => (parsed[i] && accepted.has(parsed[i]!.key) ? parsed[i]! : null);
  const labelLines = lines.filter((_, i) => labelOf(i)).length;

  // Split: gaps and pages first, then a label repeating inside a block.
  const index = new Map(lines.map((l, i) => [l, i]));
  const blocks: PdfLine[][] = [];
  const flags: PdfFlag[] = [];
  const flag = (l: PdfLine, reason: string) => flags.push({ page: l.page + 1, text: l.text, reason });
  for (const gapBlock of single ? [lines] : splitByGaps(lines)) {
    let cur: PdfLine[] = [];
    let seen = new Set<string>();
    for (const line of gapBlock) {
      const lab = labelOf(index.get(line)!);
      if (lab && seen.has(lab.key) && !single) {
        // A new record starts with no space before it. Unlabelled lines at the
        // left margin after the previous record's last label could be that
        // record's footnote or this record's heading: we can't tell, so they
        // go in neither and are flagged. (A line indented to the value column
        // is a wrapped value and stays with its record.)
        const lastLabel = [...cur].reverse().find((l) => labelOf(index.get(l)!));
        const margin = (lastLabel?.x ?? Infinity) + Math.max(charWidth, 3);
        let k = cur.length;
        while (k > 0 && !labelOf(index.get(cur[k - 1])!) && cur[k - 1].x <= margin) k--;
        for (const l of cur.slice(k)) flag(l, "Sits between two records with no space between them, so it could belong to either.");
        blocks.push(cur.slice(0, k));
        cur = [];
        seen = new Set();
      }
      if (lab) seen.add(lab.key);
      cur.push(line);
    }
    if (cur.length) blocks.push(cur);
  }

  const labelOrder: string[] = [];
  const display = new Map<string, string>();
  const records: Field[][] = [];
  let maxText = 0;
  for (const block of blocks) {
    if (!block.some((l) => labelOf(index.get(l)!))) {
      for (const l of block) flag(l, "Not part of a labelled record (looks like a title or note).");
      continue;
    }
    const fields: Field[] = [];
    let texts = 0;
    let last: { field: Field; valueX: number; labelX: number; lines: number } | null = null;
    for (const line of block) {
      const lab = labelOf(index.get(line)!);
      if (lab) {
        if (!display.has(lab.key)) {
          display.set(lab.key, lab.label);
          labelOrder.push(lab.label);
        }
        const field = { column: display.get(lab.key)!, value: lab.value };
        fields.push(field);
        last = { field, valueX: lab.valueX, labelX: line.x, lines: 1 };
        continue;
      }
      // "Email:" with the value on the next line (stacked label above value).
      if (last && last.field.value === "") {
        last.field.value = line.text.trim();
        continue;
      }
      // A wrapped value (multi-line address) is indented to the value's column.
      // Each extra line keeps its own exact text in "Address (line 2)" and so
      // on, rather than being joined into one value with added punctuation.
      const tol = Math.max(charWidth, 3);
      if (last && last.valueX > last.labelX + tol && Math.abs(line.x - last.valueX) <= tol * 2) {
        const column = `${last.field.column} (line ${++last.lines})`;
        if (!labelOrder.includes(column)) {
          const at = labelOrder.lastIndexOf(
            [...labelOrder].reverse().find((c) => c === last!.field.column || c.startsWith(`${last!.field.column} (line `))!,
          );
          labelOrder.splice(at + 1, 0, column);
        }
        fields.push({ column, value: line.text.trim() });
        continue;
      }
      last = null;
      const keys = new Map([...display].map(([k, v]) => [k, v]));
      const free = freeLineFields(line, keys);
      if (free.flag) flag(line, free.flag);
      fields.push(...free.fields);
      if (free.text) fields.push({ column: `__text${++texts}`, value: free.text });
    }
    maxText = Math.max(maxText, texts);
    records.push(fields);
  }

  const multi = records.filter((r) => r.filter((f) => !f.column.startsWith("__text")).length >= 2).length;
  if (single ? records.length !== 1 || multi < 1 : records.length < 2 || multi < 2) return null;

  const named = records.map((r) =>
    r.map((f) =>
      f.column.startsWith("__text")
        ? { column: maxText === 1 ? "Text" : `Text ${f.column.slice(6)}`, value: f.value }
        : f,
    ),
  );
  const matrix = toMatrix(named, labelOrder, maxText);
  return {
    mode: "records",
    matrix,
    labels: labelOrder.filter((c) => !/ \(line \d+\)$/.test(c)),
    patterns: matrix[0].filter((c) => ["Email", "Phone", "Website", "Postcode"].includes(c.replace(/ \d+$/, "")) && !labelOrder.includes(c)),
    labelCoverage: lines.length ? labelLines / lines.length : 0,
    flags,
  };
}

// ---------------------------------------------------------------------------
// Pass 2: pattern records
// ---------------------------------------------------------------------------

export function extractPatternRecords(lines: PdfLine[]): RecordResult | null {
  let blocks = splitByGaps(lines);
  // No gap stands out (every block is a whole page): treat each line as a record.
  const pages = new Set(lines.map((l) => l.page)).size;
  if (blocks.length <= pages) blocks = lines.map((l) => [l]);

  const records: { fields: Field[]; hits: number; block: PdfLine[]; flags: PdfFlag[] }[] = blocks.map((block) => {
    const fields: Field[] = [];
    const flags: PdfFlag[] = [];
    let texts = 0;
    let hits = 0;
    for (const line of block) {
      const free = freeLineFields(line, new Map());
      if (free.flag) flags.push({ page: line.page + 1, text: line.text, reason: free.flag });
      hits += free.fields.length;
      fields.push(...free.fields);
      if (free.text) fields.push({ column: `__text${++texts}`, value: free.text });
    }
    return { fields, hits, block, flags };
  });

  const withHits = records.filter((r) => r.hits > 0).length;
  if (withHits < 2 || withHits / records.length < 0.3) return null;

  // Drop leading blocks with nothing to extract (document title, intro).
  const firstHit = records.findIndex((r) => r.hits > 0);
  const kept = records.slice(firstHit);
  const flags: PdfFlag[] = [
    ...records.slice(0, firstHit).flatMap((r) =>
      r.block.map((l) => ({ page: l.page + 1, text: l.text, reason: "Comes before the first record (looks like a title or intro)." })),
    ),
    ...kept.flatMap((r) => r.flags),
  ];
  const maxText = kept.reduce((m, r) => Math.max(m, r.fields.filter((f) => f.column.startsWith("__text")).length), 0);
  const named = kept.map((r) =>
    r.fields.map((f) =>
      f.column.startsWith("__text")
        ? { column: maxText === 1 ? "Text" : `Text ${f.column.slice(6)}`, value: f.value }
        : f,
    ),
  );
  const matrix = toMatrix(named, [], maxText);
  return {
    mode: "patterns",
    matrix,
    labels: [],
    patterns: matrix[0].filter((c) => ["Email", "Phone", "Website", "Postcode"].includes(c.replace(/ \d+$/, ""))),
    labelCoverage: 0,
    flags,
  };
}
