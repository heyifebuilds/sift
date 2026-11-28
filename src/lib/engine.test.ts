import { describe, expect, it } from "vitest";
import { profileDataset, scoreDataset } from "./profile";
import { applyOps, dedupeSuggestionForColumn, hygieneStats, suggestFixes } from "./fixes";
import { buildTargetSchema, checkReadiness } from "./readiness";
import { generateSyntheticDataset } from "./synthetic";
import { normalizeMatrix } from "./parse";
import type { Dataset } from "./types";

describe("normalizeMatrix row count", () => {
  it("drops trailing empty rows but keeps interior ones", () => {
    const matrix = [
      ["name", "email"],
      ["Ann", "ann@x.com"],
      ["", ""], // interior empty: kept for empty-row detection
      ["Bo", "bo@x.com"],
      ["", ""], // trailing empty (e.g. from a final newline): dropped
      ["", ""],
    ];
    const ds = normalizeMatrix(matrix);
    expect(ds.columns).toEqual(["name", "email"]);
    expect(ds.rows.length).toBe(3);
    expect(ds.rows[2]).toEqual(["Bo", "bo@x.com"]);
  });
});

const reScore = (ds: Dataset) => {
  const p = profileDataset(ds);
  return scoreDataset(ds, p, suggestFixes(ds, p)).score;
};

describe("suggestFixes", () => {
  it("detects the expected fix categories on messy data", () => {
    const ds: Dataset = {
      columns: ["Name", "Email", "Amount", "Status"],
      rows: [
        [" Alice ", "alice@@x.com", "1,000", "open"],
        ["bob", "bob@x.com", "2000", "Open"],
        ["bob", "bob@x.com", "2000", "Open"],
      ],
    };
    const types = suggestFixes(ds, profileDataset(ds)).map((s) => s.op.type);
    expect(types).toContain("trim_whitespace");
    expect(types).toContain("fix_emails");
    expect(types).toContain("standardize_numbers");
    expect(types).toContain("dedupe_rows");
  });
});

describe("email casing", () => {
  it("lowercases email columns instead of title-casing them", () => {
    const ds: Dataset = {
      columns: ["Email"],
      rows: [["John.Smith@Acme.com"], ["bob.rich@acme.com"], ["Bill@Sexton-Owens.co"]],
    };
    const sugg = suggestFixes(ds, profileDataset(ds));
    const emailFix = sugg.find((s) => s.op.type === "standardize_case");
    expect(emailFix).toBeDefined();
    expect(emailFix!.op.params?.style).toBe("lower");
    expect(emailFix!.title.toLowerCase()).toContain("lowercase");
    const res = applyOps(ds, [emailFix!.op]);
    expect(res.dataset.rows.map((r) => r[0])).toEqual([
      "john.smith@acme.com",
      "bob.rich@acme.com",
      "bill@sexton-owens.co",
    ]);
  });
});

describe("applyOps", () => {
  it("cleans values and drops the duplicate row", () => {
    const ds: Dataset = {
      columns: ["Name", "Email", "Amount", "Status"],
      rows: [
        [" Alice ", "alice@@x.com", "1,000", "open"],
        ["bob", "bob@x.com", "2000", "Open"],
        ["bob", "bob@x.com", "2000", "Open"],
      ],
    };
    const ops = suggestFixes(ds, profileDataset(ds)).map((s) => s.op);
    const res = applyOps(ds, ops);
    expect(res.dataset.rows.length).toBe(2);
    expect(res.dataset.columns).toEqual(ds.columns);
    // the cleaned file should now score highly
    expect(reScore(res.dataset)).toBeGreaterThanOrEqual(90);
  });
});

describe("hygieneStats", () => {
  it("is 100 for already-clean data and lower for messy", () => {
    const clean: Dataset = {
      columns: ["A", "B"],
      rows: [
        ["x", "y"],
        ["p", "q"],
      ],
    };
    expect(hygieneStats(clean, suggestFixes(clean, profileDataset(clean))).score).toBe(100);

    const messy = generateSyntheticDataset(120, 7);
    const score = hygieneStats(messy, suggestFixes(messy, profileDataset(messy))).score;
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThan(100);
  });
});

describe("dedupeSuggestionForColumn", () => {
  it("flags duplicates by a chosen column, or null when none", () => {
    const ds: Dataset = {
      columns: ["Company"],
      rows: [["Acme"], ["Acme"], ["Globex"]],
    };
    expect(dedupeSuggestionForColumn(ds, 0)?.affected).toBe(1);
    const unique: Dataset = { columns: ["Id"], rows: [["1"], ["2"], ["3"]] };
    expect(dedupeSuggestionForColumn(unique, 0)).toBeNull();
  });
});

describe("checkReadiness", () => {
  it("flags type and enum violations against a learned target schema", () => {
    const source: Dataset = {
      columns: ["Name", "Email", "Amount", "Status"],
      rows: [
        ["Alice", "alice@x.com", "1000", "open"],
        ["Bob", "not-an-email", "abc", "pending"],
      ],
    };
    const st = ["Open", "Won", "Lost"];
    const trows: string[][] = [];
    for (let i = 0; i < 10; i++) trows.push([`P${i}`, `p${i}@a.com`, String(100 + i), st[i % 3]]);
    const target: Dataset = { columns: ["Full Name", "Email", "Amount", "Status"], rows: trows };

    const schema = buildTargetSchema(target, target.columns);
    const rd = checkReadiness(source, schema, [0, 1, 2, 3], true);

    // not-an-email (type), abc (type), pending (enum) -> at least 3 warnings, no blockers
    expect(rd.warnings).toBeGreaterThanOrEqual(3);
    expect(rd.blockers).toBe(0);
    expect(rd.ready).toBe(true);
  });

  it("flags an unmapped required column as a blocker", () => {
    const source: Dataset = { columns: ["Name"], rows: [["Alice"], ["Bob"]] };
    const target: Dataset = {
      columns: ["Full Name", "Email"],
      rows: [
        ["A", "a@x.com"],
        ["B", "b@x.com"],
      ],
    };
    const schema = buildTargetSchema(target, target.columns);
    const rd = checkReadiness(source, schema, [0, null], true);
    expect(rd.blockers).toBeGreaterThanOrEqual(1);
    expect(rd.ready).toBe(false);
  });
});

describe("generateAccounts", () => {
  it("derives one account per company and rewrites contacts to the canonical name", async () => {
    const { suggestAccountColumns, generateAccounts } = await import("./accounts");
    const ds: Dataset = {
      columns: ["Full Name", "Email", "Company", "Industry"],
      rows: [
        ["Alice", "a@acme.com", "Acme Inc", "Software"],
        ["Bob", "b@acme.com", "Acme, Inc.", "Software"],
        ["Carol", "c@globex.com", "Globex", "Retail"],
        ["Dave", "d@x.com", "", ""],
      ],
    };
    const sug = suggestAccountColumns(ds.columns);
    expect(ds.columns[sug.keyIndex]).toBe("Company");

    const res = generateAccounts(ds, { keyIndex: sug.keyIndex, accountCols: sug.accountCols, fuzzy: true });
    // Acme Inc + Acme, Inc. fuzzy-merge -> 2 accounts (Acme, Globex)
    expect(res.accountCount).toBe(2);
    expect(res.contactCount).toBe(4);
    // contacts referencing Acme now share one canonical name
    const acmeNames = new Set([res.contacts.rows[0][sug.keyIndex], res.contacts.rows[1][sug.keyIndex]]);
    expect(acmeNames.size).toBe(1);
    // accounts table carries the account-level Industry column
    expect(res.accounts.columns).toContain("Industry");
  });
});

describe("honest grade on non-CRM data", () => {
  it("scores money-as-text / citation cruft / sparse columns low, not A", () => {
    const ds: Dataset = {
      columns: ["Rank", "Peak", "Actual gross", "Artist", "Ref."],
      rows: [
        ["1", "1", "$780,000,000", "Taylor Swift †", "[1]"],
        ["2", "1[4]", "$579,800,000", "Beyoncé", "[3]"],
        ["3", "", "$411,000,000", "Madonna ‡", "[6]"],
        ["4", "", "$397,300,000", "Pink", "[7]"],
        ["5", "", "$345,675,146", "Taylor Swift", ""],
      ],
    };
    const types = suggestFixes(ds, profileDataset(ds)).map((s) => s.op.type);
    expect(types).toContain("strip_currency");
    expect(types).toContain("strip_citations");
    expect(reScore(ds)).toBeLessThan(80); // was a misleading 95/A before
  });
});

describe("joinDatasets (lookup)", () => {
  it("left-joins columns from a second file, matched on a key", async () => {
    const { joinDatasets } = await import("./join");
    const left: Dataset = {
      columns: ["Name", "Company"],
      rows: [
        ["Alice", "Acme"],
        ["Bob", "Globex"],
        ["Carol", "Unknown Co"],
      ],
    };
    const right: Dataset = {
      columns: ["Company", "Account ID"],
      rows: [
        ["acme", "A-1"],
        ["globex", "A-2"],
      ],
    };
    const res = joinDatasets(left, right, 1, 0, [1], { caseInsensitive: true });
    expect(res.matched).toBe(2);
    expect(res.unmatched).toBe(1);
    expect(res.dataset.columns).toEqual(["Name", "Company", "Account ID"]);
    expect(res.dataset.rows[0][2]).toBe("A-1"); // Alice -> Acme -> A-1
    expect(res.dataset.rows[2][2]).toBe(""); // Carol -> no match -> blank
  });
});

describe("cluster_values never corrupts valid emails", () => {
  it("merges a typo'd duplicate toward the valid form, not away from it", async () => {
    const { isEmail } = await import("./normalize");
    // The broken "@@" form is MORE common, so a frequency-only canonical would
    // have rewritten the clean address into the broken one.
    const ds: Dataset = {
      columns: ["Email"],
      rows: [
        ["megan.hardy@acme.com"],
        ["megan.hardy@@acme.com"],
        ["megan.hardy@@acme.com"],
        ["sam@globex.com"],
      ],
    };
    const ops = suggestFixes(ds, profileDataset(ds)).map((s) => s.op);
    const emails = applyOps(ds, ops).dataset.rows.map((r) => r[0]);
    // no non-blank email in the output is invalid (clean only, never worsen)
    expect(emails.every((e) => e.trim() === "" || isEmail(e))).toBe(true);
    // the cluster resolves to the valid address, and the broken form is gone
    expect(emails).toContain("megan.hardy@acme.com");
    expect(emails).not.toContain("megan.hardy@@acme.com");
  });
});

describe("readiness auto-fix mapping", () => {
  it("maps out-of-set values to the closest allowed value, confidently", async () => {
    const { buildEnumFixMapping } = await import("./readiness");
    const m = buildEnumFixMapping(
      ["cust", "active ", "totally unrelated"],
      ["Customer", "Active", "Lead"],
    );
    expect(m["cust"]).toBe("Customer");
    expect(m["active "]).toBe("Active");
    expect(m["totally unrelated"]).toBeUndefined(); // no confident match
  });
});

describe("pipeline replay", () => {
  it("replays clean + reshape steps on a new file, by column name", async () => {
    const { replayPipeline } = await import("./pipeline");
    const steps = [
      { kind: "clean" as const, ops: [{ type: "trim_whitespace" as const, column: "Name" }] },
      { kind: "constant" as const, name: "Source", value: "Event A" },
      { kind: "filter" as const, column: "Email", op: "is_empty" as const, value: "", ci: true, mode: "drop" as const },
    ];
    // A new file with the same column NAMES but different order/data.
    const ds: Dataset = {
      columns: ["Email", "Name"],
      rows: [
        ["a@x.com", " Alice "],
        ["", "Bob"],
      ],
    };
    const res = replayPipeline(ds, steps);
    expect(res.applied).toBe(3);
    expect(res.dataset.columns).toEqual(["Email", "Name", "Source"]);
    expect(res.dataset.rows.length).toBe(1); // blank-email row dropped
    expect(res.dataset.rows[0]).toEqual(["a@x.com", "Alice", "Event A"]); // trimmed + tagged
  });

  it("skips steps whose columns are missing", async () => {
    const { replayPipeline } = await import("./pipeline");
    const ds: Dataset = { columns: ["A"], rows: [["1"]] };
    const res = replayPipeline(ds, [{ kind: "split", column: "Ghost", delimiter: " ", names: ["x", "y"] }]);
    expect(res.applied).toBe(0);
    expect(res.skipped.length).toBe(1);
  });
});

describe("fuzzy dedupe + survivorship", () => {
  it("merges fuzzy-matched rows into a golden record, never merging blank keys", async () => {
    const { fuzzyDedupe } = await import("./dedupe");
    const ds: Dataset = {
      columns: ["Email", "Phone", "Company", "signup"],
      rows: [
        ["A@x.com", "", "Acme", "2020-01-01"],
        ["a@x.com", "555-1234", "", "2024-05-01"], // same email (case), newer, has phone
        ["b@x.com", "", "Globex", "2021-01-01"],
        ["", "", "Nobody", "2019-01-01"], // blank key - must stay
      ],
    };
    const res = fuzzyDedupe(ds, {
      keyIndex: 0,
      mode: "email",
      survivor: "most_recent",
      recencyIndex: 3,
      mergeFields: true,
    });
    expect(res.removed).toBe(1); // the two A@x.com collapse to one
    expect(res.groups).toBe(1);
    // golden record: survivor is the newer row, but Company filled from the older
    const survivor = res.dataset.rows.find((r) => r[0] === "a@x.com");
    expect(survivor?.[1]).toBe("555-1234"); // phone from newer
    expect(survivor?.[2]).toBe("Acme"); // company coalesced from older
    // blank-email row preserved
    expect(res.dataset.rows.some((r) => r[2] === "Nobody")).toBe(true);
    expect(res.dataset.rows.length).toBe(3);
  });
});

describe("reshape ops", () => {
  it("value map remaps a column to target values", async () => {
    const { applyValueMap } = await import("./reshape");
    const ds: Dataset = {
      columns: ["Status"],
      rows: [["active"], ["cust"], ["active"], ["lost"]],
    };
    const res = applyValueMap(ds, 0, { active: "Active", cust: "Customer" });
    expect(res.changed).toBe(3);
    expect(res.dataset.rows.map((r) => r[0])).toEqual(["Active", "Customer", "Active", "lost"]);
  });

  it("filter keeps or drops rows by a condition", async () => {
    const { filterRows } = await import("./reshape");
    const ds: Dataset = {
      columns: ["Status", "Email"],
      rows: [
        ["Customer", "a@x.com"],
        ["Lead", ""],
        ["Customer", "c@x.com"],
      ],
    };
    const keep = filterRows(ds, 0, "is", "customer", { caseInsensitive: true }, "keep");
    expect(keep.kept).toBe(2);
    const dropEmpty = filterRows(ds, 1, "is_empty", "", { caseInsensitive: true }, "drop");
    expect(dropEmpty.removed).toBe(1);
    expect(dropEmpty.dataset.rows.length).toBe(2);
  });

  it("adds a constant column to every row", async () => {
    const { addConstantColumn } = await import("./reshape");
    const ds: Dataset = { columns: ["Name"], rows: [["Alice"], ["Bob"]] };
    const res = addConstantColumn(ds, "Lead Source", "SaaStr 2026");
    expect(res.added).toBe(2);
    expect(res.dataset.columns).toEqual(["Name", "Lead Source"]);
    expect(res.dataset.rows.every((r) => r[1] === "SaaStr 2026")).toBe(true);
  });

  it("append aligns a second file by column name", async () => {
    const { appendDataset } = await import("./reshape");
    const base: Dataset = { columns: ["Name", "Email"], rows: [["Alice", "a@x.com"]] };
    const extra: Dataset = {
      columns: ["email", "name", "extra"],
      rows: [["b@x.com", "Bob", "ignored"]],
    };
    const res = appendDataset(base, extra);
    expect(res.added).toBe(1);
    expect(res.dataset.columns).toEqual(["Name", "Email"]);
    expect(res.dataset.rows[1]).toEqual(["Bob", "b@x.com"]); // realigned, extra col dropped
  });
});

describe("lead scoring", () => {
  it("classifies seniority and scores by persona rules with reasons", async () => {
    const { classifySeniority, applyScoring } = await import("./scoring");
    expect(classifySeniority("Managing Director")).toBe("c_suite");
    expect(classifySeniority("Head of Marketing")).toBe("vp");
    expect(classifySeniority("Marketing Director")).toBe("director");
    expect(classifySeniority("Field Marketing Manager")).toBe("manager");
    expect(classifySeniority("Marketing Specialist")).toBe("ic");

    const ds: Dataset = {
      columns: ["Title", "Company", "Industry"],
      rows: [
        ["VP Marketing", "Acme Inc", "SaaS"],
        ["Intern", "Nobody Ltd", "Retail"],
      ],
    };
    const rules = [
      { id: "1", kind: "seniority" as const, label: "Seniority", column: "Title", points: { vp: 30, ic: 0 } },
      {
        id: "2",
        kind: "list_membership" as const,
        label: "Target account",
        column: "Company",
        list: ["acme, inc."],
        points: 50,
        fuzzy: true,
      },
      { id: "3", kind: "value_in_set" as const, label: "Industry", column: "Industry", values: ["SaaS"], points: 20 },
    ];
    const res = applyScoring(ds, rules);
    expect(res.scores[0]).toBe(100); // VP(30) + target acct via fuzzy(50) + SaaS(20)
    expect(res.scores[1]).toBe(0);
    expect(res.dataset.columns).toContain("Lead Score");
    expect(res.dataset.rows[0][res.dataset.columns.indexOf("Score reasons")]).toContain("Target account");
  });

  it("scores numeric ranges and date windows (B2C/lifecycle signals)", async () => {
    const { applyScoring } = await import("./scoring");
    const refMs = Date.parse("2026-06-30T00:00:00Z");
    const ds: Dataset = {
      columns: ["Deal Value", "signup_date"],
      rows: [
        ["5000", "2026-06-01"], // big + recent
        ["50", "2019-01-01"], // small + old
      ],
    };
    const rules = [
      { id: "1", kind: "numeric_range" as const, label: "Deal size", column: "Deal Value", min: 1000, max: null, points: 30 },
      {
        id: "2",
        kind: "date_window" as const,
        label: "Recent signup",
        column: "signup_date",
        withinDays: 90,
        after: null,
        before: null,
        points: 20,
      },
    ];
    const res = applyScoring(ds, rules, undefined, undefined, refMs);
    expect(res.scores[0]).toBe(50); // 30 + 20
    expect(res.scores[1]).toBe(0);
  });

  it("extracts a numeric score range", async () => {
    const { filterNumericRange } = await import("./reshape");
    const ds: Dataset = { columns: ["Lead Score"], rows: [["90"], ["40"], ["75"]] };
    const res = filterNumericRange(ds, 0, 70, null);
    expect(res.kept).toBe(2);
    expect(res.dataset.rows.map((r) => r[0])).toEqual(["90", "75"]);
  });
});

describe("torture fixture", () => {
  it("runs the full pipeline on pathological input without throwing", () => {
    const ds: Dataset = {
      columns: ["", "Email", "Date", "Num", "name"],
      rows: [
        ["  ", "a@@b,com", "30/02/2024", "1,000", "JOSÉ"],
        ["\t", "x AT y.com", "2024-13-40", "abc", "o'brien"],
        ["😀", "", "", "", ""],
        ["a".repeat(5000), "n/a", "1.2.3", "1,2,3", "  spaced  "],
        ["x", "a@b.com", "9 Mar 2024", "42", "x"],
      ],
    };
    expect(() => {
      const profiles = profileDataset(ds);
      const sugg = suggestFixes(ds, profiles);
      const res = applyOps(ds, sugg.map((s) => s.op));
      scoreDataset(res.dataset, profileDataset(res.dataset), []);
      const schema = buildTargetSchema(ds, ds.columns);
      checkReadiness(res.dataset, schema, ds.columns.map((_, i) => i), true);
    }).not.toThrow();
  });
});
