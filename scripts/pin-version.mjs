// One version everywhere. The version lives in packages/siftdata/package.json;
// this writes it into the server, every install snippet, server.json (the MCP
// registry entry) and the docs' release line, so a pinned install always names the version the docs describe.
// Runs first in `npm run npm:pack`; docs/agents.md is then copied from
// public/docs.md. security.test.ts fails on any drift.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const version = JSON.parse(readFileSync(root("packages/siftdata/package.json"), "utf8")).version;
const V = /\d+\.\d+\.\d+/.source;

// Every guide page with an install snippet is found, not listed, so a new
// page can't be left on an old version.
const guides = readdirSync(root("public"), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => `public/${d.name}/index.html`)
  .filter((f) => existsSync(root(f)) && /@heyife\/siftdata@\d/.test(readFileSync(root(f), "utf8")));

export const PINNED_FILES = [
  "README.md", "public/docs.md", "public/docs/index.html",
  "public/llms.txt", "packages/siftdata/README.md", "src/agent/tools.ts",
  "actions/verify/README.md", "examples/github/verify-reports.yml",
  ...guides.filter((f) => f !== "public/docs/index.html"),
];

const rules = [
  // MCP config: "args": ["-y", "@heyife/siftdata@x.y.z"]
  [new RegExp(`("-y",\\s*")@heyife/siftdata(?:@${V})?(")`, "g"), `$1@heyife/siftdata@${version}$2`],
  // Command line: npx @heyife/siftdata@x.y.z check ...
  [new RegExp(`npx (-y )?@heyife/siftdata(?:@${V})?(?=[\\s<])`, "g"), `npx $1@heyife/siftdata@${version}`],
  // Guide prose: The <code>@x.y.z</code> pins the version
  [new RegExp(`(<code>@)${V}(</code>)`, "g"), `$1${version}$2`],
  [new RegExp(`Latest release: ${V}`, "g"), `Latest release: ${version}`],
  // The GitHub Action, pinned to the release tag that ships this version.
  [new RegExp(`(sift/actions/verify@v)${V}`, "g"), `$1${version}`],
  [new RegExp(`>Release ${V}<`, "g"), `>Release ${version}<`],
  // Prose: "The config pins a version (`@x.y.z`)"
  [new RegExp(`(pins a version \\(\`?@)${V}`, "g"), `$1${version}`],
];

let changed = 0;
for (const f of PINNED_FILES) {
  const before = readFileSync(root(f), "utf8");
  let after = before;
  for (const [re, to] of rules) after = after.replace(re, to);
  if (after !== before) { writeFileSync(root(f), after); changed++; }
}
const mcp = root("src/agent/mcp.ts");
const m = readFileSync(mcp, "utf8");
const m2 = m.replace(new RegExp(`(title: "Sift", version: ")${V}(")`), `$1${version}$2`);
if (m2 !== m) { writeFileSync(mcp, m2); changed++; }
// The MCP registry entry: server.json names the same version twice.
const sj = root("server.json");
const s = readFileSync(sj, "utf8");
const server = JSON.parse(s);
server.version = version;
for (const p of server.packages) p.version = version;
const s2 = JSON.stringify(server, null, 2) + "\n";
if (s2 !== s) { writeFileSync(sj, s2); changed++; }
console.log(`Version ${version}: ${changed} file${changed === 1 ? "" : "s"} updated.`);
