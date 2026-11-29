// Copy the built server into packages/siftdata, ready for `npm publish` from
// there. Run with: npm run npm:pack
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const pkg = (p) => root(`packages/siftdata/${p}`);
mkdirSync(pkg("rules"), { recursive: true });
copyFileSync(root("dist-agent/sift-mcp.mjs"), pkg("sift.mjs"));
chmodSync(pkg("sift.mjs"), 0o755);
copyFileSync(root("LICENSE"), pkg("LICENSE"));
for (const r of ["rules.companies.json", "rules.contacts.json"]) copyFileSync(root(r), pkg(`rules/${r}`));
console.log("packages/siftdata is ready. Publish from that folder with: npm publish");
