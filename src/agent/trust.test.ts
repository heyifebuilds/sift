// Second end-to-end round: places Sift answered without a warning, or did
// something it said it wouldn't. Each answer here is worked out by hand.
import { afterAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFix, dryRunFix } from "./fix";
import { countFile } from "./count";
import { duckCount } from "./duck";
import { email } from "./formats";
import { readTableSync } from "./read";
import type { Rules } from "./types";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function tmp(name: string, bytes: Buffer | string): string {
  const dir = mkdtempSync(join(tmpdir(), "sift-trust-"));
  dirs.push(dir);
  const p = join(dir, name);
  writeFileSync(p, bytes);
  return p;
}
async function bothCount(path: string, req: any) {
  const mem = countFile(path, {}, req).where!;
  const duck = (await duckCount({ type: "file", path }, {}, req)).where!;
  expect(duck.count).toBe(mem.count);
  expect(duck.sum).toEqual(mem.sum);
  expect(duck.warnings).toEqual(mem.warnings);
  return mem;
}

describe("apply always needs the matching dry run", () => {
  // No report_only_on_first_run in these rules: the check is not optional.
  const rules: Rules = { row_id_field: "sku", hands_off: ["sku"], guardrails: { stop_if_share_of_rows_changed_over: 0.95 } };
  const PRICES = fileURLToPath(new URL("../../test-data/price_list.csv", import.meta.url));
  const spec = (value: string) => ({ column: "price", params: { op: "add", value } });

  it("no dryRunId: stopped, nothing written", () => {
    const file = tmp("price_list.csv", readFileSync(PRICES));
    const a = applyFix(file, "number", rules, spec("+5%"));
    expect(a.status).toBe("stopped");
    expect(a.filesWritten).toEqual([]);
  });
  it("a dryRunId from +5% can't apply +50%", () => {
    const file = tmp("price_list.csv", readFileSync(PRICES));
    const d = dryRunFix(file, "number", rules, spec("+5%"));
    expect(applyFix(file, "number", rules, { ...spec("+50%"), dryRunId: d.dryRunId }).status).toBe("stopped");
    expect(applyFix(file, "number", rules, { ...spec("+5%"), dryRunId: d.dryRunId }).status).toBe("applied");
  });
});

describe("Excel number cells are the stored value, not the display", () => {
  // 12.345 shown as 12.35, 1234.5 shown as £1,234.50, -3.005 shown as -3.
  // Stored total: 12.345 + 1234.5 - 3.005 = 1243.84.
  const ws = XLSX.utils.aoa_to_sheet([["sku", "cost"], ["A", 12.345], ["B", 1234.5], ["C", -3.005]]);
  ws.B2.z = "0.00";
  ws.B3.z = '"£"#,##0.00';
  ws.B4.z = "0";
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  const path = tmp("costs.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));

  it("reads 12.345, £1,234.50 (shown in full, nothing lost), -3.005", () => {
    expect(readTableSync(path).rows.map((r) => r[1])).toEqual(["12.345", "£1,234.50", "-3.005"]);
  });
  it("sums to 1243.84 on both engines", async () => {
    expect((await bothCount(path, { sum: "cost" })).sum).toMatchObject({ total: 1243.84, values: 3 });
  });
});

describe("a Windows-1252 CSV keeps its accents", () => {
  // "Nom,Prénom,Prix\nDupont,Élodie,€5\nMüller,Jürgen,€7\n" in Windows-1252:
  // é=E9 É=C9 ü=FC €=80. Read as UTF-8 these all became U+FFFD.
  const text = "Nom,Prénom,Ville\nDupont,Élodie,Besançon\nMüller,Jürgen,München\n";
  const path = tmp("latin.csv", Buffer.from(text, "latin1"));

  it("the in-memory engine reads the accents", () => {
    const ds = readTableSync(path);
    expect(ds.columns).toEqual(["Nom", "Prénom", "Ville"]);
    expect(ds.rows).toEqual([["Dupont", "Élodie", "Besançon"], ["Müller", "Jürgen", "München"]]);
  });
  it("both engines count Élodie once", async () => {
    expect((await bothCount(path, { where: { field: "Prénom", op: "eq", value: "Élodie" } })).count).toBe(1);
  });
  it("the browser cleaner reads it and says how", async () => {
    const { parseFile } = await import("../lib/parse");
    const out = await parseFile(new File([readFileSync(path)], "latin.csv"));
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.dataset.rows[0]).toEqual(["Dupont", "Élodie", "Besançon"]);
      expect(out.note).toMatch(/Windows-1252/);
    }
  });
  it("0x80 is the euro sign, as Windows writes it", () => {
    const p = tmp("euro.csv", Buffer.from([0x61, 0x0a, 0x80, 0x35, 0x0a]));
    expect(readTableSync(p).rows).toEqual([["€5"]]);
  });
});

describe("an empty CSV is an error on both engines", () => {
  it("duckdb no longer invents a column", async () => {
    const p = tmp("empty.csv", "");
    expect(() => countFile(p, {}, {})).toThrow(/empty/);
    await expect(duckCount({ type: "file", path: p }, {}, {})).rejects.toThrow(/empty/);
  });
});

describe("the agent's email fix never guesses", () => {
  it.each([
    ["frank@@x.com", "more than one @"],
    ["gail@x .com", "a space inside the address"],
    ["jane at acme dot com", "no @"],
  ])("%s is flagged (%s)", (v, reason) => {
    expect(email.check(v)).toEqual({ status: "flag", reason });
  });
  it.each([
    ["mike @ gmail.com", "mike@gmail.com"],
    ["hannah@twilio,com", "hannah@twilio.com"],
    [" Ann@Example.com ", "ann@example.com"],
  ])("%s is fixed to %s", (v, fixed) => {
    expect(email.check(v)).toEqual({ status: "fixable", fixed });
  });
});

describe("a sum over more than one currency warns", () => {
  // $100.00 + £100.00 + €100.00 + 1.50 = 301.5, but it is not a total in any currency.
  const path = tmp("mixed.csv", "id,amt\n1,$100.00\n2,£100.00\n3,€100.00\n4,1.50\n");
  it("both engines add 301.5 and say why that's not a real total", async () => {
    const w = await bothCount(path, { sum: "amt" });
    expect(w.sum).toMatchObject({ total: 301.5, values: 4 });
    expect(w.warnings).toEqual([
      "amt has values in more than one currency ($ £ €). The sum adds them as plain numbers, so it is not a total in any one currency. Count or sum each currency separately.",
    ]);
  });
  it("one currency: no warning", async () => {
    const p = tmp("gbp.csv", "id,amt\n1,£1.00\n2,£2.00\n");
    expect((await bothCount(p, { sum: "amt" })).warnings).toEqual([]);
  });
});

describe("round 3: email shapes that are not addresses", () => {
  it.each([
    ["jo.@site.com", "not an email address shape"],
    [".jo@site.com", "not an email address shape"],
    ["jo..x@site.com", "not an email address shape"],
    ["jo@-site.com", "not an email address shape"],
    ["jo@site.c", "not an email address shape"],
    ["jo@site,co,uk", "the domain has no dot"],
  ])("%s is flagged", (v, reason) => {
    expect(email.check(v)).toEqual({ status: "flag", reason });
  });
  it.each(["jo@site.co.uk", "jo.x@sub-domain.example.com", "zoë@exämple.de", "a@b.xn--p1ai"])("%s is fine", (v) => {
    expect(email.check(v)).toEqual({ status: "standard" });
  });
});

describe("round 3: a dry run covers what apply will write", () => {
  // set_if with older_than_days 30. as_of 2026-11-01: rows A (2026-09-01) and
  // B (2026-08-01) are older; C (2026-10-20) is not. Moving as_of to
  // 2027-06-01 makes C older too, so apply would write 3, not the 2 approved.
  const csv = "id,last,flag\nA,2026-09-01,\nB,2026-08-01,\nC,2026-10-20,\n";
  const spec = { column: "flag", params: { where: { field: "last", op: "older_than_days", value: 30 }, value: "stale" } };
  const rules = (asOf: string): Rules => ({ row_id_field: "id", hands_off: ["id"], as_of: asOf, guardrails: { stop_if_share_of_rows_changed_over: 1 } } as Rules);
  it("the old dryRunId stops when as_of changed", () => {
    const file = tmp("stale.csv", csv);
    const d = dryRunFix(file, "set_if", rules("2026-11-01"), spec);
    expect(d.wouldChange).toBe(2);
    expect(applyFix(file, "set_if", rules("2027-06-01"), { ...spec, dryRunId: d.dryRunId }).status).toBe("stopped");
    expect(applyFix(file, "set_if", rules("2026-11-01"), { ...spec, dryRunId: d.dryRunId })).toMatchObject({ status: "applied", rowsChanged: 2 });
  });
});

describe("round 3: blank dates are reported in a match too", () => {
  // left: 5 rows, 3 blank `last`; older than 30 days of 2026-11-01: L1 only.
  const left = tmp("l.csv", "id,last,amount\nL1,2026-01-01,10\nL2,,20\nL3,,30\nL4,2026-10-25,40\nL5,,50\n");
  const right = tmp("r.csv", "id\nL1\n");
  it("both engines say 3 are blank", async () => {
    const { matchFiles } = await import("./match");
    const { duckMatch } = await import("./duck");
    const checks = [{ name: "stale", rows: "left" as const, where: { field: "left.last", op: "older_than_days" as const, value: 30 } }];
    const mem = matchFiles({ left: { file: left, key: "id" }, right: { file: right, key: "id" }, asOf: "2026-11-01", checks });
    const duck = await duckMatch({ left: { source: { type: "file", path: left }, key: "id" }, right: { source: { type: "file", path: right }, key: "id" }, asOf: "2026-11-01", checks });
    expect(mem.checks[0].count).toBe(1);
    expect(mem.checks[0].warnings).toEqual([expect.stringMatching(/^left\.last: 3 value\(s\) are blank\./)]);
    expect(duck.checks[0].warnings).toEqual(mem.checks[0].warnings);
  });
});

describe("round 3: dates that could be day first or month first", () => {
  // 10/03/2026 and 03/10/2026 could be either; 10/25/2026 only works month first.
  const p = tmp("amb.csv", "id,d\n1,10/03/2026\n2,10/25/2026\n3,03/10/2026\n4,2026-10-20\n");
  it("both engines warn, and say the column looks month first", async () => {
    const w = await bothCount(p, { where: { field: "d", op: "within_days", value: 30 }, asOf: "2026-11-01" });
    expect(w.warnings).toEqual([
      "d: 2 value(s) could be day first or month first (written like 03/04/2026, which is 3 April or 4 March), and Sift read them day first. The same column has 1 value(s) that only work month first (written like 10/25/2026), so the column is probably month first and those 2 may be read wrong. To be sure, fix the column with date_format and the order the person confirms, then count again.",
    ]);
  });
  it("ISO dates: no warning", async () => {
    const q = tmp("iso.csv", "id,d\n1,2026-10-03\n2,2026-10-25\n");
    expect((await bothCount(q, { where: { field: "d", op: "within_days", value: 30 }, asOf: "2026-11-01" })).warnings).toEqual([]);
  });
});

describe("round 4: Excel IDs with leading zeros and error cells", () => {
  // A2 = 417 shown as 000417; A3 = 1234.5 shown as £1,234.50; A4 = 12.345
  // shown as 12.35 (rounds, so the stored value is used); A5 = #DIV/0!.
  const ws = XLSX.utils.aoa_to_sheet([["v"], [417], [1234.5], [12.345], [0]]);
  ws.A2.z = "000000";
  ws.A3.z = '"£"#,##0.00';
  ws.A4.z = "0.00";
  ws.A5 = { t: "e", v: 0x07, w: "#DIV/0!" };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  const path = tmp("ids.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  it("keeps 000417 and £1,234.50, reads 12.345 in full, keeps #DIV/0!", () => {
    expect(readTableSync(path).rows.map((r) => r[0])).toEqual(["000417", "£1,234.50", "12.345", "#DIV/0!"]);
  });
});

describe("round 4: the agent profile says how a file was read", () => {
  it("other sheets, Windows-1252 and duplicate headers, on both engines", async () => {
    const { profileFile } = await import("./profile");
    const { duckProfile } = await import("./duck");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["id", "id"], ["A", "B"]]), "Data");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["x"]]), "Notes");
    const xl = tmp("two.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const mem = profileFile(xl);
    expect(mem.notes).toEqual([
      'This workbook has more than one sheet. Sift read "Data" (the first one Excel shows); not read: "Notes". To use another, move it to the front in Excel or save it as its own file.',
      "More than one column is called “id”. Fixes, mapping and counts can mix them up, so rename one in the source file before you rely on the result.",
    ]);
    expect((await duckProfile({ type: "file", path: xl })).notes).toEqual(mem.notes);
    const latin = tmp("l.csv", Buffer.from("Nom\nZoë\n", "latin1"));
    expect(profileFile(latin).notes?.[0]).toMatch(/Windows-1252/);
    expect((await duckProfile({ type: "file", path: latin })).notes?.[0]).toMatch(/Windows-1252/);
  });
});

describe("round 4 (agent): JSON numbers, hidden sheets, 1904 dates, scientific notation", () => {
  it("JSON IDs above 2^53 stay themselves and match a CSV", async () => {
    const { matchFiles } = await import("./match");
    const { duckMatch } = await import("./duck");
    const csv = tmp("donors.csv", "donor_id\n9007199254740993\n9007199254740995\n9007199254740992\n9007199254740996\n");
    const json = tmp("gifts.json", '[{"donor_id": 9007199254740993},{"donor_id": 9007199254740995},{"donor_id": 9007199254740992},{"donor_id": 9007199254740996}]');
    const req = { left: { file: csv, key: "donor_id" }, right: { file: json, key: "donor_id" } };
    expect(matchFiles(req)).toMatchObject({ matched: 4, leftOnly: 0, rightOnly: 0 });
    const d = await duckMatch({ left: { source: { type: "file", path: csv }, key: "donor_id" }, right: { source: { type: "file", path: json }, key: "donor_id" } });
    expect(d).toMatchObject({ matched: 4, leftOnly: 0, rightOnly: 0 });
  });
  it("JSON and JSON Lines sums keep 1e21, 0.0000001 and 17 digits", async () => {
    // 0.0000001 + 12345678901234567.89 + 1e21 + 25.10 + "25.10" = 1000012345678901234618.0900001
    const body = [0.0000001, "12345678901234567.89", "1e21", "25.10", '"25.10"', "null"];
    const json = tmp("a.json", `[${body.map((v) => `{"amount": ${v}}`).join(",")}]`);
    const jsonl = tmp("a.jsonl", body.map((v) => `{"amount": ${v}}`).join("\n"));
    for (const p of [json, jsonl]) {
      const w = await bothCount(p, { sum: "amount" });
      // The {"amount": null} record is an empty row, which Sift drops: nothing to skip.
      expect(w.sum).toMatchObject({ totalExact: "1000012345678901234618.0900001", values: 5, skipped: 0 });
    }
  });
  it("CSV 1.5E+3 and 2e-7 add exactly", async () => {
    const p = tmp("sci.csv", "v\n1.5E+3\n2e-7\n");
    expect((await bothCount(p, { sum: "v" })).sum).toMatchObject({ total: 1500.0000002, values: 2 });
  });
  it("a hidden first sheet is skipped, and said", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["amount"], [999999]]), "old_draft");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["amount"], [225]]), "Final");
    wb.Workbook = { Sheets: [{ name: "old_draft", Hidden: 1 }, { name: "Final", Hidden: 0 }] } as any;
    const p = tmp("hidden.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const ds = readTableSync(p);
    expect(ds.rows).toEqual([["225"]]);
    expect(ds.notes?.[0]).toMatch(/Sift read "Final".*hidden, not read: "old_draft"/);
  });
  it("a 1904-date workbook reads 15 November 2026 as itself", () => {
    // 2026-11-15 is serial 46341 in the 1900 system, 44879 (46341 - 1462) in 1904.
    const ws = XLSX.utils.aoa_to_sheet([["renewal"], [44879]]);
    ws.A2.z = "yyyy-mm-dd";
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "S");
    wb.Workbook = { WBProps: { date1904: true } } as any;
    const p = tmp("mac.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    expect(readTableSync(p).rows).toEqual([["2026-11-15"]]);
  });
});

describe("round 4 (agent): line endings, UTF-16, tabs, accents, limits, numbers", () => {
  it("mixed CRLF and LF: 4 rows, york once, both engines", async () => {
    const p = tmp("mixed.csv", "id,city\r\n1,leeds\n2,york\r\n3,bath\n4,hull\r\n");
    const w = await bothCount(p, { where: { field: "city", op: "eq", value: "york" } });
    expect(w).toMatchObject({ count: 1, of: 4 });
  });
  it("UTF-16 LE with a BOM reads as 2 columns, 2 rows", () => {
    const text = "name\tcity\r\nZoë\tKöln\r\nJosé\tMálaga\r\n";
    const p = tmp("u16.csv", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]));
    const ds = readTableSync(p);
    expect(ds.columns).toEqual(["name", "city"]);
    expect(ds.rows).toEqual([["Zoë", "Köln"], ["José", "Málaga"]]);
    expect(ds.notes?.[0]).toMatch(/UTF-16/);
  });
  it("a .tsv with commas inside values splits on tabs", () => {
    const p = tmp("c.tsv", "name\tnote\nAda\tone, two, three\nBen\tfour, five\n");
    expect(readTableSync(p).rows).toEqual([["Ada", "one, two, three"], ["Ben", "four, five"]]);
  });
  it("a semicolon file with quoted commas splits on semicolons", () => {
    const p = tmp("s.csv", 'name;note;city\n"Smith, Jo";"a, b";Leeds\n"Ng, Al";"c";York\n"Ode, Bo";"d, e, f";Bath\n');
    expect(readTableSync(p).rows).toEqual([["Smith, Jo", "a, b", "Leeds"], ["Ng, Al", "c", "York"], ["Ode, Bo", "d, e, f", "Bath"]]);
  });
  it("é as one character or e plus an accent is one duplicate once normalised", async () => {
    const p = tmp("nfd.csv", `email\njosé@x.com\njosé@x.com\n`);
    const c = countFile(p, {}, { duplicates: { fields: ["email"], normalise: ["trim", "lowercase"] } });
    expect(JSON.stringify(c)).toMatch(/"rows":1|"duplicateRows":1/);
  });
  it("a dry run judged under a 50% limit can't be applied under a looser rules file", () => {
    const PRICES = fileURLToPath(new URL("../../test-data/price_list.csv", import.meta.url));
    const file = tmp("p.csv", readFileSync(PRICES));
    const strict: Rules = { row_id_field: "sku", hands_off: ["sku"], guardrails: { stop_if_share_of_rows_changed_over: 0.05 } };
    const loose: Rules = { ...strict, guardrails: { stop_if_share_of_rows_changed_over: 0.99 } };
    const spec = { column: "price", params: { op: "add", value: "+5%" } };
    const d = dryRunFix(file, "number", strict, spec);
    expect(applyFix(file, "number", loose, { ...spec, dryRunId: d.dryRunId }).status).toBe("stopped");
  });
  it("a number test in a match says which values it couldn't read, both engines", async () => {
    const { matchFiles } = await import("./match");
    const { duckMatch } = await import("./duck");
    const l = tmp("inv.csv", "id,amount\n1,£1,234.50\n2,abc\n3,50\n4,1.234,56\n");
    // Quoted so the commas stay in the cell.
    writeFileSync(l, 'id,amount\n1,"£1,234.50"\n2,abc\n3,50\n4,"1.234,56"\n');
    const r = tmp("pay.csv", "id\n1\n2\n3\n4\n");
    const checks = [{ name: "big", rows: "left" as const, where: { field: "left.amount", op: "gt" as const, value: 100 } }];
    const mem = matchFiles({ left: { file: l, key: "id" }, right: { file: r, key: "id" }, checks });
    const duck = await duckMatch({ left: { source: { type: "file", path: l }, key: "id" }, right: { source: { type: "file", path: r }, key: "id" }, checks });
    expect(mem.checks[0].count).toBe(1); // £1,234.50 only
    expect(mem.checks[0].warnings).toEqual([expect.stringMatching(/^left\.amount: 2 value\(s\) are not numbers/)]);
    expect(duck.checks[0].count).toBe(1);
    expect(duck.checks[0].warnings).toEqual(mem.checks[0].warnings);
  });
});

describe("round 4 (agent): personal columns are recognised loosely", () => {
  it.each(["Customer Name", "surname", "E mail", "Mob", "Tel No", "Contact name", "email_address", "Full Name"])("%s is personal", async (c) => {
    const { PERSONAL } = await import("./profile");
    expect(PERSONAL.test(c)).toBe(true);
  });
  it.each(["Company Name", "Product name", "plan", "amount", "status", "file name", "Account Name"])("%s is not", async (c) => {
    const { PERSONAL } = await import("./profile");
    expect(PERSONAL.test(c)).toBe(false);
  });
});

describe("round 4 (agent): totals rows are said, not silently doubled", () => {
  it("a TOTAL row in a CSV: both engines warn on a sum", async () => {
    const p = tmp("inv.csv", "id,amount\n1,10\n2,20\nTOTAL,30\n");
    const w = await bothCount(p, { sum: "amount" });
    expect(w.sum).toMatchObject({ total: 60 }); // the file as it is: said, not hidden
    expect(w.warnings).toEqual([expect.stringMatching(/^Row 3 looks like a totals row/)]);
  });
  it("an Excel =SUM row: warned", async () => {
    const ws = XLSX.utils.aoa_to_sheet([["sku", "qty"], ["A", 5], ["B", 13]]);
    ws.A4 = { t: "s", v: "" };
    ws.B4 = { t: "n", v: 18, f: "SUM(B2:B3)" };
    ws["!ref"] = "A1:B4";
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "S");
    const p = tmp("stock.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
    const w = await bothCount(p, { sum: "qty" });
    expect(w.warnings.join(" ")).toMatch(/adds up other rows/);
  });
});

describe("round 4 (agent): date_format never reads against the order given", () => {
  const rules: Rules = { row_id_field: "id", hands_off: ["id"], guardrails: { stop_if_share_of_rows_changed_over: 1 } };
  it("12/13/2026 under day_first is flagged, 03/04/2026 becomes 3 April", () => {
    const p = tmp("due.csv", "id,due\n1,03/04/2026\n2,12/13/2026\n3,25/12/2026\n");
    const d = dryRunFix(p, "date_format", rules, { column: "due", params: { to: "YYYY-MM-DD", order: "day_first" } });
    expect(d).toMatchObject({ wouldChange: 2, flagged: 1 });
    expect(d.flagReasons).toEqual({ "only works month first, but the order given is day_first": 1 });
  });
});

describe("round 4 (agent): equals says what it missed by case or spaces", () => {
  it("3 rows are open, Open, OPEN or ' open': both engines count 1 and warn about 3", async () => {
    const p = tmp("st.csv", 'id,status\n1,open\n2,Open\n3,OPEN\n4," open"\n5,closed\n');
    const w = await bothCount(p, { where: { field: "status", op: "eq", value: "open" } });
    expect(w.count).toBe(1);
    expect(w.warnings).toEqual([
      'status: 3 value(s) match "open" only when case or spaces are ignored, so they are not counted as equal. If they mean the same, compare with "in" listing each spelling, or tidy the column first.',
    ]);
  });
});

describe("replay: a Chinese Excel export in GBK with full-width commas", () => {
  it("reads 3 columns of Chinese, not one garbled column", () => {
    const { TextEncoder: _ } = globalThis as any;
    // 姓名，手机，备注 / 张三，13800007919，VIP客户 in GB18030 bytes.
    const gb = (s: string) => {
      const map: Record<string, number[]> = {
        "姓": [0xd0, 0xd5], "名": [0xc3, 0xfb], "手": [0xca, 0xd6], "机": [0xbb, 0xfa], "备": [0xb1, 0xb8], "注": [0xd7, 0xa2],
        "张": [0xd5, 0xc5], "三": [0xc8, 0xfd], "客": [0xbf, 0xcd], "户": [0xbb, 0xa7], "，": [0xa3, 0xac], "李": [0xc0, 0xee], "四": [0xcb, 0xc4],
      };
      return [...s].flatMap((c) => map[c] ?? [c.charCodeAt(0)]);
    };
    const p = tmp("cn.csv", Buffer.from(gb("姓名，手机，备注\n张三，13800007919，VIP客户\n李四，13900001111，客户\n")));
    const ds = readTableSync(p);
    expect(ds.columns).toEqual(["姓名", "手机", "备注"]);
    expect(ds.rows).toEqual([["张三", "13800007919", "VIP客户"], ["李四", "13900001111", "客户"]]);
    expect(ds.notes?.[0]).toMatch(/GBK\/GB18030/);
  });
  it("a Chinese mobile is never turned into a +1 number", async () => {
    const { normalizePhone } = await import("../lib/normalize");
    expect(normalizePhone("13800007919")).toBe("13800007919");
    expect(normalizePhone("1-555-234-5678")).toBe("+15552345678");
  });
});
