// Every sift.hooks.json example on the site and in the docs must be one the
// hook accepts: since 0.12.1 it refuses a setting it doesn't know, so a
// wrong key in a guide is a setup that fails.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHookConfig } from "../agent/hook";

const root = fileURLToPath(new URL("../../", import.meta.url));
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function files(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((f) => {
    const p = join(dir, f);
    return statSync(join(root, p)).isDirectory() ? files(p) : /\.(md|html|txt)$/.test(f) ? [p] : [];
  });
}

/** Code blocks that look like a hooks file: an object with a tools list. */
function hookExamples(path: string): string[] {
  const text = readFileSync(join(root, path), "utf8");
  const blocks = path.endsWith(".html")
    ? [...text.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => unescape(m[1].replace(/<[^>]+>/g, "")))
    : [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]);
  return blocks.filter((b) => /^\s*\{/.test(b) && /"tools"\s*:\s*\[/.test(b) && /"match"/.test(b));
}

const PAGES = ["README.md", "docs/agents.md", ...files("public")].filter((p) => hookExamples(p).length > 0);

describe("hooks file examples", () => {
  it("are found on the pages that explain the hook", () => {
    expect(PAGES).toEqual(expect.arrayContaining([
      "public/docs.md",
      "public/set-up-sift-hook-in-claude-code/index.html",
      "public/check-what-your-agent-reads/index.html",
    ]));
  });
  for (const page of PAGES) {
    it(`${page}: every example is one the hook accepts`, () => {
      for (const ex of hookExamples(page)) {
        let parsed: unknown;
        expect(() => { parsed = JSON.parse(ex); }, ex).not.toThrow();
        expect(() => checkHookConfig(parsed), ex).not.toThrow();
      }
    });
  }
  it("no page sends the check history and the query log to the same file", () => {
    for (const page of PAGES) {
      const text = readFileSync(join(root, page), "utf8");
      expect(text, page).not.toMatch(/history(&quot;|")?:\s*(&quot;|")\.sift\/queries\.jsonl/);
    }
  });
});
