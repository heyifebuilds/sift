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
