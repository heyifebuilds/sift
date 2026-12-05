import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  dropRepeatedHeaders,
  groupIntoRows,
  inferColumnStarts,
  looksLikeHeader,
  looksLikeNoTable,
  mergeWrappedRows,
  reconstruct,
  rowToCells,
  dropPageFurniture,
  isFooterRow,
  toTextItem,
  type PdfTextItem,
} from "./pdf";
import { normalizeMatrix } from "./parse";

// Build a synthetic text run. y grows upward (PDF space), matching pdf.js.
const item = (str: string, x: number, y: number, width = str.length * 6, height = 10): PdfTextItem => ({
  str,
  x,
  y,
  width,
  height,
});

describe("groupIntoRows", () => {
  it("clusters items on the same baseline and orders top-to-bottom, left-to-right", () => {
    const items = [
      item("b2", 200, 700),
      item("a1", 50, 700),
      item("a2", 200, 680),
      item("b1", 50, 680),
    ];
    const rows = groupIntoRows(items);
    expect(rows.map((r) => r.map((i) => i.str))).toEqual([
      ["a1", "b2"], // y=700 first (higher on page), sorted by x
      ["b1", "a2"], // y=680
    ]);
  });

  it("keeps items within tolerance in one row despite tiny y jitter", () => {
    const rows = groupIntoRows([item("a", 50, 700), item("b", 200, 701.5)]);
    expect(rows).toHaveLength(1);
  });
});

describe("inferColumnStarts", () => {
  it("finds one boundary per column start that recurs across rows", () => {
    const rows = [
      [item("Name", 50, 720, 30), item("Email", 200, 720, 30)],
      [item("Ada", 50, 700, 22), item("ada@x.com", 200, 700, 50)],
      [item("Grace", 50, 680, 30), item("grace@x.com", 200, 680, 60)],
    ];
    expect(inferColumnStarts(rows)).toEqual([50, 200]);
  });

  it("ignores interior word-starts that vary from row to row", () => {
    // Two columns; the Name cell is two words, and the second word lands at a
    // different x each row, so it never accumulates support and is not a column.
    const rows = [
      [item("Ada", 50, 720, 22), item("Lovelace", 74, 720, 44), item("ada@x.com", 260, 720, 50)],
      [item("Katherine", 50, 700, 58), item("Johnson", 110, 700, 40), item("k@x.com", 260, 700, 40)],
      [item("Guido", 50, 680, 32), item("Rossum", 84, 680, 38), item("g@x.com", 260, 680, 40)],
    ];
    expect(inferColumnStarts(rows)).toEqual([50, 260]);
  });
});

describe("rowToCells", () => {
  it("places items in the right column and joins multi-word cells", () => {
    const colStarts = [50, 200];
    const row = [item("Ada", 50, 700, 22), item("Lovelace", 74, 700, 44), item("ada@x.com", 200, 700, 50)];
    expect(rowToCells(row, colStarts)).toEqual(["Ada Lovelace", "ada@x.com"]);
  });
});

describe("dropRepeatedHeaders", () => {
  it("drops later rows that exactly repeat the header", () => {
    const matrix = [
      ["Name", "Email"],
      ["Ada", "ada@x.com"],
      ["Name", "Email"], // reprinted header on page 2
      ["Grace", "grace@x.com"],
    ];
    const { rows, dropped } = dropRepeatedHeaders(matrix);
    expect(dropped).toBe(1);
    expect(rows).toEqual([
      ["Name", "Email"],
      ["Ada", "ada@x.com"],
      ["Grace", "grace@x.com"],
    ]);
  });
});

describe("isFooterRow", () => {
  it("flags a footer even when a running title shares its row", () => {
    expect(isFooterRow(["Acme Delegate List — Confidential", "", "", "", "", "", "Page 5"])).toBe(true);
    expect(isFooterRow(["Page 2 of 9", "", ""])).toBe(true);
    expect(isFooterRow(["7", "", ""])).toBe(true); // lone bare page number
  });

  it("only drops a lone number at the top or bottom of a page", () => {
    const page = [["Ada", "07123"], ["", "456"], ["Grace", "07999"], ["3", ""]];
    expect(dropPageFurniture(page).rows).toEqual([["Ada", "07123"], ["", "456"], ["Grace", "07999"]]);
  });

  it("does not flag a data row that merely contains a number", () => {
    expect(isFooterRow(["Ada", "ada@x.com", "07123 456"])).toBe(false);
    expect(isFooterRow(["Ada", "42"])).toBe(false); // two filled cells, no "Page"
  });
});

describe("dropPageFurniture", () => {
  it("drops footers (and their running title) but keeps data", () => {
    const page = [
      ["Name", "Email", ""],
      ["Ada", "ada@x.com", ""],
      ["Confidential", "", "Page 1"],
    ];
    const { rows, dropped } = dropPageFurniture(page);
    expect(dropped).toBe(1);
    expect(rows).toEqual([
      ["Name", "Email", ""],
      ["Ada", "ada@x.com", ""],
    ]);
  });
});

describe("looksLikeHeader", () => {
  it("accepts a label row above consistently-typed columns", () => {
    const matrix = [
      ["Name", "Email", "Age"],
      ["Ada", "ada@x.com", "36"],
      ["Grace", "grace@x.com", "41"],
    ];
    expect(looksLikeHeader(matrix)).toBe(true);
  });

  it("rejects two rows of prose", () => {
    const matrix = [
      ["Welcome to the annual conference this year"],
      ["Registration opens at eight in the morning"],
    ];
    expect(looksLikeHeader(matrix)).toBe(false);
  });
});

describe("mergeWrappedRows", () => {
  it("merges a sparse continuation line upward into the fuller row", () => {
    const matrix = [
      ["Ada", "ada@x.com", "International Business", "UK"],
      ["", "", "Machines Corporation", ""], // wrapped continuation
      ["Grace", "grace@x.com", "Globex", "US"],
    ];
    const { rows, merges } = mergeWrappedRows(matrix);
    expect(merges).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows[0][2]).toBe("International Business Machines Corporation");
  });

  it("does not merge a full data row", () => {
    const matrix = [
      ["Ada", "ada@x.com", "Globex", "UK"],
      ["Grace", "grace@x.com", "Initech", "US"],
    ];
    expect(mergeWrappedRows(matrix).merges).toBe(0);
  });
});

describe("reconstruct (synthetic multi-page)", () => {
  it("builds a table, drops the repeated header, and detects the header", () => {
    const header = [item("Name", 50, 740, 30), item("Email", 200, 740, 30)];
    const mkRow = (n: string, e: string, y: number) => [item(n, 50, y, 30), item(e, 200, y, 50)];
    const page1 = [...header, ...mkRow("Ada", "ada@x.com", 715), ...mkRow("Grace", "grace@x.com", 693)];
    const page2 = [...header, ...mkRow("Alan", "alan@x.com", 715), ...mkRow("Kay", "kay@x.com", 693)];
    const { matrix, headerDetected, droppedHeaderRows } = reconstruct([page1, page2]);
    expect(headerDetected).toBe(true);
    expect(droppedHeaderRows).toBe(1);
    expect(matrix[0]).toEqual(["Name", "Email"]);
    expect(matrix.slice(1).map((r) => r[0])).toEqual(["Ada", "Grace", "Alan", "Kay"]);
  });

  it("falls back to synthetic column names when no header validates", () => {
    // All-numeric columns with a numeric first row: no label row to detect.
    const mkRow = (a: string, b: string, y: number) => [item(a, 50, y, 30), item(b, 200, y, 30)];
    const { matrix, headerDetected } = reconstruct([[...mkRow("1", "2", 700), ...mkRow("3", "4", 680)]]);
    expect(headerDetected).toBe(false);
    expect(matrix[0]).toEqual(["Column 1", "Column 2"]);
  });
});

// ---------------------------------------------------------------------------
// Fixture integration: parse the real generated PDFs with pdf.js (Node legacy
// build) and run them through the same reconstruction the app uses. Regenerate
// fixtures with src/lib/__fixtures__/pdf/generate.mjs.
// ---------------------------------------------------------------------------

async function extractFixture(name: string): Promise<{ pages: PdfTextItem[][]; chars: number; numPages: number }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const url = new URL(`./__fixtures__/pdf/${name}.pdf`, import.meta.url);
  const data = new Uint8Array(readFileSync(fileURLToPath(url)));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const numPages = doc.numPages;
  const pages: PdfTextItem[][] = [];
  let chars = 0;
  for (let p = 1; p <= numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    const items = content.items
      .map(toTextItem)
      .filter((i): i is PdfTextItem => i != null && i.str.trim() !== "");
    chars += items.reduce((n, i) => n + i.str.trim().length, 0);
    pages.push(items);
  }
  await doc.destroy();
  return { pages, chars, numPages };
}

describe("fixture: delegates-multipage.pdf", () => {
  it("reconstructs 4 columns and all rows with the repeated header dropped", async () => {
    const { pages, numPages } = await extractFixture("delegates-multipage");
    expect(numPages).toBe(2);
    const { matrix, headerDetected, droppedHeaderRows } = reconstruct(pages);
    const dataset = normalizeMatrix(matrix);
    expect(headerDetected).toBe(true);
    expect(dataset.columns).toEqual(["Name", "Email", "Company", "Country"]);
    expect(droppedHeaderRows).toBe(1); // page 2's reprinted header
    expect(dataset.rows).toHaveLength(28);
    // No data row is the header, and no footer survived.
    expect(dataset.rows.some((r) => r[0] === "Name")).toBe(false);
    expect(dataset.rows.some((r) => /^Page \d/.test(r[0]))).toBe(false);
    expect(dataset.rows[0]).toEqual(["Ada Lovelace", "ada.lovelace@example.com", "Northwind Events", "United Kingdom"]);
  });
});

describe("fixture: wrapped-cells.pdf", () => {
  it("merges wrapped company names back into their row", async () => {
    const { pages } = await extractFixture("wrapped-cells");
    const { matrix, wrappedMerges } = reconstruct(pages);
    expect(wrappedMerges).toBe(2);
    const flat = matrix.flat();
    expect(flat).toContain("International Business Machines Corporation");
    expect(flat).toContain("Advanced Micro Devices Incorporated");
    // The merge must not have created extra rows.
    expect(matrix.length - 1).toBe(4);
  });
});

describe("fixture: prose.pdf", () => {
  it("has a text layer but is detected as no-table", async () => {
    const { pages, chars } = await extractFixture("prose");
    expect(chars).toBeGreaterThan(0);
    expect(looksLikeNoTable(reconstruct(pages).matrix)).toBe(true);
  });
});

describe("fixture: scanned.pdf", () => {
  it("has no text layer at all (would raise the no-text error)", async () => {
    const { chars } = await extractFixture("scanned");
    expect(chars).toBe(0);
  });
});

// A real 5-page event delegate export (synthetic but authentically messy: a
// cover/intro block, a header wrapped onto two lines, a running "… Confidential
// … Page N" footer on every page, and wrapped org/email/title cells). This is
// the ground-truth fixture the spec asked for; it locks in the fixes those
// real-world artifacts required.
describe("fixture: sample-delegate-list.pdf", () => {
  it("recovers the 7-column table, detecting the two-line header", async () => {
    const { pages, numPages } = await extractFixture("sample-delegate-list");
    expect(numPages).toBe(5);
    const { matrix, headerDetected, droppedHeaderRows } = reconstruct(pages);
    const dataset = normalizeMatrix(matrix);
    expect(headerDetected).toBe(true);
    expect(dataset.columns).toEqual([
      "First Name",
      "Last Name",
      "Job Title",
      "Organisation",
      "Email",
      "Phone",
      "Ticket Type",
    ]);
    // Header reprinted on pages 2-5 was dropped.
    expect(droppedHeaderRows).toBe(4);
    expect(dataset.rows.length).toBeGreaterThan(130);
  });

  it("strips the cover/intro block and the running footer from the data", async () => {
    const { pages } = await extractFixture("sample-delegate-list");
    const dataset = normalizeMatrix(reconstruct(pages).matrix);
    const flat = dataset.rows.flat();
    // No intro prose or running title/footer leaked into a cell.
    expect(flat.some((c) => /Confidential|Registrations|Manchester Central/.test(c))).toBe(false);
    expect(flat.some((c) => /Page \d/.test(c))).toBe(false);
  });

  it("keeps the wrapped end of a phone number instead of dropping it as a page number", async () => {
    // "+44 7169 132" wraps, leaving a lone "980" mid-page. It used to be read
    // as a bare page number and lost.
    const { pages } = await extractFixture("sample-delegate-list");
    const rows = normalizeMatrix(reconstruct(pages).matrix).rows;
    const lucy = rows.find((r) => r[4] === "lucy.roberts@northbridgecou.co.uk");
    expect(lucy?.[5]).toBe("+44 7169 132 980");
  });

  it("joins wrapped emails without inserting a space", async () => {
    const { pages } = await extractFixture("sample-delegate-list");
    const emails = normalizeMatrix(reconstruct(pages).matrix).rows.map((r) => r[4]);
    // Wrapped addresses like "…caldervalleynh.co" + ".uk" must rejoin cleanly.
    expect(emails).toContain("daniel.robinson@caldervalleynh.co.uk");
    expect(emails.some((e) => /\s/.test(e) && e.includes("@"))).toBe(false);
  });
});

// A grouped seating chart: a cover/intro block, per-table section-divider
// banners ("Table 1 — kindly sponsored by …") interspersed through the body,
// and a decorated "~ 3 ~" page footer. Exercises banner stripping and header
// detection when the header is not on page 1's first line.
describe("fixture: gala-seating-grouped.pdf", () => {
  it("finds the real header and strips section-divider banners and footers", async () => {
    const { pages } = await extractFixture("gala-seating-grouped");
    const { matrix, headerDetected } = reconstruct(pages);
    const dataset = normalizeMatrix(matrix);
    expect(headerDetected).toBe(true);
    expect(dataset.columns).toEqual(["Guest", "Organisation", "Dietary Requirements", "Seat"]);
    const flat = dataset.rows.flat();
    // No section banner, cover prose, or decorated page number leaked in.
    expect(flat.some((c) => /kindly sponsored|Larkspur Ballroom|Carriages at midnight/.test(c))).toBe(false);
    expect(flat.some((c) => /~\s*\d+\s*~/.test(c))).toBe(false);
    expect(dataset.rows[0]).toEqual(["Rupert Northcote (table host)", "Solvei Nordics", "Vegetarian", "1.1"]);
  });
});

// A fixed-width kiosk scan export: a metadata preamble that mimics columns, a
// totals footer, and names/companies that geometry splits into phantom columns
// (no type anchors to lock onto). This format is at the edge of what geometric
// reconstruction can do in v1 — the guarantee here is that it degrades
// gracefully (no crash, furniture stripped, all rows present) so the preview
// step lets the user judge, not that columns are perfect. A header-anchored /
// fixed-width parser is a v2 candidate.
describe("fixture: scan-export-fixedwidth.pdf (graceful degradation)", () => {
  it("keeps every scan row and strips the preamble and totals furniture", async () => {
    const { pages } = await extractFixture("scan-export-fixedwidth");
    const dataset = normalizeMatrix(reconstruct(pages).matrix);
    // ~87 scans across the export; all rows survive.
    expect(dataset.rows.length).toBeGreaterThan(75);
    const flat = dataset.rows.flat();
    // Metadata preamble and totals line did not leak into the data.
    expect(flat.some((c) => /^Event:|Export generated:|NOTE: Records/.test(c))).toBe(false);
    expect(flat.some((c) => /TOTAL SCANS|UNIQUE BADGES/.test(c))).toBe(false);
    // Each scan's badge id is preserved (data itself is intact, even if the
    // column segmentation of names/companies is imperfect).
    expect(flat.filter((c) => /^NX\d+$/.test(c)).length).toBeGreaterThan(75);
  });
});

// Every line the table reader leaves out or joins into another row is reported
// with its page and a reason, so nothing disappears silently.
describe("table reader flags", () => {
  it("reports repeated headers and page footers on the multi-page list", async () => {
    const { pages } = await extractFixture("delegates-multipage");
    const { flags, droppedHeaderRows } = reconstruct(pages);
    expect(flags.filter((f) => f.reason.startsWith("Repeats the header")).length).toBe(droppedHeaderRows);
    expect(flags.filter((f) => f.reason.startsWith("Page number")).map((f) => [f.page, f.text])).toEqual([
      [1, "Page 1 of 2"],
      [2, "Page 2 of 2"],
    ]);
  });

  it("reports each wrapped line it joined onto the row above", async () => {
    const { pages } = await extractFixture("wrapped-cells");
    const { flags, wrappedMerges } = reconstruct(pages);
    const joined = flags.filter((f) => f.reason.startsWith("Joined onto the row above"));
    expect(joined).toHaveLength(wrappedMerges);
    expect(joined.map((f) => f.text)).toContain("Machines Corporation");
  });

  it("reports the cover, section banners and footers it skipped", async () => {
    const { pages } = await extractFixture("gala-seating-grouped");
    const texts = reconstruct(pages).flags.map((f) => f.text);
    expect(texts.some((t) => /kindly sponsored/.test(t))).toBe(true);
    expect(texts.some((t) => /~\s*\d+\s*~/.test(t))).toBe(true);
  });

  it("reports the preamble and totals of the fixed-width export", async () => {
    const { pages } = await extractFixture("scan-export-fixedwidth");
    const texts = reconstruct(pages).flags.map((f) => f.text);
    expect(texts.some((t) => /^Event:/.test(t))).toBe(true);
    expect(texts.some((t) => /TOTAL SCANS/.test(t))).toBe(true);
  });
});
