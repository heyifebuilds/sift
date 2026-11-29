// Health measures, slice 5: the history file. Only ever added to; a past
// month's number is never quietly changed; definitions never drift unseen.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDefinitions, measure } from "./measures";
import { definitionsId, readHistory, recordHistory } from "./history";

const root = (f: string) => fileURLToPath(new URL(`../../${f}`, import.meta.url));

describe("history", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-history-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(root("test-data/product_accounts.csv"), join(dir, "accounts.csv"));
  copyFileSync(root("test-data/orders.csv"), join(dir, "orders.csv"));
  const defs = (extra: Record<string, unknown> = {}) => {
    const p = join(dir, `defs-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(p, JSON.stringify({
      as_of: "2026-11-01",
      accounts: { file: "accounts.csv", id: "account_id", signup_date: "signup_date" },
      orders: { file: "orders.csv", account_id: "account_id", date: "order_date", value: "value" },
      ...extra,
    }));
    return loadDefinitions(p);
  };
  const history = join(dir, "measures-history.jsonl");
  const lines = () => readFileSync(history, "utf8").trim().split("\n");

  it("first run: recorded, one line, all 34 months, no rows or IDs", () => {
    const r = recordHistory(measure(defs()), history);
    expect(r).toMatchObject({ recorded: true, changes: [], filledIn: 0, definitionsChangedFrom: null });
    expect(lines().length).toBe(1);
    const run = JSON.parse(lines()[0]);
    expect(run.as_of).toBe("2026-11-01");
    expect(run.definitions_id).toBe(r.definitionsId);
    expect(run.months.length).toBe(34);
    expect(lines()[0]).not.toContain("CUS-");
    expect(lines()[0]).not.toContain("ORD-");
  });

  it("the same run again adds nothing, and the file is byte for byte the same", () => {
    const before = readFileSync(history, "utf8");
    const r = recordHistory(measure(defs()), history);
    expect(r).toMatchObject({ recorded: false, reason: expect.stringMatching(/already recorded/) });
    expect(readFileSync(history, "utf8")).toBe(before);
  });

  it("a later date with the same data: recorded, October's repeat fills in, nothing changed", () => {
    const r = recordHistory(measure(defs({ as_of: "2026-12-01" })), history);
    expect(r.recorded).toBe(true);
    expect(r.changes).toEqual([]);
    expect(r.filledIn).toBeGreaterThan(0);
    expect(lines().length).toBe(2);
    expect(JSON.parse(lines()[1]).months.length).toBe(35);
  });

  it("a past month that changes is recorded and shown, never hidden", () => {
    // A late correction: the first September 2026 order is worth 100.00 more.
    // Keep the file's own line endings (\r\n), or the reader would join two rows.
    const text = readFileSync(join(dir, "orders.csv"), "utf8").split("\r\n");
    const i = text.findIndex((l) => l.includes(",2026-09-"));
    const [id, acct, day, value] = text[i].split(",");
    text[i] = [id, acct, day, (Number(value) + 100).toFixed(2)].join(",");
    writeFileSync(join(dir, "orders.csv"), text.join("\r\n"));

    const r = recordHistory(measure(defs({ as_of: "2026-12-01" })), history);
    expect(r.recorded).toBe(true);
    expect(r.changes).toEqual([
      { month: "2026-09", measure: "revenue", was: 594996.52, now: 595096.52, firstRecordedAsOf: "2026-11-01" },
    ]);
    expect(r.warnings.join(" ")).toMatch(/1 past month.*changed.*2026-09/);
    expect(lines().length).toBe(3);
  });

  it("refuses new definitions unless told, and then notes what they replaced", () => {
    const before = readFileSync(history, "utf8");
    expect(() => recordHistory(measure(defs({ dormant_after_days: 90 })), history)).toThrow(/different definitions/);
    expect(readFileSync(history, "utf8")).toBe(before);

    const old = definitionsId(defs());
    const r = recordHistory(measure(defs({ dormant_after_days: 90 })), history, { allowNewDefinitions: true });
    expect(r).toMatchObject({ recorded: true, definitionsChangedFrom: old });
    expect(JSON.parse(lines()[3]).definitions_changed_from).toBe(old);
  });

  it("the fingerprint ignores where the files are, not what the measures mean", () => {
    const a = definitionsId(defs());
    const moved = { ...defs(), accounts: { ...defs().accounts, file: "/somewhere/else.csv" } };
    expect(definitionsId(moved)).toBe(a);
    expect(definitionsId(defs({ activation_window_days: 14 }))).not.toBe(a);
  });

  it("reads back every run in order", () => {
    const runs = readHistory(history);
    expect(runs.map((r) => r.as_of)).toEqual(["2026-11-01", "2026-12-01", "2026-12-01", "2026-11-01"]);
  });

  it("won't add to a broken history file, or write over an export", () => {
    const broken = join(dir, "broken.jsonl");
    writeFileSync(broken, '{"as_of":"2026-11-01"}\nnot json\n');
    expect(() => recordHistory(measure(defs()), broken)).toThrow(/line 2/);
    expect(readFileSync(broken, "utf8")).toBe('{"as_of":"2026-11-01"}\nnot json\n');
    expect(() => recordHistory(measure(defs()), join(dir, "orders.csv"))).toThrow(/export/);
  });
});
