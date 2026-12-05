// The two engines must read a messy CSV the same way. Each file here broke
// one of them, or made them disagree, in the audit of 4 Dec 2026.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { profileFile } from "./profile";
import { countFile } from "./count";
import { duckCount, duckProfile, readCsvNativelyOver } from "./duck";

const dir = mkdtempSync(join(tmpdir(), "sift-parity-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NASTY: Record<string, string> = {
  "blank lines inside": "id,name,v\n1,a,10\n\n2,b,20\n\n\n3,c,30\n",
  "whitespace-only last line": "id,name,v\n1,a,10\n2,b,20\n   \n",
  "whitespace-only line inside": "id,name,v\n1,a,10\n  \n2,b,20\n",
  "extra cells on a row": "id,name,v\n1,a,10,extra,more\n2,b,20\n",
  "short rows": "id,name,v\n1,a\n2\n3,c,30\n",
  "stray quote in a cell": 'id,name,v\n1,a "the" b,10\n2,5" pipe,20\n3,c,30\n',
  "quoted newline": 'id,name,v\n1,"line one\nline two",10\n2,b,20\n',
  "quoted comma and doubled quote": 'id,name,v\n1,"a, ""b""",10\n2,b,20\n',
  "CRLF endings": "id,name,v\r\n1,a,10\r\n2,b,20\r\n",
  "lone CR endings": "id,name,v\r1,a,10\r2,b,20\r",
  "mixed endings": "id,name,v\r\n1,a,10\n2,b,20\r\n3,c,30\n",
  "duplicate headers": "id,name,name,v\n1,a,x,10\n2,b,y,20\n",
  "empty header": "id,,v\n1,a,10\n2,b,20\n",
  "headers with spaces": " id , name ,v\n1,a,10\n2,b,20\n",
  "no trailing newline": "id,name,v\n1,a,10\n2,b,20",
  "BOM": "﻿id,name,v\n1,a,10\n2,b,20\n",
  "one column": "name\na\n\nb\n",
  "all blank row of commas": "id,name,v\n1,a,10\n,,\n2,b,20\n,,\n",
  "semicolons": "id;name;v\n1;a;10\n2;b;20\n",
  "tabs": "id\tname\tv\n1\ta\t10\n2\tb\t20\n",
  "numbers that look like text": "id,name,v\n1,a,£10\n2,b,(20)\n3,c,n/a\n",
};

describe("both engines read a messy CSV the same way", () => {
  for (const [what, text] of Object.entries(NASTY)) {
    it(what, async () => {
      const p = join(dir, `${what.replace(/\W+/g, "_")}.csv`);
      writeFileSync(p, text);
      const m = profileFile(p);
      const d = await duckProfile({ type: "file", path: p });
      expect(d.rows).toBe(m.rows);
      expect(d.columnNames).toEqual(m.columnNames);
      expect({ ...d, engine: undefined }).toEqual({ ...m, engine: undefined });
      const field = m.columnNames[m.columnNames.length - 1];
      const ask = { where: { field, op: "gte" as const, value: 15 }, missing: [m.columnNames[0]] };
      const mc = countFile(p, {}, ask);
      const dc = await duckCount({ type: "file", path: p }, {}, ask);
      expect(dc.where!.count).toBe(mc.where!.count);
      expect(dc.missing).toEqual(mc.missing);
    });
  }
});

describe("DuckDB's own reader, used for files too big for memory", () => {
  it("gives the same profile and counts as the in-memory engine on a well-formed file", async () => {
    const lines = ["id,name,v"];
    for (let i = 1; i <= 500; i++) lines.push(`${i},"n ${i}, x",${i % 7 === 0 ? "" : `£${i}.50`}`);
    const p = join(dir, "clean.csv");
    writeFileSync(p, lines.join("\r\n") + "\r\n");
    const old = readCsvNativelyOver(0);
    try {
      const m = profileFile(p);
      const d = await duckProfile({ type: "file", path: p });
      expect({ ...d, engine: undefined }).toEqual({ ...m, engine: undefined });
      const ask = { where: { field: "v", op: "gte" as const, value: 250 }, missing: ["v"] };
      const dc = await duckCount({ type: "file", path: p }, {}, ask);
      expect(dc.where!.count).toBe(countFile(p, {}, ask).where!.count);
      expect(dc.missing).toEqual(countFile(p, {}, ask).missing);
    } finally {
      readCsvNativelyOver(old);
    }
  });
});
