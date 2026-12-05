import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// `siftdata init`: add Sift to a project in one step. It writes two files in
// the folder: the Sift entry in .mcp.json, and a short block in CLAUDE.md
// telling the agent that data work goes through Sift. Run again, it updates
// its own entry and block and leaves everything else as it was.

export type InitOptions = {
  folder: string;
  version: string;
  /** Pin one rules file (SIFT_RULES_FILE). */
  rules?: string;
  /** Refuse the options that loosen a guardrail (SIFT_STRICT=1). */
  strict?: boolean;
  /** The ledger file (SIFT_LEDGER). false turns the ledger off. Default: .sift/ledger.jsonl in the folder. */
  ledger?: string | false;
};

export type InitResult = {
  mcpFile: string;
  mcp: "created" | "updated" | "unchanged";
  instructionsFile: string;
  instructions: "created" | "updated" | "unchanged";
  env: Record<string, string>;
  /** Settings Sift's entry already had and init left in place. */
  kept?: string[];
  next: string[];
};

const START = "<!-- sift:start -->";
const END = "<!-- sift:end -->";

export function instructionsBlock(ledger: boolean): string {
  const lines = [
    START,
    "## Data work goes through Sift",
    "",
    "- Use Sift for every count, match and change on a data file or table. Don't read the rows yourself, and don't write a script for a number that will be quoted.",
    "- If the rules file has a definition for a term, ask Sift for it by name. Don't write your own version of it.",
    "- If Sift can't give a number the way it was asked, stop and say so. Don't get it another way.",
    "- A figure with no Sift result behind it is unverified. Say so next to it.",
  ];
  if (ledger) {
    lines.push(
      "- In a report, put the result ID after each figure, like `1,010 [sift:r_3f9a2c81d0]`. Before the report goes out, run sift_verify on it and fix the report to match Sift.",
    );
  }
  lines.push(END);
  return lines.join("\n");
}

export function init(o: InitOptions): InitResult {
  const folder = resolve(o.folder);
  if (!existsSync(folder)) throw new Error(`No folder at ${folder}.`);

  // init writes two files in this folder. If either name is a link, the
  // write would land somewhere else, so it stops before touching anything.
  for (const name of [".mcp.json", "CLAUDE.md"]) {
    let link = false;
    try { link = lstatSync(join(folder, name)).isSymbolicLink(); } catch { link = false; }
    if (link) throw new Error(`${join(folder, name)} is a link to another file, so Sift won't write through it. Replace it with a real file, or add Sift by hand. Nothing was written.`);
  }

  const env: Record<string, string> = {};
  if (o.rules) env.SIFT_RULES_FILE = resolve(folder, o.rules);
  if (o.strict) env.SIFT_STRICT = "1";
  const ledger = o.ledger === false ? undefined : resolve(folder, o.ledger ?? join(".sift", "ledger.jsonl"));
  if (ledger) {
    env.SIFT_LEDGER = ledger;
    mkdirSync(dirname(ledger), { recursive: true });
  }

  // .mcp.json: keep every other server and every setting Sift's entry already has.
  const mcpFile = join(folder, ".mcp.json");
  let config: Record<string, any> = {};
  const hadMcp = existsSync(mcpFile);
  if (hadMcp) {
    try {
      config = JSON.parse(readFileSync(mcpFile, "utf8"));
    } catch {
      throw new Error(`${mcpFile} is not valid JSON, so Sift won't change it. Fix it, or add Sift's entry by hand. Nothing was written.`);
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      throw new Error(`${mcpFile} must hold a JSON object. Nothing was written.`);
    }
  }
  const before = JSON.stringify(config);
  const plain = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  if (config.mcpServers !== undefined && !plain(config.mcpServers)) {
    throw new Error(`${mcpFile}: mcpServers must be an object of servers, so Sift won't change it. Fix it, or add Sift's entry by hand. Nothing was written.`);
  }
  const servers = (config.mcpServers ?? {}) as Record<string, any>;
  const old = (plain(servers.sift) ? servers.sift : {}) as Record<string, any>;
  const oldEnv = (plain(old.env) ? old.env : {}) as Record<string, any>;
  // Settings already on Sift's entry are kept, and named, so one that was
  // put there without the person knowing does not stay unseen.
  const kept = [
    ...Object.keys(old).filter((k) => !["command", "args", "env"].includes(k)),
    ...Object.keys(oldEnv).filter((k) => !k.startsWith("SIFT_")).map((k) => `env.${k}`),
  ];
  const mergedEnv = { ...oldEnv, ...env };
  if (o.ledger === false) delete mergedEnv.SIFT_LEDGER;
  servers.sift = {
    ...old,
    command: "npx",
    args: ["-y", `@heyife/siftdata@${o.version}`],
    ...(Object.keys(mergedEnv).length ? { env: mergedEnv } : {}),
  };
  if (!Object.keys(mergedEnv).length) delete servers.sift.env;
  config.mcpServers = servers;
  const mcp = !hadMcp ? "created" : JSON.stringify(config) === before ? "unchanged" : "updated";
  if (mcp !== "unchanged") writeFileSync(mcpFile, JSON.stringify(config, null, 2) + "\n");

  // CLAUDE.md: Sift's own block, between its two markers. The rest is the person's.
  const instructionsFile = join(folder, "CLAUDE.md");
  const block = instructionsBlock(ledger !== undefined);
  const hadDoc = existsSync(instructionsFile);
  const doc = hadDoc ? readFileSync(instructionsFile, "utf8") : "";
  let next: string;
  const from = doc.indexOf(START);
  const to = doc.indexOf(END);
  if (from !== -1 && to > from) next = doc.slice(0, from) + block + doc.slice(to + END.length);
  else next = doc === "" ? block + "\n" : doc.replace(/\n*$/, "\n\n") + block + "\n";
  const instructions = !hadDoc ? "created" : next === doc ? "unchanged" : "updated";
  if (instructions !== "unchanged") writeFileSync(instructionsFile, next);

  const steps = ["Restart your agent in this folder so it picks Sift up."];
  if (!o.rules) steps.push("Ask it to onboard your data with Sift. It proposes your rules and definitions; you approve them with: siftdata approve <proposals> --rules <rules.json> --data <file>");
  if (!o.rules) steps.push("Then run init again with --rules <rules.json> --strict, so no call can swap or loosen your rules.");
  return { mcpFile, mcp, instructionsFile, instructions, env: mergedEnv, ...(kept.length ? { kept } : {}), next: steps };
}

export function renderInit(r: InitResult): string {
  const lines = [
    `${r.mcpFile}: ${r.mcp}`,
    `${r.instructionsFile}: ${r.instructions}`,
  ];
  for (const [k, v] of Object.entries(r.env)) lines.push(`  ${k}=${v}`);
  if (r.kept?.length) lines.push(`Sift's entry already had these, and they were kept: ${r.kept.join(", ")}. If you did not add them, take them out of ${r.mcpFile}.`);
  lines.push("", "Next:");
  r.next.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  return lines.join("\n") + "\n";
}
