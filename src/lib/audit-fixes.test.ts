import { describe, expect, it } from "vitest";
import { profileDataset } from "./profile";
import { applyOps, hygieneStats, suggestFixes } from "./fixes";
import { suggestFixesDeep } from "./suggest";
import { accountMergeGroups, generateAccounts } from "./accounts";
import { findOutliers } from "./outliers";
import { buildAuditSummary } from "./summary";
import { scoreDataset } from "./profile";
import { parseDate, toTitleCase } from "./normalize";
import type { Dataset } from "./types";

// Regression tests for the 2026-07-02 audit batch. Each block pins one finding
// so it cannot come back through a side door again.

// A realistically broken Email column: enough junk that type inference falls
// back to "text", which is exactly the path that used to re-enable title-case.
const MESSY_EMAILS: Dataset = {
  columns: ["first_name", "Email"],
  rows: [
    ["Bob", "Bob.Rich@ACME.com"],
    ["Maria", "maria@garcia.io"],
    ["Tom", "tom.obrien@@globex.com"],
    ["Sue", "sue @ globex.com"],
    ["Dave", "dave@"],
    ["Megan", "megan.hardy@acme.com"],
  ],
};

describe("email casing on a text-inferred email column", () => {
  it("infers as text but still gets lowercase, never title-case", () => {
    const profiles = profileDataset(MESSY_EMAILS);
    expect(profiles[1].inferredType).toBe("text"); // the mess dragged it off "email"
    const sugg = suggestFixes(MESSY_EMAILS, profiles);
    const casing = sugg.filter((s) => s.op.type === "standardize_case" && s.op.columnIndex === 1);
    expect(casing).toHaveLength(1);
    expect(casing[0].op.params?.style).toBe("lower");
    const res = applyOps(MESSY_EMAILS, casing.map((s) => s.op));
    expect(res.dataset.rows[1][1]).toBe("maria@garcia.io"); // untouched
    expect(res.dataset.rows[0][1]).toBe("bob.rich@acme.com"); // lowered, not Bob.rich@
  });

  it("flags the unrepairable address as an outlier even while the column is text", () => {
    const outliers = findOutliers(MESSY_EMAILS, profileDataset(MESSY_EMAILS));
    const dave = outliers.find((o) => o.value === "dave@");
    expect(dave).toBeDefined();
    expect(dave!.reason).toBe("not a valid email");
  });

  it("counts the unrepairable address against the hygiene score", () => {
    const clean: Dataset = {
      columns: ["Email"],
      rows: [["a@x.com"], ["b@x.com"], ["c@x.com"], ["dave@"]],
    };
    const profiles = profileDataset(clean);
    const { flaggedCells } = hygieneStats(clean, suggestFixes(clean, profiles), profiles);
    expect(flaggedCells).toBeGreaterThanOrEqual(1);
  });
});

describe("toTitleCase mixed-case preservation", () => {
  it("preserves deliberate intercaps and still repairs real casing mess", () => {
    expect(toTitleCase("Head of RevOps")).toBe("Head of RevOps");
    expect(toTitleCase("McDonald")).toBe("McDonald");
    expect(toTitleCase("iPhone sales")).toBe("iPhone Sales");
    expect(toTitleCase("MARIA")).toBe("Maria");
    expect(toTitleCase("bOB")).toBe("Bob"); // typo-caps still repaired
    expect(toTitleCase("O'BRIEN")).toBe("O'Brien");
    expect(toTitleCase("vp of sales")).toBe("VP of Sales");
  });

  it("gives the same result when run twice on a value it changes", () => {
    // Found by the property test: one pass left "AAA A!", a second gave "Aaa A!".
    for (const v of ["AAA a!", "ACME b", "IBM x y", "Senior AE", "CEO AAA x"]) {
      const once = toTitleCase(v);
      expect(toTitleCase(once)).toBe(once);
    }
    expect(toTitleCase("Senior AE")).toBe("Senior AE");
  });

  it("is idempotent on the preserved forms", () => {
    for (const v of ["Head of RevOps", "McDonald", "iPhone Sales", "VP of Sales", "O'Brien"]) {
      expect(toTitleCase(toTitleCase(v))).toBe(toTitleCase(v));
    }
  });
});

describe("year-first slash dates", () => {
  it("parses YYYY/MM/DD instead of calling it invalid", () => {
    expect(parseDate("2026/03/17", true)).toEqual({ iso: "2026-03-17", shape: "YYYY/MM/DD" });
    expect(parseDate("2026/13/45", true)).toBeNull(); // impossible date still rejected
  });

  it("converts it in a mixed-format date column and stops outliering it", () => {
    const ds: Dataset = {
      columns: ["signup_date"],
      rows: [["2026-03-14"], ["14/03/2026"], ["2026/03/17"], ["2026-03-18"]],
    };
    const profiles = profileDataset(ds);
    const dateFix = suggestFixes(ds, profiles).find((s) => s.op.type === "normalize_dates");
    expect(dateFix).toBeDefined();
    const res = applyOps(ds, [dateFix!.op]);
    expect(res.dataset.rows.map((r) => r[0])).toEqual([
      "2026-03-14",
      "2026-03-14",
      "2026-03-17",
      "2026-03-18",
    ]);
    expect(findOutliers(ds, profiles)).toHaveLength(0);
  });
});

describe("opt-in fixes", () => {
  it("marks nickname canonicalisation opt-in", () => {
    const ds: Dataset = {
      columns: ["first_name"],
      rows: [["Bob"], ["Bill"], ["Jenny"], ["Maria"]],
    };
    const nick = suggestFixes(ds, profileDataset(ds)).find(
      (s) => s.op.type === "canonicalize_names",
    );
    expect(nick).toBeDefined();
    expect(nick!.optIn).toBe(true);
  });
});

describe("unify_us_phones", () => {
  const MIXED: Dataset = {
    columns: ["phone"],
    rows: [["+14155550142"], ["4155550143"], ["+14155550144"], ["07911 123456"], ["4155550145"]],
  };

  it("is suggested (opt-in) only when +1 and bare 10-digit forms coexist", () => {
    const sugg = suggestFixes(MIXED, profileDataset(MIXED));
    const unify = sugg.find((s) => s.op.type === "unify_us_phones");
    expect(unify).toBeDefined();
    expect(unify!.optIn).toBe(true);
    expect(unify!.affected).toBe(2); // the two bare NANP-shaped numbers

    const uniform: Dataset = {
      columns: ["phone"],
      rows: [["4155550142"], ["4155550143"], ["4155550144"]],
    };
    const none = suggestFixes(uniform, profileDataset(uniform)).find(
      (s) => s.op.type === "unify_us_phones",
    );
    expect(none).toBeUndefined();
  });

  it("adds +1 to bare 10-digit numbers and leaves non-NANP values alone", () => {
    const unify = suggestFixes(MIXED, profileDataset(MIXED)).find(
      (s) => s.op.type === "unify_us_phones",
    )!;
    const res = applyOps(MIXED, [unify.op]);
    expect(res.dataset.rows.map((r) => r[0])).toEqual([
      "+14155550142",
      "+14155550143",
      "+14155550144",
      "07911 123456", // leading 0: not NANP-shaped, untouched
      "+14155550145",
    ]);
  });
});

describe("suggestFixesDeep second round", () => {
  it("surfaces the dedupe that only exists after repairs, in one pass", () => {
    const ds: Dataset = {
      columns: ["name", "Email"],
      rows: [
        ["Ann", "ann@x.com"],
        ["Ann B", "ann@@x.com"], // repair makes this a duplicate of row 1
        ["Bo", "bo@x.com"],
      ],
    };
    const profiles = profileDataset(ds);
    const single = suggestFixes(ds, profiles);
    expect(single.find((s) => s.op.type === "dedupe_by_key")).toBeUndefined();

    const deep = suggestFixesDeep(ds, profiles);
    const dedupe = deep.find((s) => s.op.type === "dedupe_by_key");
    expect(dedupe).toBeDefined();

    // Approving everything in ONE pass converges: repaired, deduped, done.
    const res = applyOps(ds, deep.filter((s) => !s.optIn).map((s) => s.op));
    expect(res.dataset.rows).toHaveLength(2);
    expect(res.dataset.rows.map((r) => r[1])).toEqual(["ann@x.com", "bo@x.com"]);
  });

  it("derives nothing from opt-in fixes", () => {
    const ds: Dataset = {
      columns: ["first_name"],
      rows: [["Bob"], ["Robert"], ["Maria"]],
    };
    // If the virtual pass applied the opt-in nickname fix, Bob -> Robert would
    // create a duplicate and a dedupe/cluster could appear. It must not.
    const deep = suggestFixesDeep(ds, profileDataset(ds));
    expect(deep.find((s) => s.op.type === "dedupe_by_key")).toBeUndefined();
  });
});

describe("accounts fuzzy merge", () => {
  const CONTACTS: Dataset = {
    columns: ["name", "company"],
    rows: [
      ["Bill", "Sexton-Owens LLC"],
      ["Jenny", "Owens-Sexton LLC"],
      ["Tom", "Globex Corp"],
      ["Anne", "Globex Corporation"],
      ["Maria", "ACME INC"],
      ["Megan", "Acme Inc"],
    ],
  };

  it("never merges word-order-different companies, still merges legal forms", () => {
    const { accountCount, accounts } = generateAccounts(CONTACTS, {
      keyIndex: 1,
      accountCols: [1],
      fuzzy: true,
    });
    expect(accountCount).toBe(4); // Sexton-Owens, Owens-Sexton, Globex, Acme
    const names = accounts.rows.map((r) => r[0]);
    expect(names).toContain("Sexton-Owens LLC");
    expect(names).toContain("Owens-Sexton LLC");
  });

  it("previews exactly which groups a fuzzy merge would collapse", () => {
    const groups = accountMergeGroups(CONTACTS, 1);
    expect(groups).toHaveLength(2); // Globex pair + Acme pair, never the Sexton/Owens pair
    const flat = groups.flatMap((g) => g.forms).join(" ");
    expect(flat).toContain("Globex Corp");
    expect(flat).toContain("Globex Corporation");
    expect(flat).not.toContain("Sexton-Owens");
  });
});

describe("audit summary honesty", () => {
  it("says outliers still need a manual look instead of 'already tidy'", () => {
    const ds: Dataset = {
      columns: ["Email"],
      rows: [["a@x.com"], ["b@x.com"], ["c@x.com"], ["dave@"]],
    };
    const profiles = profileDataset(ds);
    const suggestions = suggestFixes(ds, profiles); // nothing repairable here
    expect(suggestions).toHaveLength(0);
    const outliers = findOutliers(ds, profiles);
    expect(outliers.length).toBeGreaterThan(0);
    const text = buildAuditSummary(
      scoreDataset(ds, profiles, suggestions),
      profiles,
      suggestions,
      outliers.length,
    );
    expect(text).not.toContain("already tidy");
    expect(text).toContain("manual look");
  });
});
