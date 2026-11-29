// Print one version's section of CHANGELOG.md, for a GitHub release.
// Usage: node scripts/release-notes.mjs v0.5.1
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const tag = process.argv[2] ?? "";
const version = tag.replace(/^v/, "");
const text = readFileSync(fileURLToPath(new URL("../CHANGELOG.md", import.meta.url)), "utf8");
const start = text.search(new RegExp(`^## ${version.replace(/\./g, "\\.")}[,\\s]`, "m"));
if (start === -1) {
  console.error(`CHANGELOG.md has no section for ${version}.`);
  process.exit(1);
}
const rest = text.slice(start);
const next = rest.slice(3).search(/^## /m);
const section = next === -1 ? rest : rest.slice(0, next + 3);
console.log(section.split("\n").slice(1).join("\n").trim());
