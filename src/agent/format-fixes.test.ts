// Postcode and company name fixes that came out wrong or were held back for
// no reason: a correct Irish Eircode flagged as bad, a letter O where a digit
// must be, a full stop after a postcode, and T/A or a word in brackets losing
// its capital. All data here is made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companyNameCase, recaseCompanyName, ukPostcode } from "./formats";
import { applyFix, dryRunFix, undoFix } from "./fix";

const dir = mkdtempSync(join(tmpdir(), "sift-formats-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const fixed = (v: string) => { const r = ukPostcode.check(v); return r.status === "fixable" ? r.fixed : r.status; };

describe("postcode: Irish Eircodes are real postcodes", () => {
  it("takes an Eircode in standard form as standard", () => {
    for (const v of ["A65 F4E2", "D02 X285", "D6W 1234", "T12 AC34"]) expect(ukPostcode.check(v).status).toBe("standard");
  });
  it("fixes an Eircode's case and spacing", () => {
    expect(fixed("a65f4e2")).toBe("A65 F4E2");
    expect(fixed("D02  x285")).toBe("D02 X285");
  });
  it("still flags a routing key no Eircode uses", () => {
    expect(ukPostcode.check("B65 F4E2").status).toBe("flag");
  });
});

describe("postcode: fixes that have one right answer", () => {
  it("reads a letter O as zero where the last part must start with a digit", () => {
    expect(fixed("LS1 OAP")).toBe("LS1 0AP");
    expect(fixed("sw1a oaa")).toBe("SW1A 0AA");
    expect(ukPostcode.describeChange!("LS1 OAP", "LS1 0AP").from).toMatch(/a letter O for a zero/);
  });
  it("leaves an O anywhere else flagged, where it would be a guess", () => {
    expect(ukPostcode.check("LSO 4AP").status).toBe("flag");
  });
  it("takes a full stop or comma off the ends", () => {
    expect(fixed("BA1 1AA.")).toBe("BA1 1AA");
    expect(fixed("M1 1AE,")).toBe("M1 1AE");
    expect(ukPostcode.describeChange!("BA1 1AA.", "BA1 1AA").from).toMatch(/full stop or comma/);
  });
  it("keeps what it did before", () => {
    expect(ukPostcode.check("LS1 4AP").status).toBe("standard");
    expect(ukPostcode.check(" LS1 4AP ").status).toBe("standard");
    expect(fixed("ls14ap")).toBe("LS1 4AP");
    for (const v of ["HELLO", "N/A", "12345", "LS1", "O"]) expect(ukPostcode.check(v).status).toBe("flag");
  });
  it("fixes, writes a receipt and undoes exactly", () => {
    const job = join(dir, "job"); const out = join(job, "out"); mkdirSync(out, { recursive: true });
    const file = join(job, "stores.csv");
    const text = "id,store,postcode\n1,Leeds,LS1 OAP\n2,Bath,BA1 1AA.\n3,Cork,T12 AC34\n4,York,YO1 7HH\n5,Hull,not known\n";
    writeFileSync(file, text);
    const rules = { row_id_field: "id" };
    const dry = dryRunFix(file, "postcode", rules);
    expect(dry.wouldChange).toBe(2);
    expect(dry.flagged).toBe(1);
    expect(dry.alreadyFine).toBe(2);
    const done = applyFix(file, "postcode", rules, { dryRunId: dry.dryRunId, outputDir: out });
    if (done.status !== "applied") throw new Error("not applied");
    const after = readFileSync(done.outputPath, "utf8");
    expect(after).toBe(text.replace("LS1 OAP", "LS1 0AP").replace("BA1 1AA.", "BA1 1AA"));
    const undone = undoFix(done.receiptPath);
    expect(undone.matchesOriginal).toBe(true);
    expect(readFileSync(undone.restoredPath, "utf8")).toBe(text);
  });
});

describe("company name: a letter after a slash, bracket or full stop starts a word", () => {
  it("keeps T/A and a word in brackets in title case", () => {
    expect(recaseCompanyName("BLUEBELL T/A KETTLE STORES")).toBe("Bluebell T/A Kettle Stores");
    expect(recaseCompanyName("OAKWOOD (LEEDS 2310)")).toBe("Oakwood (Leeds 2310)");
    expect(recaseCompanyName("FERN [NORTH] LTD")).toBe("Fern [North] Ltd");
    expect(recaseCompanyName("A.B. FERN")).toBe("A.B. Fern");
  });
  it("keeps what it did before", () => {
    expect(recaseCompanyName("ABBOTT BAKERIES LTD")).toBe("Abbott Bakeries Ltd");
    expect(recaseCompanyName("O'NEILL & SONS")).toBe("O'Neill & Sons");
    expect(recaseCompanyName("SMITH-JONES AND CO")).toBe("Smith-Jones and Co");
    expect(recaseCompanyName("HSBC UK", ["UK"])).toBe("HSBC UK");
    expect(companyNameCase().check("Mixed Case Ltd").status).toBe("standard");
  });
  it("re-cases short words it can't tell from initials, unless keep_capitals names them", () => {
    expect(recaseCompanyName("AJS SUPPLIES")).toBe("Ajs Supplies");
    expect(recaseCompanyName("AJS SUPPLIES", ["AJS"])).toBe("AJS Supplies");
  });
});
