// Regressions from real first users (PostHog, Sep to Nov 2026).
// 1. A file split on full-width commas loaded as ONE column with zero issues,
//    so both the site and the agent tool called a broken read "clean".
// 2. A tidy file (UK phones, £ prices written one way throughout) scored 0,
//    because optional reformats counted every cell as dirt.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCsvText, normalizeMatrix } from "./parse";
import { profileDataset, scoreDataset } from "./profile";
import { suggestFixesDeep } from "./suggest";
import { readCsvFile } from "../agent/read";
import { dryRunFix } from "../agent/fix";
import type { Dataset } from "./types";

const people = [
  ["Alice Smith", "alice@example.com", "London"],
  ["Bob Jones", "bob@example.com", "Leeds"],
  ["Carol King", "carol@example.com", "Bath"],
];
const csv = (sep: string) => [["Name", "Email", "City"], ...people].map((r) => r.join(sep)).join("\n") + "\n";

describe("separator detection", () => {
  for (const [label, sep] of [
    ["comma", ","],
    ["semicolon", ";"],
    ["tab", "\t"],
    ["pipe", "|"],
    ["full-width comma", "，"],
    ["full-width semicolon", "；"],
    ["ideographic comma", "、"],
  ] as const) {
    it(`reads a ${label} file as 3 columns`, () => {
      const ds = normalizeMatrix(parseCsvText(csv(sep)).data);
      expect(ds.columns).toEqual(["Name", "Email", "City"]);
      expect(ds.rows).toHaveLength(3);
    });
  }

  it("leaves a genuine one-column file alone", () => {
    const ds = normalizeMatrix(parseCsvText("Email\na@x.com\nb@x.com\n").data);
    expect(ds.columns).toEqual(["Email"]);
    expect(ds.rows).toHaveLength(2);
  });

  it("does not split on a separator that only appears inside quotes", () => {
    const ds = normalizeMatrix(parseCsvText('Note\n"a，b"\n"c，d"\n').data);
    expect(ds.columns).toEqual(["Note"]);
  });
});

describe("agent tool reads the same columns", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-first-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("profiles a full-width comma file as 3 columns", () => {
    const p = join(dir, "wide.csv");
    writeFileSync(p, csv("，"));
    expect(readCsvFile(p).columns).toEqual(["Name", "Email", "City"]);
  });

  it("refuses to fix a non-comma file instead of editing the wrong cells", () => {
    const p = join(dir, "semi.csv");
    writeFileSync(p, "name;phone\nAlice;07700 900123\n");
    expect(() => dryRunFix(p, "phone", {})).toThrow(/not commas/);
  });
});

describe("hygiene score", () => {
  const score = (ds: Dataset) => {
    const p = profileDataset(ds);
    return scoreDataset(ds, p, suggestFixesDeep(ds, p)).score;
  };
  const rows = (n: number, f: (i: number) => string[]) => Array.from({ length: n }, (_, i) => f(i));

  it("does not punish a column written one consistent way", () => {
    const ds = {
      columns: ["Price", "Phone", "Colour"],
      rows: rows(300, (i) => [`£${(i * 13.5).toFixed(2)}`, `07700 9${String(i).padStart(5, "0")}`, ["red", "green", "blue"][i % 3]]),
    };
    expect(score(ds)).toBeGreaterThanOrEqual(90);
  });

  it("still flags the cells that break from a column's main format", () => {
    const ds = {
      columns: ["Name", "Phone"],
      rows: rows(100, (i) => [
        ["Alice Smith", "Bob Jones", "Carol King"][i % 3],
        i % 4 === 0 ? `+44 (0)7700-9${String(i).padStart(5, "0")}` : `07700 9${String(i).padStart(5, "0")}`,
      ]),
    };
    const s = score(ds);
    expect(s).toBeLessThan(100);
    expect(s).toBeGreaterThan(50);
  });

  it("still flags mixed date formats", () => {
    const ds = {
      columns: ["Date", "Id"],
      rows: rows(100, (i) => [i % 2 ? `2025-01-${String((i % 28) + 1).padStart(2, "0")}` : `${(i % 28) + 1}/01/2025`, String(i)]),
    };
    expect(score(ds)).toBeLessThan(90);
  });
});
