// What Sift writes, said the same true way everywhere. Sift never changes
// the data it checks, and what it makes are new files. But it does rewrite
// its own set-up files (the rules and proposals files and GLOSSARY.md on
// approval, its terms file, and its entries when init runs), so no page may
// claim it never writes over any file.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), "utf8");
const PAGES = ["README.md", "SECURITY.md", "public/docs.md", "public/docs/index.html", "public/proof/index.html", "public/terms/index.html"];

describe("what Sift writes", () => {
  for (const page of PAGES) {
    it(`${page} says it rewrites the rules file and GLOSSARY.md on approval`, () => {
      const text = read(page);
      expect(text).toMatch(/rules (and proposals )?file/);
      expect(text).toContain("GLOSSARY.md");
    });
    it(`${page} makes no claim to never write over any file`, () => {
      const text = read(page);
      expect(text).not.toMatch(/Never writes over a file\.|never over a file\.|writes only its own new files|The one file of yours it rewrites/i);
    });
  }
});
