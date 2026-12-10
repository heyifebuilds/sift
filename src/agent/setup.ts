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
  /** Also add Sift's hook to .claude/settings.json and write a starter hooks file. */
  hooks?: boolean;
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
  /** With --hooks: Claude Code's settings file and Sift's hooks file. */
  hooks?: {
    settingsFile: string;
    settings: "created" | "updated" | "unchanged";
    hooksFile: string;
    hooksFileStatus: "created" | "unchanged";
  };
  next: string[];
};

const START = "<!-- sift:start -->";
const END = "<!-- sift:end -->";

export function instructionsBlock(ledger: boolean): string {
  const lines = [
    START,
    "## Data work goes through Sift",
    "",
    "- Use Sift for every count, match and check on a data file or table, and to review any change you make to records. Don't read the rows yourself, and don't write a script for a number that will be quoted.",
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

const HOOK_EVENTS = ["PreToolUse", "PostToolUse"] as const;
const isSiftHook = (group: any) => Array.isArray(group?.hooks) && group.hooks.some((h: any) => typeof h?.command === "string" && /siftdata.* hook --config /.test(h.command));

/** Read .claude/settings.json and work out what it should hold with Sift's
 * hook in it. Nothing is written here, so a bad file stops init before it
 * has touched anything. Every other setting and hook is kept. */
function planHooks(folder: string, version: string): { settingsFile: string; settings: Record<string, any>; changed: boolean; existed: boolean; hooksFile: string } {
  const settingsFile = join(folder, ".claude", "settings.json");
  const hooksFile = join(folder, "sift.hooks.json");
  for (const p of [join(folder, ".claude"), settingsFile, hooksFile]) {
    let link = false;
    try { link = lstatSync(p).isSymbolicLink(); } catch { link = false; }
    if (link) throw new Error(`${p} is a link, so Sift won't write through it. Replace it with a real file or folder, or add the hook by hand. Nothing was written.`);
  }
  let settings: Record<string, any> = {};
  const existed = existsSync(settingsFile);
  if (existed) {
    try { settings = JSON.parse(readFileSync(settingsFile, "utf8")); } catch {
      throw new Error(`${settingsFile} is not valid JSON, so Sift won't change it. Fix it, or add the hook by hand. Nothing was written.`);
    }
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new Error(`${settingsFile} must hold a JSON object. Nothing was written.`);
  }
  const before = JSON.stringify(settings);
  const hooks = settings.hooks ?? {};
  if (typeof hooks !== "object" || hooks === null || Array.isArray(hooks)) throw new Error(`${settingsFile}: hooks must be an object, so Sift won't change it. Nothing was written.`);
  const command = `npx -y @heyife/siftdata@${version} hook --config ${JSON.stringify(hooksFile)}`;
  for (const event of HOOK_EVENTS) {
    const groups = hooks[event] ?? [];
    if (!Array.isArray(groups)) throw new Error(`${settingsFile}: hooks.${event} must be a list, so Sift won't change it. Nothing was written.`);
    hooks[event] = [...groups.filter((g: any) => !isSiftHook(g)), { matcher: "mcp__.*", hooks: [{ type: "command", command }] }];
  }
  // At the start of a session the agent is told the team's approved terms.
  const starts = hooks.SessionStart ?? [];
  if (!Array.isArray(starts)) throw new Error(`${settingsFile}: hooks.SessionStart must be a list, so Sift won't change it. Nothing was written.`);
  hooks.SessionStart = [...starts.filter((g: any) => !isSiftHook(g)), { hooks: [{ type: "command", command }] }];
  settings.hooks = hooks;
  return { settingsFile, settings, changed: JSON.stringify(settings) !== before, existed, hooksFile };
}

const STARTER_HOOKS = {
  capture_dir: ".sift/captures",
  keep_hours: 24,
  tools: [],
};

export function init(o: InitOptions): InitResult {
  const folder = resolve(o.folder);
  if (!existsSync(folder)) throw new Error(`No folder at ${folder}.`);
  const hookPlan = o.hooks ? planHooks(folder, o.version) : undefined;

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

  let hooks: InitResult["hooks"];
  if (hookPlan) {
    const madeConfig = !existsSync(hookPlan.hooksFile);
    if (madeConfig) writeFileSync(hookPlan.hooksFile, JSON.stringify({ ...STARTER_HOOKS, ...(o.rules ? { definitions: resolve(folder, o.rules), terms: ".sift/terms.json" } : {}) }, null, 2) + "\n");
    if (hookPlan.changed) {
      mkdirSync(dirname(hookPlan.settingsFile), { recursive: true });
      writeFileSync(hookPlan.settingsFile, JSON.stringify(hookPlan.settings, null, 2) + "\n");
    }
    hooks = {
      settingsFile: hookPlan.settingsFile,
      settings: !hookPlan.existed ? "created" : hookPlan.changed ? "updated" : "unchanged",
      hooksFile: hookPlan.hooksFile,
      hooksFileStatus: madeConfig ? "created" : "unchanged",
    };
  }

  const steps = ["Restart your agent in this folder so it picks Sift up."];
  if (hooks) {
    steps.push(`List the tools to watch in ${hooks.hooksFile}. For a tool that reads: {"match": "mcp__.*__execute_sql", "check_result_with": "rules.json"}. Until a tool is listed, the hook does nothing.`);
    steps.push("Add .sift/ to .gitignore. Saved results are real data; they are deleted after 24 hours.");
  }
  if (!o.rules) steps.push("Ask it to onboard your data with Sift. It proposes your rules and definitions; you approve them with: siftdata approve <proposals> --rules <rules.json> --data <file>");
  if (!o.rules) steps.push("Then run init again with --rules <rules.json> --strict, so no call can swap or loosen your rules.");
  return { mcpFile, mcp, instructionsFile, instructions, env: mergedEnv, ...(kept.length ? { kept } : {}), ...(hooks ? { hooks } : {}), next: steps };
}

export function renderInit(r: InitResult): string {
  const lines = [
    `${r.mcpFile}: ${r.mcp}`,
    `${r.instructionsFile}: ${r.instructions}`,
  ];
  for (const [k, v] of Object.entries(r.env)) lines.push(`  ${k}=${v}`);
  if (r.hooks) lines.push(`${r.hooks.settingsFile}: ${r.hooks.settings}`, `${r.hooks.hooksFile}: ${r.hooks.hooksFileStatus}`);
  if (r.kept?.length) lines.push(`Sift's entry already had these, and they were kept: ${r.kept.join(", ")}. If you did not add them, take them out of ${r.mcpFile}.`);
  lines.push("", "Next:");
  r.next.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
  return lines.join("\n") + "\n";
}
