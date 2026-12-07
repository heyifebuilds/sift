// JSON in the shapes code writes it, found without knowing the layout first.
// The rows-of-values file is a list of stores, each a fixed list of values
// with no names, one of them a list. All of it is made up.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTableSync } from "./read";
import { countFile } from "./count";
import { profileFile } from "./profile";
import { duckAvailable, duckCount } from "./duck";
import { checkRules } from "./rulescheck";
import { loadRules } from "./rules";

const dir = mkdtempSync(join(tmpdir(), "sift-json-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const write = (name: string, value: unknown) => {
  const p = join(dir, name);
  writeFileSync(p, typeof value === "string" ? value : JSON.stringify(value));
  return p;
};

// chain, owner, store, postcode, area, status, orders, manager, size, featured, account, tags, sales
const STORES = [
  ["Bluebell", "Bluebell Ltd", "Bluebell Leeds", "LS1 4AP", "North", "open", 12, "Sam", "L", 1, 501, [["sale", 3]], 900],
  ["Bluebell", "Bluebell Ltd", "Bluebell Leeds 2", "LS1 4AP", "North", "closed", 0, "Sam", "M", 0, 0, [], 0],
  ["Corner Shop", "Corner Shop", "Corner Shop York", "", "North", "closed", 0, "Ali", "S", 0, 502, [], 0],
  ["Corner Shop", "Corner Shop", "Corner Shop Hull", "", "North", "open", 4, "Ali", "M", 1, 502, [["event", 1, "2026-11-30"]], 120],
  ["Kettle & Co", "Kettle & Co", "Kettle & Co Bath", "BA1 1AA", "South", "open", 7, "Jo", "L", 1, 503, [], 300],
];

describe("JSON: rows of values with no names", () => {
  const p = write("stores.json", STORES);

  it("reads every row, with the columns named by position", () => {
    const ds = readTableSync(p);
    expect(ds.rows).toHaveLength(5);
    expect(ds.columns).toEqual(Array.from({ length: 13 }, (_, i) => `column_${i + 1}`));
    expect(ds.rows[0].slice(0, 4)).toEqual(["Bluebell", "Bluebell Ltd", "Bluebell Leeds", "LS1 4AP"]);
    expect(ds.notes?.[0]).toMatch(/named by position: column_1 is each row's first value, column_13 its last/);
  });

  it("keeps numbers as written and a list in a cell as compact JSON", () => {
    const row = readTableSync(p).rows[0];
    expect(row[6]).toBe("12");
    expect(row[11]).toBe('[["sale",3]]');
    expect(readTableSync(p).rows[1][11]).toBe("[]");
  });

  it("counts chain and postcode duplicates, blank postcodes and a status, with no CSV step", () => {
    const c = countFile(p, {}, {
      duplicates: { fields: ["column_1", "column_4"] },
      missing: ["column_4"],
      where: { field: "column_6", op: "eq", value: "open" },
    });
    expect(c.rows).toBe(5);
    expect(c.duplicates?.exact.duplicateRows).toBe(2);
    expect(c.missing.column_4).toBe(2);
    expect(c.where?.count).toBe(3);
  });

  it("tells the agent how it read the file, in the profile", () => {
    expect(profileFile(p).notes?.join(" ")).toMatch(/column_1 is each row's first value/);
  });

  it.skipIf(!duckAvailable())("gives the same counts on the DuckDB engine", async () => {
    const c = await duckCount({ type: "file", path: p }, {}, { duplicates: { fields: ["column_1", "column_4"] }, missing: ["column_4"] });
    expect(c.rows).toBe(5);
    expect(c.duplicates?.exact.duplicateRows).toBe(2);
    expect(c.missing.column_4).toBe(2);
  });
});

describe("JSON: rows of values with a header row", () => {
  it("uses a first row of distinct names as the columns", () => {
    const ds = readTableSync(write("with-header.json", [["chain", "postcode", "orders"], ["Bluebell", "LS1 4AP", 12], ["Kettle & Co", "BA1 1AA", 7]]));
    expect(ds.columns).toEqual(["chain", "postcode", "orders"]);
    expect(ds.rows).toEqual([["Bluebell", "LS1 4AP", "12"], ["Kettle & Co", "BA1 1AA", "7"]]);
    expect(ds.notes?.[0]).toMatch(/the first row named the columns/);
  });

  it("does not take a first row of repeated or blank text as names", () => {
    expect(readTableSync(write("repeat.json", [["x", "x"], ["a", "b"]])).columns).toEqual(["column_1", "column_2"]);
    expect(readTableSync(write("blank.json", [["x", ""], ["a", "b"]])).rows).toHaveLength(2);
  });

  it("names extra values past the header by position", () => {
    expect(readTableSync(write("wide.json", [["a", "b"], [1, 2, 3]])).columns).toEqual(["a", "b", "column_3"]);
  });
});

describe("JSON: a table inside the file", () => {
  it("finds it, however deep, and says where", () => {
    const p = write("wrapped.json", { generated: "2026-12-07", version: 3, data: { stores: STORES, meta: { count: 5 } } });
    const ds = readTableSync(p);
    expect(ds.rows).toHaveLength(5);
    expect(ds.notes?.[0]).toBe("Sift read the table at data.stores in this file, 5 rows. It is the only table in the file.");
  });

  it("still reads an object holding one list of records, as before", () => {
    const ds = readTableSync(write("records.json", { items: [{ id: 1, name: "a" }, { id: 2, name: "b" }] }));
    expect(ds.columns).toEqual(["id", "name"]);
    expect(ds.rows).toHaveLength(2);
  });

  it("skips lists of plain values beside the table", () => {
    const ds = readTableSync(write("tags.json", { tags: ["a", "b"], rows: [{ id: 1 }, { id: 2 }] }));
    expect(ds.rows).toHaveLength(2);
  });

  it("reads none of several tables, and lists them with their sizes", () => {
    const p = write("two.json", { stores: STORES, accounts: [{ id: 501 }, { id: 502 }] });
    expect(() => readTableSync(p)).toThrow(/holds 2 tables: stores \(5 rows\), accounts \(2 rows\)\. Sift reads one table per file, so it read none/);
  });

  it("says what it reads when there is no table", () => {
    expect(() => readTableSync(write("none.json", { a: 1, b: "two" }))).toThrow(/holds no table Sift can read.*list of rows like \[\[1, "a"\]/s);
    expect(() => readTableSync(write("scalars.json", [1, 2, 3]))).toThrow(/record 1 is not an object/);
  });
});

describe("JSON: records keyed by ID", () => {
  it("reads one row per key, with the key in its own column", () => {
    const ds = readTableSync(write("keyed.json", { S1: { chain: "Bluebell", orders: 12 }, S2: { chain: "Kettle & Co", orders: 7 } }));
    expect(ds.columns).toEqual(["key", "chain", "orders"]);
    expect(ds.rows).toEqual([["S1", "Bluebell", "12"], ["S2", "Kettle & Co", "7"]]);
    expect(ds.notes?.[0]).toMatch(/keyed by ID, so the key is in a column called key/);
  });

  it("doesn't overwrite a field already called key", () => {
    expect(readTableSync(write("keyed2.json", { a: { key: "x", v: 1 }, b: { key: "y", v: 2 } })).columns).toEqual(["key_2", "key", "v"]);
  });

  it("does not take a settings object of sub-objects as records", () => {
    const p = write("settings.json", { display: { theme: "dark", size: 2 }, sync: { every: 5, on: true }, rows: [{ id: 1 }, { id: 2 }] });
    const ds = readTableSync(p);
    expect(ds.columns).toEqual(["id"]);
    expect(ds.notes?.[0]).toMatch(/table at rows/);
  });
});

describe("JSON Lines: a row of values on each line", () => {
  it("reads like a JSON list of rows", () => {
    const ds = readTableSync(write("rows.jsonl", STORES.map((r) => JSON.stringify(r)).join("\n")));
    expect(ds.rows).toHaveLength(5);
    expect(ds.columns[0]).toBe("column_1");
  });
});

describe("rules file: the lists the counting tools read", () => {
  it("names match_on when duplicates uses the tool's word, fields", () => {
    expect(() => checkRules({ duplicates: { fields: ["chain", "postcode"] } }))
      .toThrow(/rules.duplicates names the fields that make two rows duplicates with match_on, not fields.*calls the same list fields/);
  });

  it("asks for match_on when it is missing, and checks its shape", () => {
    expect(() => checkRules({ duplicates: { normalise: ["trim"] } })).toThrow(/rules.duplicates needs match_on/);
    expect(() => checkRules({ duplicates: { match_on: [] } })).toThrow(/match_on must be a list of one or more field names/);
    expect(() => checkRules({ duplicates: { match_on: "email" } })).toThrow(/match_on must be a list/);
    expect(() => checkRules({ duplicates: ["email"] })).toThrow(/rules.duplicates must be an object/);
    expect(() => checkRules({ duplicates: { match_on: ["email"], normalise: ["upper"] } })).toThrow(/normalise must be a list of "trim" and "lowercase"/);
  });

  it("checks key_fields and the other name lists", () => {
    expect(() => checkRules({ key_fields: "email" })).toThrow(/rules.key_fields must be a list of names/);
    expect(() => checkRules({ allowed_stages: ["Lead", 3] })).toThrow(/rules.allowed_stages must be a list of names/);
    expect(() => checkRules({ hands_off: [""] })).toThrow(/rules.hands_off must be a list of names/);
  });

  it("refuses the file before a count runs, instead of failing inside it", () => {
    const rulesPath = write("bad-rules.json", { duplicates: { fields: ["column_1", "column_4"] } });
    expect(() => loadRules(rulesPath)).toThrow(/match_on, not fields/);
  });

  it("accepts the example rules files as they are", () => {
    for (const f of ["../../rules.contacts.json", "../../rules.companies.json", "../../public/rules-example/rules.json"]) {
      expect(() => loadRules(new URL(f, import.meta.url).pathname)).not.toThrow();
    }
  });

  it("counts with match_on once it is right", () => {
    const p = write("stores-2.json", STORES);
    const rules = checkRules({ duplicates: { match_on: ["column_1", "column_4"] } });
    expect(countFile(p, rules).duplicates?.exact.duplicateRows).toBe(2);
  });
});
