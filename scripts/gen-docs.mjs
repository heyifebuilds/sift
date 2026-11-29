// public/docs.md is the one source for Sift's docs. This writes the copies:
//   docs/agents.md  the whole of docs.md, for people reading the repo
//   README.md       the tools table, between the docs.md:tools markers
// Edit public/docs.md, then run `npm run docs`. docs.test.ts fails when a copy
// is out of date, and checks every hand-written page against the tools, fixes
// and settings in the code.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p) => readFileSync(root(p), "utf8");

const HEADER = "<!-- Generated from public/docs.md by scripts/gen-docs.mjs. Edit public/docs.md, then run npm run docs. -->\n\n";
export const START = "<!-- docs.md:tools -->";
export const END = "<!-- /docs.md:tools -->";

/** The tools table in docs.md: the header row through the last row. */
export function toolsTable(docs) {
  const lines = docs.split("\n");
  const at = lines.findIndex((l) => l.startsWith("| Tool |"));
  if (at === -1) throw new Error("public/docs.md has no tools table (a line starting '| Tool |').");
  let end = at;
  while (end + 1 < lines.length && lines[end + 1].startsWith("|")) end++;
  return lines.slice(at, end + 1).join("\n");
}

/** Every generated file and what it should hold. */
export function generate() {
  const docs = read("public/docs.md");
  const readme = read("README.md");
  const s = readme.indexOf(START);
  const e = readme.indexOf(END);
  if (s === -1 || e === -1 || e < s) throw new Error(`README.md needs ${START} and ${END} around its tools table.`);
  return {
    "docs/agents.md": HEADER + docs,
    "README.md": readme.slice(0, s + START.length) + "\n" + toolsTable(docs) + "\n" + readme.slice(e),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let changed = 0;
  for (const [path, text] of Object.entries(generate())) {
    if (read(path) !== text) { writeFileSync(root(path), text); changed++; console.log(`Wrote ${path}`); }
  }
  if (!changed) console.log("Docs copies are up to date.");
}
