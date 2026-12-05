import { resolve } from "node:path";
import { checkSource, type CheckResult } from "./check";
import { cleanFolder, renderClean } from "./clean";
import type { Source } from "./duck";
import { loadRules } from "./rules";
import { SERVER_INFO } from "./mcp";

// Sift on the command line, for n8n, cron or CI: no agent needed. Run with no
// arguments and the same file is the MCP server instead.
//
//   sift check <file> --rules rules.json [--history runs.jsonl] [--engine auto|memory|duckdb] [--json]
//   sift check --source '{"type":"duckdb","path":"wh.duckdb","table":"crm"}' --rules rules.json
//
// Exit code 0 when every limit passes, 1 when one fails, 2 when Sift could not
// run. A pipeline can stop an import on a non-zero exit.

export const CLI_COMMANDS = ["check", "clean", "help", "--help", "-h", "version", "--version"];

const USAGE = `Sift ${SERVER_INFO.version}: deterministic checks for customer data.

  siftdata check <file> --rules <rules.json> [options]
  siftdata check --source '<json>' --rules <rules.json> [options]
  siftdata clean <folder> [--older-than <days>] [--yes]

Options:
  --history <file>   Append this run to a JSON Lines file and say what moved since the last run
  --engine <name>    auto (default), memory or duckdb
  --json             Print the full result as JSON

clean lists the files Sift wrote in that folder (fixed copies, receipts,
changes files, ready and held files, samples) and deletes them only with
--yes. Your own files and any folders inside are left alone.

Exit code: 0 pass, 1 a limit failed, 2 could not run.
Run with no arguments to start the MCP server for an agent.
`;

type Out = { write: (s: string) => unknown };

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      if (name === "json" || name === "yes") flags[name] = true;
      else {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value.`);
        flags[name] = v;
        i++;
      }
    } else positional.push(a);
  }
  return { positional, flags };
}

function render(r: CheckResult): string {
  const width = Math.max(...r.limits.map((l) => l.name.length), 10);
  const lines = [`Sift check: ${r.source} (${r.rows} rows, ${r.engine} engine)`];
  for (const l of r.limits) {
    lines.push(`${l.pass ? "pass" : "FAIL"}  ${l.name.padEnd(width)}  ${String(l.count).padStart(6)}  ${l.sharePct.padStart(6)}  max ${l.maxPct}`);
  }
  for (const w of r.warnings) lines.push(`Note: ${w}`);
  if (r.historyNote) lines.push(r.historyNote);
  if (r.sincePrevious) {
    const moved = r.sincePrevious.changes.map((c) => `${c.name} ${c.before} to ${c.after}`);
    const of = r.sincePrevious.source !== r.source ? ` of ${r.sincePrevious.source}, the file this fixed copy came from` : "";
    lines.push(`Since the last run${of} (${r.sincePrevious.at}): ${moved.length ? moved.join(", ") : "no change"}`);
  }
  lines.push(r.status === "pass" ? "Result: pass" : `Result: FAIL (${r.failed.length} limit${r.failed.length === 1 ? "" : "s"} broken)`);
  return lines.join("\n") + "\n";
}

/** Run one command. Resolves to the exit code. */
export async function runCli(argv: string[], out: Out = process.stdout, err: Out = process.stderr): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "help" || command === "--help" || command === "-h" || command === undefined) {
    out.write(USAGE);
    return command === undefined ? 2 : 0;
  }
  if (command === "version" || command === "--version") {
    out.write(`${SERVER_INFO.version}\n`);
    return 0;
  }
  if (command === "clean") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 1) throw new Error("clean needs one folder: sift clean <folder> [--older-than <days>] [--yes]");
      let olderThanDays: number | undefined;
      if (flags["older-than"] !== undefined) {
        olderThanDays = Number(flags["older-than"]);
        if (!Number.isInteger(olderThanDays) || olderThanDays < 0) throw new Error("--older-than takes a whole number of days, e.g. 7.");
      }
      const r = cleanFolder(positional[0], { yes: flags.yes === true, olderThanDays });
      out.write(flags.json ? JSON.stringify(r, null, 2) + "\n" : renderClean(r));
      return 0;
    } catch (e) {
      err.write(`Sift could not clean: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command !== "check") {
    err.write(`Unknown command: ${command}\n\n${USAGE}`);
    out.write("");
    return 2;
  }
  try {
    const { positional, flags } = parseArgs(rest);
    if (typeof flags.rules !== "string") throw new Error("check needs --rules <rules.json>, with a limits section or row_rules.");
    const rules = loadRules(resolve(flags.rules));
    let source: Source | undefined;
    if (typeof flags.source === "string") {
      try {
        source = JSON.parse(flags.source) as Source;
      } catch {
        throw new Error("--source must be JSON, like '{\"type\":\"duckdb\",\"path\":\"wh.duckdb\",\"table\":\"crm\"}'.");
      }
      if (source && "path" in source && typeof source.path === "string") source = { ...source, path: resolve(source.path) };
    }
    const file = positional[0] ? resolve(positional[0]) : undefined;
    if ((file === undefined) === (source === undefined)) throw new Error("check needs a file or --source, one of the two.");
    const result = await checkSource({
      file,
      source,
      engine: (flags.engine as "auto" | "memory" | "duckdb" | undefined) ?? "auto",
      history: typeof flags.history === "string" ? resolve(flags.history) : undefined,
    }, rules);
    out.write(flags.json ? JSON.stringify(result, null, 2) + "\n" : render(result));
    return result.status === "pass" ? 0 : 1;
  } catch (e) {
    err.write(`Sift could not run the check: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
}
