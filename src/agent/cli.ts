import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { reviewChange, type ChangeResult, type Expected } from "./change";
import { checkSource, type CheckResult } from "./check";
import { cleanFolder, renderClean } from "./clean";
import { draftRules } from "./draft";
import type { Source } from "./duck";
import { clean } from "./describe";
import { writeGlossary } from "./glossary";
import { hookCommand, unchecked, HOOK_CLIENTS, type HookClient } from "./hook";
import { loadRules } from "./rules";
import { SERVER_INFO } from "./mcp";
import { approveProposals } from "./proposals";
import { renderItem, renderReview, review } from "./review";
import { init, renderInit } from "./setup";
import { verifyReport, type VerifyResult } from "./verify";

// Sift on the command line, for n8n, cron or CI: no agent needed. Run with no
// arguments and the same file is the MCP server instead.
//
//   sift check <file> --rules rules.json [--history runs.jsonl] [--engine auto|memory|duckdb] [--json]
//   sift check --source '{"type":"duckdb","path":"wh.duckdb","table":"crm"}' --rules rules.json
//
// Exit code 0 when every limit passes, 1 when one fails, 2 when Sift could not
// run. A pipeline can stop an import on a non-zero exit.

export const CLI_COMMANDS = ["check", "change", "draft", "clean", "init", "hook", "review", "approve", "glossary", "verify", "help", "--help", "-h", "version", "--version"];

const USAGE = `Sift ${SERVER_INFO.version}: deterministic checks for customer data.

  siftdata check <file> --rules <rules.json> [options]
  siftdata check --source '<json>' --rules <rules.json> [options]
  siftdata change <before> <after> [--expect <expected.json>] [--rules <rules.json>] [--key <column>] [--as-of <date>]
  siftdata draft <file> --proposals <proposals.json> [--rules <rules.json>] [--values <column,column>]
  siftdata clean <folder> [--older-than <days>] [--yes]
  siftdata init [folder] [--rules <rules.json>] [--strict] [--hooks] [--ledger <file> | --no-ledger]
  siftdata hook --config <sift.hooks.json> [--client claude|codex]
  siftdata review <proposals.json> --rules <rules.json> [--data <file>] [--as-of <date>]
  siftdata approve <proposals.json> --rules <rules.json> [--data <file>] [--as-of <date>]
  siftdata glossary --rules <rules.json> [--terms <terms.json>]
  siftdata verify <report> [--ledger <file>] [--as-of <YYYY-MM-DD>] [--rules <rules.json>] [--no-data] [--require-figures]

Options:
  --history <file>   Append this run to a JSON Lines file and say what moved since the last run
  --engine <name>    auto (default), memory or duckdb
  --json             Print the full result as JSON

change checks what some work did to records: the file before it, the file
after it, and what it was meant to change. --expect is a JSON file such as
{"fields": ["phone"], "max_rows": 50}; anything else that changed fails. Keep
one beside each script that writes, and run change after it.

draft reads a file and proposes row rules that are true of it today (columns
never blank, columns with a few known values), for you to approve or refuse.
Values are written only for columns such as status or type. --values names
others whose values are safe to write down.

clean lists the files Sift wrote in that folder (ready and held files,
samples) and deletes them only with
--yes. Your own files and any folders inside are left alone.

init adds Sift to a project: its entry in .mcp.json and a short block in
CLAUDE.md. With --hooks it also adds Sift's hook to .claude/settings.json and
writes a starter sift.hooks.json. hook is what Claude Code then runs around
the agent's tool calls: it reads one call on standard input, saves a listed
tool's result for checking, and blocks a listed write that breaks the rules. review lists the rules an agent proposed, in plain English, with
each one's count on your file. approve asks you about each one and moves the
ones you accept into the rules file; it only runs in a terminal you are typing
into. glossary writes GLOSSARY.md beside the rules file: the approved
definitions, the terms seen in use, and what needs a decision. approve writes
it too. verify checks the figures in a report against the ledger of results
Sift gave. With --as-of, a figure that tested dates against another day is
stale. In CI, --rules names the rules file in this checkout (the ledger
records the path on the machine that counted), --no-data says the data files
are not here, so a missing one is not stale, and --require-figures fails a
report with no figure tagged.

Exit code: 0 pass, 1 a limit failed or a figure did not match, 2 could not run.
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
      if (["json", "yes", "strict", "no-ledger", "hooks", "no-data", "require-figures"].includes(name)) flags[name] = true;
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
    lines.push(`Since the last run (${r.sincePrevious.at}): ${moved.length ? moved.join(", ") : "no change"}`);
  }
  lines.push(r.status === "pass" ? "Result: pass" : `Result: FAIL (${r.failed.length} limit${r.failed.length === 1 ? "" : "s"} broken)`);
  return lines.join("\n") + "\n";
}

function renderVerify(r: VerifyResult): string {
  const lines = [`Sift verify: ${r.checked} figure${r.checked === 1 ? "" : "s"} checked against ${r.ledger}`];
  for (const c of r.claims) {
    const tag = c.status === "match" ? (c.stale ? "STALE" : "match") : "FAIL ";
    const about = c.status === "match"
      ? `${c.figure}${c.rounded ? ` (rounded from ${c.recorded})` : ""}${c.asOf ? `, as of ${c.asOf}` : ""}`
      : c.why ?? c.status;
    lines.push(`${tag}  ${clean(c.value ?? "").padStart(12)}  ${c.resultId}  ${about}${c.line ? `  (line ${c.line})` : ""}`);
    for (const s of c.stale ?? []) lines.push(`       ${s}`);
    if (c.note) lines.push(`       ${c.note}`);
  }
  if (r.untagged && r.untagged.count > 0) {
    lines.push(`Note: ${r.untagged.count} other number${r.untagged.count === 1 ? " carries" : "s carry"} no Sift result, e.g. ${(r.untagged.first ?? []).slice(0, 5).map(clean).join(", ")}.`);
  }
  lines.push(`Result: ${r.summary}`);
  return lines.join("\n") + "\n";
}

function renderChange(r: ChangeResult): string {
  const lines = [`Sift change: ${r.before} to ${r.after}, by ${r.key}`];
  for (const f of r.fields) lines.push(`      ${f.field}: ${f.rows} row${f.rows === 1 ? "" : "s"} (${f.blankToValue} filled in, ${f.valueToBlank} blanked, ${f.valueToValue} replaced)`);
  for (const p of r.problems) lines.push(`FAIL  ${p.what}${p.records.ids.length ? ` Records: ${p.records.ids.slice(0, 10).map(clean).join(", ")}${p.records.count > 10 ? ", ..." : ""}` : ""}`);
  for (const w of r.warnings) lines.push(`Note: ${w}`);
  lines.push(`Result: ${r.summary}`);
  return lines.join("\n") + "\n";
}

/** What approve needs from the terminal. Tests pass their own. */
export type Terminal = { interactive: boolean; ask: (question: string) => Promise<string>; close?: () => void };

function realTerminal(): Terminal {
  // One reader for the whole run, so an answer typed ahead is not lost.
  let rl: import("node:readline/promises").Interface | undefined;
  return {
    interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
    ask: async (question) => {
      if (!rl) {
        const { createInterface } = await import("node:readline/promises");
        rl = createInterface({ input: process.stdin, output: process.stdout });
      }
      return rl.question(question);
    },
    close: () => rl?.close(),
  };
}

const isoDate = (v: unknown, flag: string): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${flag} takes a date like 2026-11-01.`);
  return v;
};

/** Today, on this machine's calendar. Dates an approval; never used in a count. */
function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Run one command. Resolves to the exit code. */
/** All of stdin, read as a stream. readFileSync(0) fails with EAGAIN when
 * stdin is a pipe that isn't full yet, which is how Claude Code sends a large
 * tool call, so the hook must not use it. */
export function readStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on("data", (c: Buffer | string) => chunks.push(typeof c === "string" ? Buffer.from(c) : c));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    stream.on("error", reject);
  });
}

export async function runCli(argv: string[], out: Out = process.stdout, err: Out = process.stderr, terminal: Terminal = realTerminal(), stdinText?: string): Promise<number> {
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
  if (command === "change") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 2) throw new Error("change needs two files: siftdata change <before> <after> [--expect <expected.json>] [--rules <rules.json>] [--key <column>]");
      let expected: Expected | undefined;
      if (typeof flags.expect === "string") {
        const path = resolve(flags.expect);
        let text: string;
        try { text = readFileSync(path, "utf8"); } catch { throw new Error(`Could not read the --expect file at ${path}.`); }
        try { expected = JSON.parse(text) as Expected; } catch { throw new Error(`The --expect file at ${path} is not valid JSON.`); }
        if (typeof expected !== "object" || expected === null || Array.isArray(expected)) throw new Error(`The --expect file at ${path} must hold a JSON object, e.g. {"fields": ["phone"], "max_rows": 50}.`);
      }
      const r = await reviewChange({
        before: resolve(positional[0]), after: resolve(positional[1]), expected,
        ...(typeof flags.key === "string" ? { key: flags.key } : {}),
        asOf: isoDate(flags["as-of"], "--as-of"),
      }, typeof flags.rules === "string" ? loadRules(resolve(flags.rules)) : {});
      out.write(flags.json ? JSON.stringify(r, null, 2) + "\n" : renderChange(r));
      return r.status === "pass" ? 0 : 1;
    } catch (e) {
      err.write(`Sift could not check the change: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command === "draft") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 1 || typeof flags.proposals !== "string") throw new Error("draft needs a file and where to put the proposals: siftdata draft <file> --proposals <proposals.json> [--rules <rules.json>]");
      const r = await draftRules(resolve(positional[0]), resolve(flags.proposals), typeof flags.rules === "string" ? resolve(flags.rules) : undefined, typeof flags.values === "string" ? flags.values.split(",").map((c) => c.trim()).filter(Boolean) : []);
      out.write(flags.json ? JSON.stringify(r, null, 2) + "\n" : `${[`Drafted ${r.drafted.length} rule${r.drafted.length === 1 ? "" : "s"} from ${r.rows} rows of ${r.file}`, ...r.drafted.map((d) => `      ${clean(d)}`), ...(r.already.length ? [`Already there: ${r.already.map(clean).join(", ")}`] : []), ...(r.notDrafted.length ? [`Values not written, in case they are personal: ${r.notDrafted.map(clean).join(", ")}. If they are safe to write down, name them: --values ${clean(r.notDrafted[0])}`] : []), r.next].join("\n")}\n`);
      return 0;
    } catch (e) {
      err.write(`Sift could not draft rules: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command === "hook") {
    try {
      const { flags } = parseArgs(rest);
      if (typeof flags.config !== "string") throw new Error("hook needs the hooks file: siftdata hook --config <sift.hooks.json> [--client claude|codex]");
      const named = flags.client;
      if (named !== undefined && !HOOK_CLIENTS.includes(named as HookClient)) throw new Error(`--client is claude or codex, not ${String(named)}.`);
      let input = stdinText;
      if (input === undefined) {
        try { input = await readStdin(); } catch (e) {
          // Without the event Sift can't tell what is being called, so it can't
          // pass it: ask the person (refuse under Codex), as for a broken hooks file.
          out.write(JSON.stringify(unchecked(`Sift's hook could not read the call (${e instanceof Error ? e.message : String(e)}), so it was not checked.`, (named as HookClient | undefined) ?? "claude")));
          return 0;
        }
      }
      return await hookCommand(flags.config, input, out, err, named as HookClient | undefined);
    } catch (e) {
      // A hook that exits non-zero would get in the agent's way, so say why and step aside.
      err.write(`Sift hook: ${e instanceof Error ? e.message : String(e)}\n`);
      return 0;
    }
  }
  if (command === "init") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length > 1) throw new Error("init takes one folder: siftdata init [folder] [--rules <rules.json>] [--strict] [--hooks]");
      if (flags.ledger !== undefined && flags["no-ledger"]) throw new Error("Pass --ledger or --no-ledger, not both.");
      const r = init({
        folder: positional[0] ?? process.cwd(),
        version: SERVER_INFO.version,
        rules: typeof flags.rules === "string" ? flags.rules : undefined,
        strict: flags.strict === true,
        hooks: flags.hooks === true,
        ledger: flags["no-ledger"] ? false : typeof flags.ledger === "string" ? flags.ledger : undefined,
      });
      out.write(flags.json ? JSON.stringify(r, null, 2) + "\n" : renderInit(r));
      return 0;
    } catch (e) {
      err.write(`Sift could not set up: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command === "review" || command === "approve") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 1 || typeof flags.rules !== "string") {
        throw new Error(`${command} needs the proposals file and the rules file: siftdata ${command} <proposals.json> --rules <rules.json> [--data <file>]`);
      }
      const proposals = resolve(positional[0]);
      const rulesFile = resolve(flags.rules);
      const data = typeof flags.data === "string" ? resolve(flags.data) : undefined;
      const r = await review(proposals, rulesFile, data, isoDate(flags["as-of"], "--as-of"));
      if (command === "review") {
        const { seen: _seen, ...shown } = r;
        out.write(flags.json ? JSON.stringify(shown, null, 2) + "\n" : renderReview(r));
        return 0;
      }
      // Approving is a person's decision, one rule at a time. There is no
      // flag that says yes to everything, and no way to answer from a pipe.
      if (!terminal.interactive) {
        throw new Error("approve asks a person about each rule, so it only runs in a terminal someone is typing into. To read the proposals without approving, use: siftdata review. Nothing was changed.");
      }
      const waiting = r.items.filter((i) => i.status !== "same");
      if (waiting.length === 0) {
        out.write("Nothing is waiting for approval.\n");
        return 0;
      }
      out.write(`${waiting.length} proposal${waiting.length === 1 ? "" : "s"} for ${rulesFile}${r.rulesFileExists ? "" : " (it will be made)"}. Answer y to approve, n to leave it, q to stop.\n\n`);
      const yes: string[] = [];
      try {
        for (let n = 0; n < waiting.length; n++) {
          out.write(renderItem(waiting[n], n) + "\n");
          const a = (await terminal.ask("   Approve? [y/n/q] ")).trim().toLowerCase();
          out.write("\n");
          if (a === "q") break;
          if (a === "y" || a === "yes") yes.push(waiting[n].ref);
        }
      } finally {
        terminal.close?.();
      }
      if (yes.length === 0) {
        out.write("Nothing approved. Both files are as they were.\n");
        return 0;
      }
      const done = approveProposals(rulesFile, proposals, yes, today(), r.seen);
      out.write(`Approved ${done.approved.length}: ${done.approved.map(clean).join(", ")}\nWritten to ${done.rulesFile}. ${done.remaining} left in the proposals file.\n`);
      try {
        const g = writeGlossary(rulesFile, today(), typeof flags.terms === "string" ? resolve(flags.terms) : undefined);
        out.write(g.written ? `Glossary: ${g.written}\n` : `${g.skipped}\n`);
      } catch (e) {
        err.write(`The rules were approved, but the glossary was not written: ${e instanceof Error ? e.message : String(e)}\n`);
      }
      return 0;
    } catch (e) {
      err.write(`Sift could not ${command}: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command === "glossary") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 0 || typeof flags.rules !== "string") throw new Error("glossary needs the rules file: siftdata glossary --rules <rules.json> [--terms <terms.json>]");
      const g = writeGlossary(resolve(flags.rules), today(), typeof flags.terms === "string" ? resolve(flags.terms) : undefined);
      if (!g.written) throw new Error(g.skipped);
      out.write(`Glossary: ${g.written}\n`);
      return 0;
    } catch (e) {
      err.write(`Sift could not write the glossary: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  if (command === "verify") {
    try {
      const { positional, flags } = parseArgs(rest);
      if (positional.length !== 1) throw new Error("verify needs one report: siftdata verify <report> [--ledger <file>] [--as-of <YYYY-MM-DD>] [--rules <rules.json>] [--no-data] [--require-figures]");
      const ledger = typeof flags.ledger === "string" ? flags.ledger : (process.env.SIFT_LEDGER ?? "").trim();
      if (!ledger) throw new Error("verify needs the ledger: pass --ledger <file>, or set SIFT_LEDGER.");
      const asOf = flags["as-of"];
      const r = verifyReport(resolve(ledger), resolve(positional[0]), true, {
        ...(typeof asOf === "string" ? { asOf } : {}),
        ...(typeof flags.rules === "string" ? { rulesFile: resolve(flags.rules) } : {}),
        ...(flags["no-data"] ? { noData: true } : {}),
      });
      if (flags["require-figures"] && r.checked === 0) {
        r.status = "fail";
        r.summary = "Fail: no figure in the report carries a Sift result ID, and --require-figures was given.";
      }
      out.write(flags.json ? JSON.stringify(r, null, 2) + "\n" : renderVerify(r));
      return r.status === "pass" ? 0 : 1;
    } catch (e) {
      err.write(`Sift could not verify: ${e instanceof Error ? e.message : String(e)}\n`);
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
