// Since 0.13.0 Sift checks data and never changes it. A page's search or
// share description must not still promise fixing, receipts or undo.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
function pages(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((f) => {
    const p = join(dir, f);
    return statSync(join(root, p)).isDirectory() ? pages(p) : f.endsWith(".html") ? [p] : [];
  });
}

describe("page descriptions", () => {
  for (const page of ["index.html", ...pages("public")]) {
    it(`${page} describes Sift as it is now`, () => {
      const html = readFileSync(join(root, page), "utf8");
      const descriptions = [...html.matchAll(/<meta\s+(?:name|property)="(?:description|og:description|twitter:description)"\s+content="([^"]*)"/g)].map((m) => m[1]);
      for (const d of descriptions) expect(d, page).not.toMatch(/\bfix(es|ed)?\b|\bundo\b|\breceipt\b|Large File Mode/i);
    });
  }
});
