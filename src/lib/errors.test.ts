import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sent: { event: string; props?: Record<string, unknown> }[] = [];
vi.mock("./analytics", async (orig) => {
  const real = await orig<typeof import("./analytics")>();
  return { ...real, track: (event: string, props?: Record<string, unknown>) => sent.push({ event, props }) };
});

const { problemProps, reportProblem, resetProblemReporting, safeErrorName, safeExtension } = await import("./errors");

describe("problem reporting sends no user data", () => {
  beforeEach(() => {
    sent.length = 0;
    resetProblemReporting();
  });

  it("never sends the error message, the file name or exact row counts", () => {
    const err = new TypeError("Cannot read 'alice.smith@acme-corp.com' in row 4512 of Acme Customers Q3.csv");
    const props = problemProps("file_load_failed", err, { file: "Acme Customers Q3 (CONFIDENTIAL).csv", rows: 4512, stage: "load" });
    const text = JSON.stringify(props);
    expect(text).not.toMatch(/alice|acme|customers|confidential|4512/i);
    expect(props).toEqual({ kind: "file_load_failed", error_name: "TypeError", stage: "load", file_type: "csv", rows_band: "1k-5k" });
  });

  it("only sends standard error names", () => {
    expect(safeErrorName(new RangeError("x"))).toBe("RangeError");
    const odd = new Error("x");
    odd.name = "alice@acme.com";
    expect(safeErrorName(odd)).toBe("Other");
    expect(safeErrorName("a string thrown")).toBe("Other");
    expect(safeErrorName(undefined)).toBe("None");
  });

  it("only sends known file extensions", () => {
    expect(safeExtension("list.XLSX")).toBe("xlsx");
    expect(safeExtension("report.pdf")).toBe("pdf");
    expect(safeExtension("secret-plan.docx")).toBe("other");
    expect(safeExtension("no-extension")).toBe("other");
    expect(safeExtension(undefined)).toBeUndefined();
  });

  it("sends each kind once per page, and at most 10 problems", () => {
    reportProblem("render_crash", new Error("a"));
    reportProblem("render_crash", new Error("b"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({ event: "app_error", props: { kind: "render_crash", error_name: "Error" } });
    const kinds = ["uncaught", "unhandled_rejection", "file_load_failed", "file_too_large", "file_empty", "worker_crashed", "recompute_failed", "pdf_failed", "large_file_failed"] as const;
    for (const k of kinds) reportProblem(k);
    for (const k of kinds) reportProblem(k, new RangeError("again"));
    expect(sent).toHaveLength(10);
  });

  it("never throws, whatever it is given", () => {
    const hostile = { get name() { throw new Error("boom"); } };
    expect(() => reportProblem("uncaught", hostile)).not.toThrow();
  });
});

describe("call sites pass no message or file contents", () => {
  const root = join(__dirname, "..");
  for (const file of ["App.tsx", "LargeFileMode.tsx", "components/ErrorBoundary.tsx", "main.tsx"]) {
    it(file, () => {
      const src = readFileSync(join(root, file), "utf8");
      const calls = src.match(/reportProblem\([^;]*\);/g) ?? [];
      for (const c of calls) {
        expect(c).not.toMatch(/\.message|res\.error|\.rows\[|dataset\.columns|cells?\b/);
      }
    });
  }
});
