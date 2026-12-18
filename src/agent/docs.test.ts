// The docs against the code. public/docs.md is the source; docs/agents.md and
// README's tools table are generated from it (npm run docs). Every page that
// describes Sift by hand is checked here against the tools and
// settings the code actually has, so a rename or a new tool can't go
// unmentioned.
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
// @ts-expect-error: a plain .mjs script with no type declarations
import { generate } from "../../scripts/gen-docs.mjs";
import { CLI_COMMANDS } from "./cli";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "./setup";
import { OFF_BY_DEFAULT, TOOLS } from "./tools";

const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const read = (p: string) => readFileSync(root(p), "utf8");

const TOOL_NAMES = TOOLS.map((t) => t.name);
const SETTINGS = [...new Set(
  readdirSync(root("src/agent")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) => [...read(`src/agent/${f}`).matchAll(/process\.env\.(SIFT_[A-Z_]+)/g)].map((m) => m[1])),
)].sort();
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen"];
/** Names in Sift's own style that are columns it writes, not tools. */
const NOT_TOOLS = new Set(["sift_reason"]);

// Pages that describe the agent tool, and what each must name.
const PAGES: Array<{ path: string; tools: boolean; settings: string[]; commands: string[] }> = [
  { path: "public/docs.md", tools: true, settings: SETTINGS, commands: ["check", "clean"] },
  { path: "public/docs/index.html", tools: true, settings: SETTINGS, commands: ["check", "clean"] },
  { path: "public/llms.txt", tools: true, settings: SETTINGS, commands: ["check", "clean"] },
  { path: "README.md", tools: true, settings: [], commands: ["check"] },
  { path: "index.html", tools: false, settings: [], commands: [] },
  { path: "public/agents/index.html", tools: false, settings: [], commands: [] },
  { path: "SECURITY.md", tools: false, settings: SETTINGS, commands: ["clean"] },
  { path: "packages/siftdata/README.md", tools: false, settings: ["SIFT_ALLOW_DATABASES"], commands: ["check"] },
];

describe("generated from public/docs.md", () => {
  it("docs/agents.md and README's tools table are up to date (run npm run docs)", () => {
    for (const [path, text] of Object.entries(generate() as Record<string, string>)) expect(read(path), path).toBe(text);
  });
  it("the tools table in docs.md lists every tool, in the server's order", () => {
    const table = read("public/docs.md").split("\n").filter((l) => l.startsWith("| `sift_"));
    expect(table.map((l) => l.match(/`(sift_[a-z_]+)`/)![1])).toEqual(TOOL_NAMES);
  });
});

describe("every page agrees with the code", () => {
  for (const page of PAGES) {
    describe(page.path, () => {
      const text = read(page.path);
      it("names no tool that doesn't exist", () => {
        const named = [...new Set([...text.matchAll(/\bsift_[a-z_]+\b/g)].map((m) => m[0]))].filter((n) => !NOT_TOOLS.has(n));
        expect(named.filter((n) => !TOOL_NAMES.includes(n))).toEqual([]);
      });
      if (page.tools) it("names every tool", () => {
        expect(TOOL_NAMES.filter((n) => !text.includes(n))).toEqual([]);
      });
      it("names its settings and commands", () => {
        expect(page.settings.filter((s) => !text.includes(s))).toEqual([]);
        expect(page.commands.filter((c) => !CLI_COMMANDS.includes(c))).toEqual([]);
        expect(page.commands.filter((c) => !new RegExp(`siftdata(@[0-9.]+)? ${c}\\b|sift ${c}\\b`).test(text))).toEqual([]);
      });
      it("any count of tools is the real one", () => {
        for (const m of text.matchAll(/\b([a-z]+|\d+) (?:MCP )?tools\b/gi)) {
          const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORDS.indexOf(m[1].toLowerCase());
          if (n === -1) continue; // "the tools", "more tools": not a count
          // The count a set-up from siftdata init lists: init turns the
          // ledger on, so sift_verify is listed too. A page that gives the
          // count without the ledger says so in other words, not "N tools".
          expect(n, `"${m[0]}"`).toBe(TOOL_NAMES.length);
        }
      });
    });
  }
});

describe("the tool count the docs give", () => {
  it("is what a set-up from siftdata init lists: init turns the ledger on", () => {
    const r = init({ folder: mkdtempSync(join(tmpdir(), "sift-count-")), version: "0.0.0" });
    expect(r.env.SIFT_LEDGER).toBeTruthy();
    expect(OFF_BY_DEFAULT).toEqual(["sift_verify"]);
  });
});

describe("settings in the code", () => {
  it("are the six the docs explain", () => {
    expect(SETTINGS).toEqual(["SIFT_ALLOW_DATABASES", "SIFT_LEDGER", "SIFT_MAX_FIX_MB", "SIFT_OUTPUT_DIR", "SIFT_RULES_FILE", "SIFT_STRICT"]);
  });
});
