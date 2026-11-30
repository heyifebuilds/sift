// Rebuild the guide fixtures that are not CSV: two stock sheets and a
// purchase order sheet as Excel, and the support tickets as Parquet and JSON.
// Unlike make-format-fixtures.mjs, numbers are written as real numbers (Excel
// number cells, Parquet INTEGER/DATE/VARCHAR columns, JSON numbers), the way
// a person's own files arrive. The CSV next to each one in test-data/ holds the
// same rows. Run: node scripts/make-guide-format-fixtures.mjs
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { DuckDBInstance } from "@duckdb/node-api";

const root = fileURLToPath(new URL("..", import.meta.url));
const isNumber = (v) => /^-?\d+(\.\d+)?$/.test(v);
const read = (name) => Papa.parse(readFileSync(`${root}test-data/${name}.csv`, "utf8"), { skipEmptyLines: true }).data;

for (const name of ["stock_on_record", "stock_count_warehouse", "purchase_orders"]) {
  const [header, ...body] = read(name);
  const cells = [header.map((v) => ({ t: "s", v })), ...body.map((r) => r.map((v) => (isNumber(v) ? { t: "n", v: Number(v) } : { t: "s", v })))];
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(cells), "Sheet1");
  writeFileSync(`${root}test-data/formats/${name}.xlsx`, XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
  console.log(name, body.length, "rows");
}

{
  const name = "support_tickets";
  const [header, ...body] = read(name);
  const objects = body.map((r) => Object.fromEntries(header.map((h, i) => [h, h === "ticket_id" ? Number(r[i]) : r[i]])));
  writeFileSync(`${root}test-data/formats/${name}.json`, JSON.stringify(objects, null, 1) + "\n");
  const out = `${root}test-data/formats/${name}.parquet`;
  rmSync(out, { force: true });
  const db = await DuckDBInstance.create(":memory:");
  const con = await db.connect();
  await con.run(`COPY (SELECT * FROM read_csv('${root}test-data/${name}.csv', header = true, columns = {'ticket_id': 'INTEGER', 'opened': 'DATE', 'channel': 'VARCHAR', 'category': 'VARCHAR', 'priority': 'VARCHAR', 'status': 'VARCHAR', 'customer_email': 'VARCHAR'})) TO '${out}' (FORMAT parquet)`);
  console.log(name, body.length, "rows");
}
