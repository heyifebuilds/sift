// Rebuild test-data/formats/: the three answer-key CSVs saved as Excel, JSON,
// JSON Lines and Parquet. Every value is written as text, exactly as it reads
// in the CSV, so each format must give the same answer-key numbers.
// Run: node scripts/make-format-fixtures.mjs
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { DuckDBInstance } from "@duckdb/node-api";

const root = fileURLToPath(new URL("..", import.meta.url));
const names = ["crm_companies", "product_accounts", "comms_contacts"];
const db = await DuckDBInstance.create(":memory:");
const con = await db.connect();

for (const name of names) {
  const text = readFileSync(`${root}test-data/${name}.csv`, "utf8");
  const rows = Papa.parse(text, { skipEmptyLines: true }).data;
  const [header, ...body] = rows;
  const objects = body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
  const out = `${root}test-data/formats/${name}`;

  const sheet = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((v) => ({ t: "s", v }))));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Sheet1");
  writeFileSync(`${out}.xlsx`, XLSX.write(book, { type: "buffer", bookType: "xlsx" }));

  writeFileSync(`${out}.json`, JSON.stringify(objects, null, 1) + "\n");
  writeFileSync(`${out}.jsonl`, objects.map((o) => JSON.stringify(o)).join("\n") + "\n");

  const cols = "{" + header.map((h) => `'${h}': 'VARCHAR'`).join(", ") + "}";
  rmSync(`${out}.parquet`, { force: true });
  await con.run(`COPY (SELECT * FROM read_json('${out}.jsonl', format = 'newline_delimited', columns = ${cols})) TO '${out}.parquet' (FORMAT parquet)`);
  console.log(name, body.length, "rows");
}
