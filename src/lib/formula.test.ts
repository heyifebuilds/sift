import { describe, expect, it } from "vitest";
import { applyOps } from "./fixes";
import { makesFormula, opensAsFormula } from "./formula";

describe("spreadsheet formulas", () => {
  it("knows what a spreadsheet would run", () => {
    for (const v of ["=1+1", "@SUM(A1)", "+cmd|x!A1", "-HYPERLINK(\"x\")", "\t=1"]) expect(opensAsFormula(v), v).toBe(true);
    for (const v of ["+44 7911 123456", "-5.00", "-£5.00", "+12%", " =1+1", "a=b", ""]) expect(opensAsFormula(v), v).toBe(false);
  });
  it("only a change from plain to live counts", () => {
    expect(makesFormula(" =1+1", "=1+1")).toBe(true);
    expect(makesFormula("=1+1 ", "=1+1")).toBe(false);
  });
  it("the cleaner's trim leaves such a cell alone and trims the rest", () => {
    const out = applyOps({ columns: ["v"], rows: [[" =HYPERLINK(\"http://example.invalid\")"], [" ok "]] }, [{ id: "t", type: "trim_whitespace", columnIndex: 0 }]);
    expect(out.dataset.rows).toEqual([[" =HYPERLINK(\"http://example.invalid\")"], ["ok"]]);
  });
});

describe("safeCell", () => {
  it("puts a ' before what would run, and leaves numbers and phones alone", async () => {
    const { safeCell, safeRows } = await import("./formula");
    expect(safeCell("=1+1")).toBe("'=1+1");
    expect(safeCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(safeCell("+cmd|x!A1")).toBe("'+cmd|x!A1");
    for (const v of ["+44 7911 123456", "-5.00", "plain", ""]) expect(safeCell(v)).toBe(v);
    expect(safeRows([["=a", "b"]])).toEqual([["'=a", "b"]]);
  });
});
