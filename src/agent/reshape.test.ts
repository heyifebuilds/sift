// sift_reshape: a supplier's room list into a booking form's layout.
// test-data/supplier_rooms.csv has 8 rows with one blank guest, a date that
// could be either way round (03/04/2026), "two" for nights, a room type the
// form doesn't allow (dbl) and a price with a pound sign. Expected counts are
// read off those rows by hand.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { sha256 } from "./fix";
import { loadRules } from "./rules";
import { reshape, type Mapping, type ReshapeReceipt } from "./reshape";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const SUPPLIER = at("supplier_rooms.csv");
const TEMPLATE = at("booking_form_template.csv");

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function workDir() {
  const dir = mkdtempSync(join(tmpdir(), "sift-reshape-"));
  dirs.push(dir);
  const file = join(dir, "supplier_rooms.csv");
  copyFileSync(SUPPLIER, file);
  return { dir, file };
}

const MAPPING: Mapping = {
  "Booking Reference": "Ref",
  "Lead Guest Name": "Guest",
  "Arrival Date": "Check-in",
  Nights: "No. of nights",
  "Room Type": "Room",
  "Nightly Rate": "Price per night",
  "Booking Channel": { value: "Agent" },
};

const EXPECTED = [
  "Booking Reference,Lead Guest Name,Arrival Date,Nights,Room Type,Nightly Rate,Booking Channel",
  "SUP-501,Ana Ruiz,2026-03-14,3,Double,£120.00,Agent",
  "SUP-502,Tom Hale,2026-03-16,2,Twin,95.00,Agent",
  "SUP-503,,2026-03-20,1,Single,75.00,Agent",
  "SUP-504,Sam Patel,03/04/2026,5,dbl,110.00,Agent",
  "SUP-505,Jo Kim,2026-04-05,2,Suite,240.00,Agent",
  "SUP-506,Raj Iyer,2026-04-09,4,Double,105.00,Agent",
  "SUP-507,Mia Cole,2026-04-11,two,Twin,95.00,Agent",
  "SUP-508,Ola Berg,2026-04-15,7,Double,98.50,Agent",
].join("\n") + "\n";

const GUESTS = /Ana Ruiz|Tom Hale|Sam Patel|Jo Kim|Raj Iyer|Mia Cole|Ola Berg|late arrival|anniversary/;

describe("without a mapping: a proposal only", () => {
  it("proposes from the column names, marks how sure it is, and writes nothing", async () => {
    const { dir, file } = workDir();
    const r = await reshape({ file, template: TEMPLATE });
    if (r.status !== "proposed") throw new Error("should propose");
    expect(r.mappingToConfirm).toEqual({
      "Booking Reference": null,
      "Lead Guest Name": "Guest",
      "Arrival Date": null,
      Nights: "No. of nights",
      "Room Type": "Room",
      "Nightly Rate": null,
      "Booking Channel": null,
    });
    expect(r.proposal.find((p) => p.target === "Lead Guest Name")).toMatchObject({ confidence: "low", reason: "similar" });
    expect(r.unusedSourceColumns).toEqual(["Ref", "Check-in", "Price per night", "Notes"]);
    expect(r.filesWritten).toEqual([]);
    expect(readdirSync(dir)).toEqual(["supplier_rooms.csv"]);
    expect(JSON.stringify(r)).not.toMatch(GUESTS);
  });

  it("an exact or known-alias header is proposed with high confidence", async () => {
    const r = await reshape({ file: SUPPLIER, templateColumns: ["Guest", "Email Address", "Notes"] });
    if (r.status !== "proposed") throw new Error("should propose");
    expect(r.proposal).toEqual([
      { target: "Guest", source: "Guest", confidence: "high", reason: "exact" },
      { target: "Email Address", source: null, confidence: null, reason: "none" },
      { target: "Notes", source: "Notes", confidence: "high", reason: "exact" },
    ]);
  });
});

describe("with the agreed mapping", () => {
  it("writes the new layout exactly, with a receipt, and leaves the source alone", async () => {
    const { file } = workDir();
    const before = readFileSync(file);
    const r = await reshape({ file, template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    expect(readFileSync(r.outputPath!, "utf8")).toBe(EXPECTED);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(r).toMatchObject({ rowsIn: 8, rowsOut: 8, blankTargets: [], unusedSourceColumns: ["Notes"] });
    const receipt: ReshapeReceipt = JSON.parse(readFileSync(r.receiptPath!, "utf8"));
    expect(receipt).toMatchObject({
      kind: "sift-reshape-receipt",
      source: { path: file, sha256: sha256(before), rows: 8 },
      template: { path: TEMPLATE, sha256: sha256(readFileSync(TEMPLATE)) },
      mapping: MAPPING,
      output: { path: r.outputPath, sha256: sha256(EXPECTED), rows: 8 },
      readiness: { ready: false, blockers: 1, warnings: 4 },
    });
    expect(JSON.stringify(r)).not.toMatch(GUESTS);
  });

  it("reports readiness as counts, with the source column and a fix for each", async () => {
    const r = await reshape({ file: SUPPLIER, template: TEMPLATE, mapping: MAPPING, checkOnly: true });
    if (r.status !== "checked") throw new Error("should check");
    expect(r.filesWritten).toEqual([]);
    expect(r.readiness.fromTemplateData).toBe(true);
    expect(r.readiness.issues.map((i) => [i.target, i.kind, i.rows, i.blocker, i.sourceColumn])).toEqual([
      ["Lead Guest Name", "required", 1, true, "Guest"],
      ["Arrival Date", "ambiguous_date", 1, false, "Check-in"],
      ["Nights", "type", 1, false, "No. of nights"],
      ["Room Type", "enum", 1, false, "Room"],
      ["Nightly Rate", "type", 1, false, "Price per night"],
    ]);
    expect(r.readiness.issues.find((i) => i.kind === "enum")!.suggestion).toMatch(/map_values/);
    expect(r.readiness.issues.find((i) => i.kind === "ambiguous_date")!.suggestion).toMatch(/date_format/);
    expect(JSON.stringify(r)).not.toMatch(/dbl|£120|two/);
  });

  it("the same source, template and mapping give the same file again", async () => {
    const { file } = workDir();
    const a = await reshape({ file, template: TEMPLATE, mapping: MAPPING });
    const b = await reshape({ file, template: TEMPLATE, mapping: MAPPING });
    if (a.status !== "written" || b.status !== "written") throw new Error("should write");
    expect(b.outputPath).toBe(a.outputPath);
    expect(b.receiptId).toBe(a.receiptId);
  });

  it("null leaves a target blank; a required target left blank is a blocker", async () => {
    const r = await reshape({ file: SUPPLIER, template: TEMPLATE, mapping: { ...MAPPING, "Booking Channel": null }, checkOnly: true });
    if (r.status !== "checked") throw new Error("should check");
    expect(r.blankTargets).toEqual(["Booking Channel"]);
    expect(r.readiness.issues.find((i) => i.target === "Booking Channel")).toMatchObject({ target: "Booking Channel", kind: "required", rows: 8, blocker: true, sourceColumn: null });
  });

  it("a fixed value with a comma is quoted", async () => {
    const { file } = workDir();
    const r = await reshape({ file, templateColumns: ["Ref", "Source"], mapping: { Ref: "Ref", Source: { value: "Supplier, March" } } });
    if (r.status !== "written") throw new Error("should write");
    expect(readFileSync(r.outputPath!, "utf8").split("\n")[1]).toBe('SUP-501,"Supplier, March"');
  });

  it("an Excel copy of the supplier sheet gives the same output", async () => {
    const { dir } = workDir();
    const xlsx = join(dir, "supplier_rooms.xlsx");
    const rows = readFileSync(SUPPLIER, "utf8").trim().split("\n").map((l) => l.split(","));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Rooms");
    writeFileSync(xlsx, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const r = await reshape({ file: xlsx, template: TEMPLATE, mapping: MAPPING });
    if (r.status !== "written") throw new Error("should write");
    expect(readFileSync(r.outputPath!, "utf8")).toBe(EXPECTED);
  });
});

describe("a mapping must be complete and exact", () => {
  const run = (mapping: unknown) => reshape({ file: SUPPLIER, template: TEMPLATE, mapping: mapping as Mapping });

  it("every target column must be named", async () => {
    const { "Nightly Rate": _, ...short } = MAPPING;
    await expect(run(short)).rejects.toThrow(/doesn't say where Nightly Rate comes from/);
  });
  it("a source column must exist", async () => {
    await expect(run({ ...MAPPING, Nights: "Nights" })).rejects.toThrow(/no column called Nights/);
  });
  it("a target the template doesn't have is refused", async () => {
    await expect(run({ ...MAPPING, Deposit: "Notes" })).rejects.toThrow(/Deposit, which the template doesn't have/);
  });
  it("a mapping value must be a column, null or {value}", async () => {
    await expect(run({ ...MAPPING, Nights: 3 })).rejects.toThrow(/must be a source column name, null/);
    await expect(run({ ...MAPPING, Nights: { value: "3", extra: 1 } })).rejects.toThrow(/must be a source column name, null/);
  });
  it("a template must name each column once", async () => {
    await expect(reshape({ file: SUPPLIER, templateColumns: ["A", "A"] })).rejects.toThrow(/names A twice/);
  });
  it("nothing is written when the mapping is refused", async () => {
    const { dir, file } = workDir();
    await expect(reshape({ file, template: TEMPLATE, mapping: { ...MAPPING, Nights: "Nights" } })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["supplier_rooms.csv"]);
  });
});

describe("saved mappings in the rules file", () => {
  it("saveAs stores the mapping, keeps a copy of the rules file, and mappingName reuses it", async () => {
    const { dir, file } = workDir();
    const rulesPath = join(dir, "rules.json");
    const original = '{\n  "as_of": "2026-11-01"\n}\n';
    writeFileSync(rulesPath, original);
    const first = await reshape({ file, template: TEMPLATE, mapping: MAPPING, saveAs: "booking_form" }, loadRules(rulesPath), rulesPath);
    if (first.status !== "written") throw new Error("should write");
    expect(first.savedMapping).toEqual({ name: "booking_form", rulesPath });
    expect(readFileSync(`${rulesPath}.before-booking_form.json`, "utf8")).toBe(original);
    const rules = loadRules(rulesPath);
    expect(rules.as_of).toBe("2026-11-01");
    expect(rules.mappings?.booking_form).toEqual({ columns: EXPECTED.split("\n")[0].split(","), mapping: MAPPING, template: TEMPLATE });

    // Next month: no template, no mapping, just the name.
    const again = await reshape({ file, mappingName: "booking_form" }, rules, rulesPath);
    if (again.status !== "written") throw new Error("should write");
    expect(readFileSync(again.outputPath!, "utf8")).toBe(EXPECTED);
    // The saved template still drives readiness: the same blocker and warnings.
    expect(again.readiness).toMatchObject({ fromTemplateData: true, blockers: 1, warnings: 4 });
  });

  it("refuses to overwrite a different saved mapping, or to use one on another layout", async () => {
    const { dir, file } = workDir();
    const rulesPath = join(dir, "rules.json");
    writeFileSync(rulesPath, "{}\n");
    await reshape({ file, template: TEMPLATE, mapping: MAPPING, saveAs: "booking_form", checkOnly: true }, loadRules(rulesPath), rulesPath);
    const changed = { ...MAPPING, "Booking Channel": { value: "Direct" } };
    await expect(reshape({ file, template: TEMPLATE, mapping: changed, saveAs: "booking_form", checkOnly: true }, loadRules(rulesPath), rulesPath))
      .rejects.toThrow(/already has a mapping called booking_form/);
    await expect(reshape({ file, templateColumns: ["Ref"], mappingName: "booking_form" }, loadRules(rulesPath), rulesPath))
      .rejects.toThrow(/not this template's layout/);
    await expect(reshape({ file, mappingName: "nope" }, loadRules(rulesPath), rulesPath)).rejects.toThrow(/no mapping called nope. Mappings: booking_form/);
  });

  it("saveAs needs a rules file, an agreed mapping and a plain name", async () => {
    await expect(reshape({ file: SUPPLIER, template: TEMPLATE, mapping: MAPPING, saveAs: "x" })).rejects.toThrow(/needs rules/);
    await expect(reshape({ file: SUPPLIER, template: TEMPLATE, saveAs: "x" }, {}, "/tmp/r.json")).rejects.toThrow(/needs mapping/);
    await expect(reshape({ file: SUPPLIER, template: TEMPLATE, mapping: MAPPING, saveAs: "../x" }, {}, "/tmp/r.json")).rejects.toThrow(/short name/);
    expect(existsSync("/tmp/r.json.before-x.json")).toBe(false);
  });
});
