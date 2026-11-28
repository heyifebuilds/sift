import { describe, expect, it } from "vitest";
import { profileDataset } from "./profile";
import { applyOps, suggestFixes } from "./fixes";
import { accountMergeGroups, generateAccounts } from "./accounts";
import {
  clusterKey,
  looksGarbled,
  normalizePostcode,
  normalizeUrl,
  repairMojibake,
  stripCitations,
  toTitleCase,
} from "./normalize";
import type { Dataset } from "./types";

// Regression tests for the 2026-07-03 cold audit (audit #3). One block per
// finding, so none can slip back in through a side door.

// --- BUG 1: casing corruption ----------------------------------------------
describe("toTitleCase: accents, brand intercaps, short all-caps", () => {
  it("keeps an already-correct accented name intact", () => {
    expect(toTitleCase("Álvarez")).toBe("Álvarez");
  });
  it("capitalises an accented first letter", () => {
    expect(toTitleCase("ángel garcía")).toBe("Ángel García");
  });
  it("preserves brand intercaps (iOS) but still repairs typo-caps (bOB)", () => {
    expect(toTitleCase("iOS Developer")).toBe("iOS Developer");
    expect(toTitleCase("ios developer")).toBe("iOS Developer"); // lowercase repaired to brand
    expect(toTitleCase("bOB")).toBe("Bob");
  });
  it("keeps a short all-caps token inside a mixed-case value (Senior AE)", () => {
    expect(toTitleCase("Senior AE")).toBe("Senior AE");
    expect(toTitleCase("AE")).toBe("AE");
  });
  it("still title-cases an all-caps value (never leaves it shouting)", () => {
    expect(toTitleCase("GARCIA")).toBe("Garcia");
    expect(toTitleCase("ACME INC")).toBe("Acme Inc"); // INC not preserved: whole value is caps
  });
  it("keeps Romance connectors lowercase inside a company name", () => {
    expect(toTitleCase("Costa e Filhos Lda")).toBe("Costa e Filhos Lda");
    expect(toTitleCase("marco de la cruz")).toBe("Marco de la Cruz");
  });
  it("does not regress the batch-2 preserved forms", () => {
    expect(toTitleCase("Head of RevOps")).toBe("Head of RevOps");
    expect(toTitleCase("McDonald")).toBe("McDonald");
    expect(toTitleCase("o'brien")).toBe("O'Brien");
    expect(toTitleCase("vp of sales")).toBe("VP of Sales");
  });
  it("repairs mojibake and then title-cases without re-mangling the accent", () => {
    // "Á" is UTF-8 bytes C3 81; read back as cp1252 that becomes U+00C3 U+0081.
    const mojibake = String.fromCharCode(0xc3, 0x81) + "lvarez";
    expect(repairMojibake(mojibake)).toBe("Álvarez"); // Álvarez
    expect(toTitleCase(repairMojibake(mojibake))).toBe("Álvarez");
  });
});

// --- BUG 2: looksGarbled false positives -----------------------------------
describe("looksGarbled: real doubled-letter names read clean", () => {
  it("does not flag ordinary double letters", () => {
    for (const v of ["dee bill", "anne lee", "harry hall", "aaron", "emma", "matteo"]) {
      expect(looksGarbled(v)).toBe(false);
    }
  });
  it("still flags genuine corruption", () => {
    expect(looksGarbled("KKeevvin")).toBe(true);
    expect(looksGarbled("JJoonnes")).toBe(true);
    expect(looksGarbled("Tho8mas")).toBe(true);
    expect(looksGarbled("Jos�e")).toBe(true); // mojibake replacement char
  });
});

// --- BUG 3: uniform-lowercase name columns get a casing fix -----------------
describe("single-cased name columns", () => {
  const DONORS: Dataset = {
    columns: ["Donor Name", "Email"],
    rows: [
      ["sinead o'brien", "sinead@x.com"],
      ["angus mcdonald", "angus@x.com"],
      ["priya sharma", "priya@x.com"],
      ["liam murphy", "liam@x.com"],
      ["orla kelly", "orla@x.com"],
      ["niamh walsh", "niamh@x.com"],
    ],
  };
  it("suggests title-case even with no casing variant present", () => {
    const sugg = suggestFixes(DONORS, profileDataset(DONORS));
    const casing = sugg.find(
      (s) => s.op.type === "standardize_case" && s.op.columnIndex === 0,
    );
    expect(casing).toBeDefined();
    expect(casing!.op.params?.style).toBe("title");
    expect(casing!.optIn).toBeFalsy(); // a normal safe fix
    const res = applyOps(DONORS, [casing!.op]);
    expect(res.dataset.rows[0][0]).toBe("Sinead O'Brien");
    expect(res.dataset.rows[1][0]).toBe("Angus Mcdonald"); // lowercase source can't know "McDonald"
  });
  it("never title-cases the email column", () => {
    const sugg = suggestFixes(DONORS, profileDataset(DONORS));
    const titleOnEmail = sugg.find(
      (s) => s.op.type === "standardize_case" && s.op.columnIndex === 1 && s.op.params?.style === "title",
    );
    expect(titleOnEmail).toBeUndefined();
  });
});

// --- BUG 4: legal-form fold for single-token base names ---------------------
describe("clusterKey folds Initech LLC into Initech", () => {
  it("keys a bare base name and the same name plus a suffix together", () => {
    expect(clusterKey("Initech")).toBe(clusterKey("Initech LLC"));
    expect(clusterKey("Acme")).toBe(clusterKey("Acme Incorporated"));
    // word order still matters
    expect(clusterKey("Sexton-Owens LLC")).not.toBe(clusterKey("Owens-Sexton LLC"));
    // a bare legal word is never merged into its long form
    expect(clusterKey("LLC")).not.toBe(clusterKey("Initech LLC"));
  });

  it("the accounts generator collapses Initech + Initech LLC to one account", () => {
    const CONTACTS: Dataset = {
      columns: ["name", "company"],
      rows: [
        ["A", "Initech"],
        ["B", "Initech LLC"],
        ["C", "Globex Corp"],
        ["D", "Globex Corporation"],
        ["E", "Acme Inc"],
        ["F", "Acme"],
        ["G", "Sexton-Owens LLC"],
        ["H", "Owens-Sexton LLC"],
      ],
    };
    const { accountCount, accounts } = generateAccounts(CONTACTS, {
      keyIndex: 1,
      accountCols: [1],
      fuzzy: true,
    });
    // Initech, Globex, Acme, Sexton-Owens, Owens-Sexton = 6 real, not 8
    expect(accountCount).toBe(5);
    const names = accounts.rows.map((r) => r[0]);
    expect(names).toContain("Sexton-Owens LLC");
    expect(names).toContain("Owens-Sexton LLC");

    const groups = accountMergeGroups(CONTACTS, 1);
    const flat = groups.flatMap((g) => g.forms);
    expect(flat).toContain("Initech");
    expect(flat).toContain("Initech LLC");
    expect(flat).not.toContain("Sexton-Owens LLC");
  });
});

// --- BUG 5: ambiguous day-first dates become opt-in -------------------------
describe("date ordering decided from column evidence", () => {
  it("uses day-first automatically when the column proves it (17/03)", () => {
    const ds: Dataset = {
      columns: ["signup"],
      rows: [["17/03/2026"], ["04/05/2026"], ["09/08/2026"]],
    };
    const fix = suggestFixes(ds, profileDataset(ds)).find((s) => s.op.type === "normalize_dates");
    expect(fix).toBeDefined();
    expect(fix!.optIn).toBeFalsy();
    const res = applyOps(ds, [fix!.op]);
    expect(res.dataset.rows[1][0]).toBe("2026-05-04"); // 04/05 read day-first = 4 May
  });

  it("offers both readings as opt-in when the column has no evidence", () => {
    const ds: Dataset = {
      columns: ["signup"],
      rows: [["05/02/2026"], ["03/04/2026"], ["06/07/2026"], ["08/09/2026"]],
    };
    const sugg = suggestFixes(ds, profileDataset(ds));
    const dateFixes = sugg.filter((s) => s.op.type === "normalize_dates");
    expect(dateFixes).toHaveLength(2);
    expect(dateFixes.every((s) => s.optIn)).toBe(true);

    // "Approve safe fixes" (everything not opt-in) must not touch the dates.
    const safe = sugg.filter((s) => !s.optIn);
    const safeRes = applyOps(ds, safe.map((s) => s.op));
    expect(safeRes.dataset.rows[0][0]).toBe("05/02/2026");

    const dayFirst = dateFixes.find((s) => s.op.params?.dayFirst === true)!;
    const monthFirst = dateFixes.find((s) => s.op.params?.dayFirst === false)!;
    expect(applyOps(ds, [dayFirst.op]).dataset.rows[0][0]).toBe("2026-02-05"); // 5 Feb
    expect(applyOps(ds, [monthFirst.op]).dataset.rows[0][0]).toBe("2026-05-02"); // 2 May
    // the reason spells out both readings
    expect(dayFirst.description).toContain("5 Feb");
    expect(monthFirst.description).toContain("2 May");
  });
});

// --- BUG 6: enum typo mapping ----------------------------------------------
describe("enum typo repair", () => {
  const STATUS: Dataset = {
    columns: ["Status"],
    rows: [
      ...Array(8).fill(["Active"]),
      ...Array(5).fill(["active"]),
      ...Array(3).fill(["ACTIVE"]),
      ...Array(3).fill(["Closed"]),
      ["actv"],
    ],
  };
  it("maps a rare near-miss to the common value, opt-in", () => {
    const sugg = suggestFixes(STATUS, profileDataset(STATUS));
    const typo = sugg.find((s) => s.op.type === "map_values" && s.op.columnIndex === 0);
    expect(typo).toBeDefined();
    expect(typo!.optIn).toBe(true);
    expect((typo!.op.params?.map as Record<string, string>).actv).toBe("Active");
    const res = applyOps(STATUS, [typo!.op]);
    expect(res.dataset.rows[res.dataset.rows.length - 1][0]).toBe("Active");
  });
  it("remaps correctly even when the casing fix is approved too", () => {
    // Both the title-case fix and the typo remap on the same column: the remap
    // must run first (on the raw "actv"), then casing lands it on "Active".
    const sugg = suggestFixes(STATUS, profileDataset(STATUS));
    const casing = sugg.find((s) => s.op.type === "standardize_case" && s.op.columnIndex === 0)!;
    const typo = sugg.find((s) => s.op.type === "map_values" && s.op.columnIndex === 0)!;
    const res = applyOps(STATUS, [casing.op, typo.op]);
    expect(res.dataset.rows[res.dataset.rows.length - 1][0]).toBe("Active");
  });
  it("never fires on a names column", () => {
    const names: Dataset = {
      columns: ["name"],
      rows: [["Maria"], ["Kevin"], ["Smith"], ["Jones"], ["Aaron"], ["Emma"], ["Liam"], ["Noah"]],
    };
    const sugg = suggestFixes(names, profileDataset(names));
    expect(sugg.find((s) => s.op.type === "map_values")).toBeUndefined();
  });
});

// --- BUG 9: URL canonicalisation -------------------------------------------
describe("URL canonicalisation", () => {
  it("strips scheme/www, lowercases host, keeps path case, trims slashes", () => {
    expect(normalizeUrl("HTTPS://WWW.Acme.com/Team/")).toBe("acme.com/Team");
    expect(normalizeUrl("http://acme.io")).toBe("acme.io");
    expect(normalizeUrl("Acme.com")).toBe("acme.com");
    expect(normalizeUrl("bob@acme.com")).toBe("bob@acme.com"); // an email is left alone
  });
  it("is suggested for a Website column", () => {
    const ds: Dataset = {
      columns: ["Website"],
      rows: [["HTTPS://WWW.Acme.com/Team/"], ["http://acme.io"], ["Acme.com"]],
    };
    const url = suggestFixes(ds, profileDataset(ds)).find((s) => s.op.type === "normalize_url");
    expect(url).toBeDefined();
    const res = applyOps(ds, [url!.op]);
    expect(res.dataset.rows.map((r) => r[0])).toEqual(["acme.com/Team", "acme.io", "acme.com"]);
  });
});

// --- BUG 10: mixed-currency note -------------------------------------------
describe("mixed-currency note", () => {
  it("warns when a column mixes symbols, stays quiet when it does not", () => {
    const mixed: Dataset = { columns: ["amount"], rows: [["£100"], ["$200"], ["€300"], ["£400"]] };
    const cur = suggestFixes(mixed, profileDataset(mixed)).find((s) => s.op.type === "strip_currency");
    expect(cur!.description).toContain("mixes currencies");

    const single: Dataset = { columns: ["amount"], rows: [["£100"], ["£200"], ["£300"]] };
    const cur2 = suggestFixes(single, profileDataset(single)).find((s) => s.op.type === "strip_currency");
    expect(cur2!.description).not.toContain("mixes currencies");
  });
});

// --- Regression watchlist: things that must NOT change ----------------------
describe("regression watchlist", () => {
  it("leaves bracketed data and pads short ZIPs as before", () => {
    expect(stripCitations("[KADIN]")).toBe("[KADIN]");
    expect(normalizePostcode("2134")).toBe("02134");
    expect(normalizePostcode("02134")).toBe("02134");
    expect(normalizePostcode("00501")).toBe("00501");
  });
});
