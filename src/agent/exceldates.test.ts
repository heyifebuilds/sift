// A real Excel date cell must read as the same day, not the US display text
// turned round by a day-first reader (11 March 2026 is not 3 November).
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTableSync } from "./read";
import { countFile } from "./count";

function book(): string {
  const ws = XLSX.utils.aoa_to_sheet([
    ["id", "due", "stamp", "amount"],
    ["A", new Date(Date.UTC(2026, 2, 11)), new Date(Date.UTC(2026, 2, 11, 15, 30)), 10],
    ["B", new Date(Date.UTC(2026, 10, 3)), "", 20],
  ], { cellDates: false });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  const path = join(mkdtempSync(join(tmpdir(), "sift-xl-")), "dates.xlsx");
  writeFileSync(path, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  return path;
}

describe("Excel date cells", () => {
  const path = book();
  it("read as ISO dates, with a time kept when there is one; numbers untouched", () => {
    const ds = readTableSync(path);
    expect(ds.rows[0]).toEqual(["A", "2026-03-11", "2026-03-11 15:30:00", "10"]);
    expect(ds.rows[1][1]).toBe("2026-11-03");
  });
  it("a date condition counts the right day: only 3 November is within 30 days of 20 November", () => {
    const r = countFile(path, {}, { where: { field: "due", op: "within_days", value: 30 }, asOf: "2026-11-20" }).where!;
    expect(r.count).toBe(1);
  });
});

describe("Excel date cells in the browser cleaner", () => {
  it("parseFile reads the same ISO dates as the agent", async () => {
    const { parseFile } = await import("../lib/parse");
    const { readFileSync } = await import("node:fs");
    const file = new File([readFileSync(book())], "dates.xlsx");
    const out = await parseFile(file);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.dataset.rows[0]).toEqual(["A", "2026-03-11", "2026-03-11 15:30:00", "10"]);
  });
  it("a file named .xlsx that isn't a workbook is refused, not read as an empty sheet", async () => {
    const { parseFile } = await import("../lib/parse");
    const out = await parseFile(new File(["garbage\u0000\u0001binary"], "junk.xlsx"));
    expect(out).toMatchObject({ ok: false });
    expect(() => readTableSync(join(mkdtempSync(join(tmpdir(), "sift-j-")), "x.xlsx"))).toThrow();
  });
  it("an empty file says so", async () => {
    const { parseFile } = await import("../lib/parse");
    expect(await parseFile(new File([""], "empty.csv"))).toEqual({ ok: false, error: "That file is empty: it has no header and no rows." });
    const p = join(mkdtempSync(join(tmpdir(), "sift-e-")), "empty.csv");
    writeFileSync(p, "");
    expect(() => readTableSync(p)).toThrow(/empty/);
    const j = join(mkdtempSync(join(tmpdir(), "sift-j-")), "junk.xlsx");
    writeFileSync(j, "garbage\u0000\u0001binary");
    expect(() => readTableSync(j)).toThrow(/not a readable Excel file/);
  });
});

describe("notes the cleaner shows when it loads a file", () => {
  it("a workbook with a cover sheet says the data sheet was not read", async () => {
    const { parseFile } = await import("../lib/parse");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Report", "Q3"]]), "Cover");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["id", "amount"], ["A", 1]]), "Ledger");
    const out = await parseFile(new File([XLSX.write(wb, { type: "buffer", bookType: "xlsx" })], "book.xlsx"));
    expect(out.ok && out.note).toMatch(/2 sheets\. Sift read only the first, “Cover”\. The others \(“Ledger”\)/);
  });
  it("two columns called Email are named", async () => {
    const { parseFile } = await import("../lib/parse");
    const out = await parseFile(new File(["Email,email,Phone\na@x.com,b@x.com,1\n"], "dup.csv"));
    expect(out.ok && out.note).toMatch(/More than one column is called “Email”/);
  });
  it("a normal file has no note", async () => {
    const { parseFile } = await import("../lib/parse");
    const out = await parseFile(new File(["Email,Phone\na@x.com,1\n"], "ok.csv"));
    expect(out.ok && out.note).toBeFalsy();
  });
});
