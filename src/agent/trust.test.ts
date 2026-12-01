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

  it("reads 12.345, 1234.5, -3.005", () => {
    expect(readTableSync(path).rows.map((r) => r[1])).toEqual(["12.345", "1234.5", "-3.005"]);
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
