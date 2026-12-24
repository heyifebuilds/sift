import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { checkSource, type CheckResult } from "./check";
import type { Condition } from "./conditions";
import { approvalPrompt, ASKING_MODES, issueTicket, readApproveArgs } from "./approval";
import { approvedQuery, queryId } from "./definitions";
import { dueForRecheck, listDefinitions, type SourceNotes } from "./held";
import { notice, openConflicts, readTerms, termKey, withTerms } from "./seen";
import { loadRules } from "./rules";
import type { Rules } from "./types";

// Sift as a hook: it tags along with the agent's own tool calls.
//
// Claude Code runs a hook around every tool call and hands it the call's
// exact input and result as JSON. `siftdata hook` uses that in two ways:
//
//   After a read   the tool's result is saved to a local file, so Sift can
//                  check it with no export and no row retyped by the model.
//                  With a rules file named for that tool, it is checked there
//                  and then, and the agent is told pass or fail.
//   Before a write the change the agent is about to send is checked against
//                  the rules file. A change that breaks it is blocked, with
//                  the reason, and nothing is sent.
//
// Only tools the hooks file names are touched. Sift never calls the tool
// itself, holds no credentials for it and makes no network call here.

export type HookTool = {
  /** A pattern for the whole tool name, e.g. "mcp__.*__execute_sql". */
  match: string;
  /** After a read: check the saved result against this rules file. */
  check_result_with?: string;
  /** After a read: append each check's counts to this file, so the next check
   * says what moved. Goes with check_result_with. Not the query log. */
  history?: string;
  /** Where the query's text sits in the call's input, e.g. "query" or "sql".
   * With it, each call is judged against the approved definitions. */
  query?: string;
  /** Where a title sits in the call's input, e.g. "name" on a tool that saves
   * a dashboard question. The title names what the query computes. */
  title?: string;
  /** Append one line per query to this file: the time, the tool, the query's
   * fingerprint and the definition it is the approved query for, if any.
   * Never the query's text or a row. */
  query_log?: string;
  /** Before a write: what to check in the call's input. */
  write?: {
    rules: string;
    /** Where the changed records sit in the input, e.g. "records". Left out: the input itself. */
    records?: string;
    /** Where the new values sit in each record, e.g. "fields". Left out: the record itself. */
    fields?: string;
    /** Where the record's ID sits in each record, e.g. "id". Used only in the log. */
    id?: string;
    /** The most records one call may change. */
    max_records?: number;
    /** Append one line per allowed or blocked write to this file: counts, field names and IDs, never values. */
    log?: string;
  };
};

export type HookConfig = {
  /** Where results are saved, relative to the hooks file. Default .sift/captures. */
  capture_dir?: string;
  /** Saved results older than this are deleted on every run. Default 24. */
  keep_hours?: number;
  /** The rules file that holds the team's approved definitions. The agent is
   * told them at the start of a session, and a query is judged against them. */
  definitions?: string;
  /** Sift's record of terms seen in use. With it, the hook notes each named
   * calculation in a query and says when a name is computed two ways. */
  terms?: string;
  /** With terms: the only names to follow, besides the approved ones. Left
   * out, every name a query gives a calculation is followed. */
  watch?: string[];
  /** A definition whose source was last read this many days ago is due a
   * re-check. Default 90. */
  recheck_days?: number;
  tools: HookTool[];
};

export type HookEvent = { hook_event_name?: string; tool_name?: string; tool_input?: unknown; tool_response?: unknown; permission_mode?: string; turn_id?: unknown };

/** The agent running the hook. Codex reads Claude Code's hook format, with
 * one difference that matters here: it has no "ask". A PreToolUse "ask" is a
 * failed hook run in Codex, and the call goes ahead. So under Codex, where
 * Sift would ask, it refuses. */
export type HookClient = "claude" | "codex";
export const HOOK_CLIENTS: HookClient[] = ["claude", "codex"];
/** Codex sends turn_id with every tool event; Claude Code doesn't. */
export const clientOf = (event: HookEvent, named?: HookClient): HookClient =>
  // Either sign of Codex wins: treating Codex as Claude Code would let an
  // "ask" through, while the reverse only refuses a chat approval.
  named === "codex" || event.turn_id !== undefined ? "codex" : "claude";

export type HookOutcome = {
  /** What to print for Claude Code, as JSON. Nothing printed lets the call carry on. */
  output?: Record<string, unknown>;
  captured?: string;
  blocked?: boolean;
  cleared?: number;
};

const TOP_KEYS = ["capture_dir", "keep_hours", "definitions", "terms", "watch", "recheck_days", "tools"];
const TOOL_KEYS = ["match", "check_result_with", "history", "query", "title", "query_log", "write"];
const WRITE_KEYS = ["rules", "records", "fields", "id", "max_records", "log"];
const plain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function unknownKeys(o: Record<string, unknown>, known: string[], where: string): void {
  const bad = Object.keys(o).filter((k) => !known.includes(k));
  if (bad.length) throw new Error(`${where} has ${bad.length === 1 ? "a setting" : "settings"} Sift doesn't know: ${bad.map((k) => `"${k}"`).join(", ")}. Known settings: ${known.join(", ")}.`);
}

/** Check a parsed hooks file. Throws with a plain message on bad input. */
export function checkHookConfig(parsed: unknown, where = "The hooks file"): HookConfig {
  if (!plain(parsed)) throw new Error(`${where} must hold a JSON object.`);
  unknownKeys(parsed, TOP_KEYS, where);
  if (parsed.capture_dir !== undefined && (typeof parsed.capture_dir !== "string" || parsed.capture_dir.trim() === "")) throw new Error(`${where}: capture_dir must be a folder path.`);
  if (parsed.keep_hours !== undefined && (typeof parsed.keep_hours !== "number" || !(parsed.keep_hours >= 0))) throw new Error(`${where}: keep_hours must be a number of hours, 0 or more.`);
  if (parsed.definitions !== undefined && (typeof parsed.definitions !== "string" || parsed.definitions.trim() === "")) throw new Error(`${where}: definitions must be the path of the rules file that holds them.`);
  if (parsed.terms !== undefined && (typeof parsed.terms !== "string" || parsed.terms.trim() === "")) throw new Error(`${where}: terms must be the path of the file Sift keeps seen terms in, e.g. ".sift/terms.json".`);
  if (parsed.watch !== undefined) {
    if (!Array.isArray(parsed.watch) || parsed.watch.some((w) => typeof w !== "string" || termKey(w) === "")) throw new Error(`${where}: watch must be a list of the names to follow, e.g. ["orders", "first_order"].`);
    if (parsed.terms === undefined) throw new Error(`${where}: watch says which names Sift keeps in the terms file, so it goes with terms, e.g. ".sift/terms.json".`);
  }
  if (parsed.recheck_days !== undefined && (!Number.isInteger(parsed.recheck_days) || (parsed.recheck_days as number) < 1)) throw new Error(`${where}: recheck_days must be a whole number of days, 1 or more.`);
  if (!Array.isArray(parsed.tools)) throw new Error(`${where} needs tools, a list with one entry per tool to watch, e.g. [{"match": "mcp__.*__execute_sql"}].`);
  parsed.tools.forEach((t, i) => {
    const at = `${where}: tools[${i}]`;
    if (!plain(t)) throw new Error(`${at} must be an object.`);
    unknownKeys(t, TOOL_KEYS, at);
    if (typeof t.match !== "string" || t.match.trim() === "") throw new Error(`${at} needs match, a pattern for the tool's name, e.g. "mcp__.*__execute_sql".`);
    try { new RegExp(t.match); } catch { throw new Error(`${at}.match is not a valid pattern: ${t.match}`); }
    for (const k of ["check_result_with", "history", "query_log"] as const) {
      if (t[k] !== undefined && typeof t[k] !== "string") throw new Error(`${at}.${k} must be a file path.`);
    }
    if (t.query !== undefined && (typeof t.query !== "string" || t.query.trim() === "")) throw new Error(`${at}.query must name where the query's text sits in the call's input, e.g. "query".`);
    if (t.title !== undefined && (typeof t.title !== "string" || t.title.trim() === "")) throw new Error(`${at}.title must name where a title sits in the call's input, e.g. "name".`);
    if (t.title !== undefined && t.query === undefined) throw new Error(`${at}.title goes with query.`);
    if (t.query_log !== undefined && t.query === undefined) throw new Error(`${at}.query_log goes with query.`);
    if (t.history !== undefined && t.history === t.query_log) throw new Error(`${at}: history and query_log are different files. history holds the counts from each check of a result; query_log holds one line per query. Give each its own path, e.g. ".sift/checks.jsonl" and ".sift/queries.jsonl".`);
    if (t.query_log !== undefined && parsed.definitions === undefined) throw new Error(`${at}.query_log records which approved definition each query is for, so the hooks file needs definitions: the path of the rules file that holds them.`);
    if (t.write === undefined) return;
    if (!plain(t.write)) throw new Error(`${at}.write must be an object, e.g. {"rules": "rules.json", "records": "records", "fields": "fields"}.`);
    unknownKeys(t.write, WRITE_KEYS, `${at}.write`);
    if (typeof t.write.rules !== "string") throw new Error(`${at}.write needs rules, the rules file a change is checked against.`);
    for (const k of ["records", "fields", "id", "log"] as const) {
      if (t.write[k] !== undefined && typeof t.write[k] !== "string") throw new Error(`${at}.write.${k} must be text.`);
    }
    if (t.write.max_records !== undefined && (!Number.isInteger(t.write.max_records) || (t.write.max_records as number) < 1)) throw new Error(`${at}.write.max_records must be a whole number, 1 or more.`);
  });
  return parsed as unknown as HookConfig;
}

export function loadHookConfig(path: string): HookConfig {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { throw new Error(`No hooks file at ${path}.`); }
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error(`${path} is not valid JSON.`); }
  return checkHookConfig(parsed, path);
}

/** JSON out of a tool's text. Some connectors wrap it in markers, such as
 * <data boundary=...>, so when the text is not JSON as it stands, take what
 * sits between the first { or [ and the last } or ]. */
function jsonIn(text: string): unknown {
  try { return JSON.parse(text); } catch { /* wrapped: look inside */ }
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((i) => i !== -1).sort((a, b) => a - b);
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  for (const start of starts) {
    if (end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch { /* try the next start */ } }
  }
  return undefined;
}

/** A query result given as column names and rows of values becomes a list of
 * records, so every column keeps its name. Anything else is left as it is. */
function namedRows(d: unknown): unknown {
  if (!plain(d)) return d;
  const cols = d.columns ?? d.cols;
  const rows = d.rows;
  if (!Array.isArray(cols) || !Array.isArray(rows) || !rows.every(Array.isArray)) return d;
  const names = cols.map((c, i) => String((plain(c) ? c.name ?? c.display_name : c) ?? `column_${i + 1}`));
  return (rows as unknown[][]).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? null])));
}

/** Some connectors put the rows in a text field, with a warning about
 * untrusted data around them: {"result": "... [{...}] ..."}. When that field
 * is all there is and it holds rows, the rows are the data. */
function rowsInText(d: unknown): unknown {
  if (!plain(d) || Object.keys(d).length !== 1 || typeof d.result !== "string") return d;
  const inner = namedRows(jsonIn(d.result));
  return Array.isArray(inner) && inner.every(plain) ? inner : d;
}

/** The data in a tool's result: structured content, else JSON in its text,
 * else the text. Undefined when the result holds neither. */
export function resultData(r: unknown): unknown {
  return rowsInText(resultDataAsGiven(r));
}

function resultDataAsGiven(r: unknown): unknown {
  if (plain(r) && r.structuredContent !== undefined) return namedRows(r.structuredContent);
  const parts = Array.isArray(r) ? r : plain(r) && Array.isArray(r.content) ? r.content : null;
  const text = parts
    ? parts.filter((p): p is { type: string; text: string } => plain(p) && p.type === "text" && typeof p.text === "string").map((p) => p.text).join("")
    : typeof r === "string" ? r : null;
  if (text === null) return r === undefined || r === null ? undefined : namedRows(r);
  const parsed = jsonIn(text);
  return parsed === undefined ? text : namedRows(parsed);
}

/** A value at a dotted path. "" is the value itself. */
const at = (o: unknown, path: string | undefined): unknown =>
  path ? path.split(".").reduce<unknown>((x, k) => (plain(x) ? x[k] : undefined), o) : o;

/** The columns a condition reads. */
function fieldsOf(c: Condition): string[] {
  const o = c as Record<string, unknown>;
  if (typeof o.field === "string") return [o.field];
  if (Array.isArray(o.days_between)) return o.days_between as string[];
  const inner = [...((o.all as Condition[]) ?? []), ...((o.any as Condition[]) ?? []), ...(o.not ? [o.not as Condition] : [])];
  return inner.flatMap(fieldsOf);
}

const SAVED = /^.+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:-\d+)?\.(?:json|txt)$/;

/** Delete saved results older than the limit. Only files this hook names. */
export function clearCaptures(dir: string, keepHours: number, now: number): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const name of readdirSync(dir)) {
    if (!SAVED.test(name)) continue;
    const p = join(dir, name);
    try {
      const s = lstatSync(p);
      if (s.isFile() && now - s.mtimeMs >= keepHours * 3_600_000) { unlinkSync(p); n++; }
    } catch { /* gone already */ }
  }
  return n;
}

function captureDir(config: HookConfig, base: string): string {
  const dir = resolve(base, config.capture_dir ?? join(".sift", "captures"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} is a link to another folder, so Sift won't save into it.`);
  return dir;
}

/** Write a new file, never over an existing one or through a link. */
function saveNew(dir: string, stem: string, ext: string, text: string): string {
  for (let i = 0; i < 50; i++) {
    const p = join(dir, `${stem}${i ? `-${i}` : ""}.${ext}`);
    try { writeFileSync(p, text, { flag: "wx", mode: 0o600 }); return p; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  throw new Error(`Could not save a new file in ${dir}.`);
}

function checkLines(r: CheckResult): string {
  const broken = r.limits.filter((l) => !l.pass).map((l) => `${l.name}: ${l.count} of ${r.rows} rows (${l.sharePct}, max ${l.maxPct})`);
  const notes = r.warnings.map((w) => `Note: ${w}`);
  return [r.summary, ...broken, ...notes].join("\n");
}

/** " (412 rows, 6 columns)", so the agent knows the size without reading it. */
function sizeOf(data: unknown): string {
  const rows = Array.isArray(data) ? data : plain(data) && Array.isArray(data.rows) ? data.rows : undefined;
  if (!rows) return "";
  const n = (x: number, one: string) => `${x.toLocaleString("en-GB")} ${one}${x === 1 ? "" : "s"}`;
  const columns = new Set(rows.flatMap((r) => (plain(r) ? Object.keys(r) : [])));
  return ` (${n(rows.length, "row")}${columns.size ? `, ${n(columns.size, "column")}` : ""})`;
}

const stampOf = (now: number) => new Date(now).toISOString().replace(/[:.]/g, "-");
const safeName = (tool: string) => tool.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);

/** Run the hook for one event. `base` is the folder paths in the hooks file are relative to. */
export async function runHook(event: HookEvent, config: HookConfig, base: string, now: number = Date.now(), client: HookClient = clientOf(event)): Promise<HookOutcome> {
  if (event.hook_event_name === "SessionStart") {
    const text = sessionBrief(config, base, now);
    return text ? { output: { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } } } : {};
  }
  const tool = typeof event.tool_name === "string" ? event.tool_name : "";
  // Approving a definition in the chat: put it to the person.
  if (event.hook_event_name === "PreToolUse" && /(?:^|__)sift_terms$/.test(tool) && plain(event.tool_input) && event.tool_input.approve !== undefined) {
    return approvalGate(event, now, client);
  }
  const entry = config.tools.find((t) => new RegExp(`^(?:${t.match})$`).test(tool));
  if (!entry) return {};

  if (event.hook_event_name === "PostToolUse") {
    if (entry.write?.log) logWrite(entry, event, base, now, "sent");
    if (entry.write && !entry.check_result_with) return {};
    const dir = captureDir(config, base);
    const cleared = clearCaptures(dir, config.keep_hours ?? 24, now);
    const data = resultData(event.tool_response);
    const verdict = judge(entry, event, config, base, now, Array.isArray(data) ? data.length : undefined);
    if (data === undefined) return { cleared, ...(verdict ? { output: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: verdict } } } : {}) };
    const isText = typeof data === "string";
    const file = saveNew(dir, `${safeName(tool)}-${stampOf(now)}`, isText ? "txt" : "json", isText ? data : JSON.stringify(data));
    let note = isText
      ? `Sift saved this tool's result to ${file}, but it is text, not a table, so Sift can't check it.`
      : `Sift saved this tool's exact result to ${file}${sizeOf(data)}. To count or check it, give Sift that file. Don't retype the rows.`;
    if (!isText && entry.check_result_with) {
      try {
        const rules = loadRules(resolve(base, entry.check_result_with));
        // A saved result has a new path each time, so the history files it
        // under the tool, and under the query when the hooks file says where
        // the query is: the same query is then compared run to run.
        const text = entry.query ? at(event.tool_input, entry.query) : undefined;
        const as = `${tool}${typeof text === "string" && text.trim() !== "" ? ` query ${queryId(text)}` : ""}`;
        const r = await checkSource({ file, ...(entry.history ? { history: resolve(base, entry.history), as } : {}) }, rules);
        note += r.status === "pass" ? ` Sift check: ${r.summary}` : ` Sift check FAILED on this result. Tell the person before using these rows.\n${checkLines(r)}`;
      } catch (e) {
        note += ` Sift could not check it: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
    if (verdict) note += `\n${verdict}`;
    return { captured: file, cleared, output: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note } } };
  }

  if (event.hook_event_name === "PreToolUse" && entry.write) {
    const reasons = await writeProblems(entry, event, config, base, now);
    if (reasons.length === 0) return {};
    if (entry.write.log) logWrite(entry, event, base, now, "blocked");
    return {
      blocked: true,
      output: { hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Sift blocked this write.\n${reasons.join("\n")}\nNothing was sent. Change the call, or ask the person to change the rules file.`,
      } },
    };
  }
  return {};
}

/** An approval is only the person's if Claude Code stops and asks them. */
function approvalGate(event: HookEvent, now: number, client: HookClient): HookOutcome {
  const decide = (permissionDecision: "ask" | "deny", permissionDecisionReason: string): HookOutcome =>
    ({ ...(permissionDecision === "deny" ? { blocked: true } : {}), output: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } } });
  try {
    const a = readApproveArgs((event.tool_input as Record<string, unknown>).approve);
    if (client === "codex") {
      return decide("deny", `Sift did not ask for this approval. Codex can't stop a call to ask the person, and only a person may approve a definition. They can approve in their own terminal: npx @heyife/siftdata approve ${a.proposals} --rules ${a.rules}. Do not run that for them.`);
    }
    if (!ASKING_MODES.includes(event.permission_mode ?? "")) {
      return decide("deny", `Sift did not ask for this approval. Claude Code is in a mode that doesn't stop to ask the person (${event.permission_mode ?? "not stated"}), and only a person may approve a definition. They can approve in their own terminal: npx @heyife/siftdata approve ${a.proposals} --rules ${a.rules}. Do not run that for them.`);
    }
    const { text, id } = approvalPrompt(a);
    issueTicket(a, id, now);
    return decide("ask", text);
  } catch (e) {
    return decide("deny", `Sift could not put this approval to the person: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** What the agent is told when a session starts. It is kept short: the
 * approved terms by name (the first 40 when there are very many),
 * and anything waiting on the person. Names only, never data. Nothing at all
 * unless the hooks file turns definitions or terms on. */
const NAMES = 40;
export function sessionBrief(config: HookConfig, base: string, now: number = Date.now()): string {
  if (!config.definitions && !config.terms) return "";
  const lines: string[] = [];
  let rules: Rules | undefined;
  if (config.definitions) {
    try { rules = loadRules(resolve(base, config.definitions)); } catch (e) {
      return `Sift could not read the team's definitions (${e instanceof Error ? e.message : String(e)}). Tell the person before reporting a figure that uses one of the team's terms.`;
    }
    const approved = listDefinitions(rules, false).filter((d) => !d.unapproved);
    if (approved.length === 0) {
      lines.push("This team keeps its definitions in Sift and has approved none yet. If you report a figure for a business term, say the definition is your own, and offer once to set it up as an approved one.");
    } else {
      const more = approved.length - NAMES;
      lines.push(`Approved terms, held by Sift: ${approved.slice(0, NAMES).map((d) => d.name).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Before you report a figure for one, call sift_definitions${approved.length > 12 ? " with term" : ""} for the approved version and use it, never your own.`);
      const due = dueForRecheck(rules, now, config.recheck_days ?? 90, sourceNotes(config, base));
      if (due.changed.length) lines.push(`Needs re-approval, because the source no longer says what was approved: ${due.changed.join(", ")}. Say so if you report a figure for one.`);
      if (due.old.length) lines.push(`Due a re-check (not looked at in ${config.recheck_days ?? 90} days or more): ${due.old.slice(0, 12).join(", ")}${due.old.length > 12 ? ` and ${due.old.length - 12} more` : ""}. When one comes up, re-read its source or ask the person if it still holds, then tell Sift (sift_definitions with sources).`);
    }
  }
  if (config.terms) {
    try {
      const store = readTerms(resolve(base, config.terms));
      const open = openConflicts({ ...store, watch: watched(config) }, rules);
      if (open.length) lines.push(`Computed two ways and not settled: ${open.slice(0, 12).join(", ")}. If one comes up, ask the person which is meant (sift_terms shows both).`);
    } catch { /* a broken terms file is reported when a query is judged */ }
  }
  return lines.join("\n");
}

const watched = (config: HookConfig) => config.watch?.map(termKey);

function sourceNotes(config: HookConfig, base: string): SourceNotes {
  if (!config.terms) return {};
  try { return readTerms(resolve(base, config.terms)); } catch { return {}; }
}

/** Judge the query in a call against the approved definitions and the terms
 * seen in use, log it, and say what the agent should know. Most queries have
 * nothing to do with a term, and for those this says nothing. */
function judge(entry: HookTool, event: HookEvent, config: HookConfig, base: string, now: number, rows?: number): string | undefined {
  if (!entry.query || (!config.definitions && !config.terms)) return undefined; // query alone only names the history
  const text = at(event.tool_input, entry.query);
  if (typeof text !== "string" || text.trim() === "") return `Sift could not find the query in this call (at "${entry.query}"), so it was not judged against the approved definitions.`;
  let rules: Rules | undefined;
  if (config.definitions) {
    try { rules = loadRules(resolve(base, config.definitions)); } catch (e) {
      return `Sift could not judge this query against the approved definitions: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const exact = rules ? approvedQuery(rules, text) : null;
  const title = entry.title ? at(event.tool_input, entry.title) : undefined;
  const ctx = { tool: String(event.tool_name ?? ""), ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}), now, rules, ...(exact ? { exactFor: exact.name } : {}) };
  const notes: string[] = exact ? [`This is the approved query for "${exact.name}" (approved ${exact.approved}). A figure from it can be called ${exact.name}.`] : [];
  let sameAs: string[] = [];
  try {
    const seen = config.terms
      ? withTerms(resolve(base, config.terms), (store) => {
          store.watch = watched(config);
          const n = notice(store, text, ctx);
          for (const name of [...(exact ? [exact.name] : []), ...n.approvedAs]) (store.runs ??= {})[name] = { at: new Date(now).toISOString(), ...(rows !== undefined ? { rows } : {}) };
          return n;
        })
      : notice({ kind: "sift-terms", terms: {} }, text, ctx);
    notes.push(...seen.notes);
    sameAs = seen.approvedAs;
  } catch (e) {
    notes.push(`Sift could not record the terms in this query: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (entry.query_log) {
    try {
      const path = resolve(base, entry.query_log);
      mkdirSync(dirname(path), { recursive: true });
      if (!existsSync(path) || statSync(path).isFile()) {
        appendFileSync(path, JSON.stringify({ at: new Date(now).toISOString(), tool: event.tool_name, queryId: queryId(text), definition: exact?.name ?? sameAs[0] ?? null }) + "\n");
      }
    } catch { /* the log never stops a call */ }
  }
  return notes.length ? notes.map((n) => `Sift: ${n}`).join("\n") : undefined;
}

function changeIn(entry: HookTool, event: HookEvent): { records: unknown[]; values: Array<Record<string, unknown>>; fields: string[] } {
  const w = entry.write!;
  const found = at(event.tool_input, w.records);
  const records = Array.isArray(found) ? found : plain(found) ? [found] : [];
  const values = records.map((r) => at(r, w.fields)).filter(plain);
  return { records, values, fields: [...new Set(values.flatMap((v) => Object.keys(v)))] };
}

/** Why this write must not go, each a plain sentence. Empty when it may.
 * A write Sift cannot read or check is blocked: a check that could not run is
 * not a pass. */
async function writeProblems(entry: HookTool, event: HookEvent, config: HookConfig, base: string, now: number): Promise<string[]> {
  const w = entry.write!;
  let rules: Rules;
  try { rules = loadRules(resolve(base, w.rules)); } catch (e) {
    return [`Sift could not read the rules file for this tool: ${e instanceof Error ? e.message : String(e)}`];
  }
  const { records, values, fields } = changeIn(entry, event);
  if (records.length === 0 || values.length !== records.length) {
    return [`Sift could not find the change in this call (records at "${w.records ?? ""}", new values at "${w.fields ?? ""}"), so it can't be checked.`];
  }
  const reasons: string[] = [];
  // Matched without regard to case or outer spaces, as sift_review_change does:
  // some write tools treat "Owner" and "owner" as the same field.
  const handsOff = new Set((rules.hands_off ?? []).map((f) => f.trim().toLowerCase()));
  const locked = fields.filter((f) => handsOff.has(f.trim().toLowerCase()));
  if (locked.length) reasons.push(`It changes ${locked.join(", ")}, which the rules file lists under hands_off.`);
  if (w.max_records !== undefined && records.length > w.max_records) reasons.push(`It changes ${records.length} records in one call; the limit for this tool is ${w.max_records}.`);
  // A rule on a field this change doesn't set can't be judged from the call,
  // so only rules whose fields are all in the change are run.
  const usable = (rules.row_rules ?? []).filter((r) => { const f = fieldsOf(r.must); return f.length > 0 && f.every((x) => fields.includes(x)); });
  if (usable.length) {
    let file: string | undefined;
    try {
      const dir = captureDir(config, base);
      const columns = Object.fromEntries(fields.map((f) => [f, null]));
      file = saveNew(dir, `proposed-${stampOf(now)}`, "json", JSON.stringify(values.map((v) => ({ ...columns, ...v }))));
      const r = await checkSource({ file }, { ...(rules.as_of ? { as_of: rules.as_of } : {}), row_rules: usable });
      if (r.status === "fail") reasons.push(`The new values break ${r.failed.length === 1 ? "a team rule" : "team rules"}:\n${checkLines(r)}`);
    } catch (e) {
      reasons.push(`Sift could not check the new values: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (file) { try { unlinkSync(file); } catch { /* already gone */ } }
    }
  }
  return reasons;
}

function logWrite(entry: HookTool, event: HookEvent, base: string, now: number, outcome: "sent" | "blocked"): void {
  const w = entry.write!;
  try {
    const { records, fields } = changeIn(entry, event);
    const ids = w.id ? records.map((r) => at(r, w.id)).filter((v) => typeof v === "string" || typeof v === "number").slice(0, 200) : [];
    const path = resolve(base, w.log!);
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path) && !statSync(path).isFile()) return;
    appendFileSync(path, JSON.stringify({ at: new Date(now).toISOString(), tool: event.tool_name, outcome, records: records.length, fields, ...(w.id ? { ids } : {}) }) + "\n");
  } catch { /* the log never stops a call */ }
}

/** A call Sift could not check: Claude Code asks the person; Codex can't
 * ask, so the call is refused rather than let through unchecked. */
export function unchecked(reason: string, client: HookClient): Record<string, unknown> {
  return client === "codex"
    ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `${reason} Codex can't ask the person, so Sift refused it. Tell the person why. Don't edit the hooks file or work around Sift yourself.` } }
    : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason } };
}

/** `siftdata hook`: read one event, print the outcome. Always exits 0, so a
 * fault in Sift never breaks the agent's call; a configured write is the one
 * case that fails shut, and it does so by printing a block, not by crashing. */
export async function hookCommand(configPath: string, stdin: string, out: { write: (s: string) => unknown }, err: { write: (s: string) => unknown }, named?: HookClient): Promise<number> {
  let event: HookEvent = {};
  try {
    event = JSON.parse(stdin) as HookEvent;
    const path = resolve(configPath);
    const outcome = await runHook(event, loadHookConfig(path), dirname(path), Date.now(), clientOf(event, named));
    if (outcome.output) out.write(JSON.stringify(outcome.output));
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    err.write(`Sift hook: ${why}\n`);
    // Unreadable input has no event name. Claude Code would ask about nothing,
    // so stay quiet there; under Codex, refuse rather than pass a call unread.
    if (event.hook_event_name === "PreToolUse" || (event.hook_event_name === undefined && named === "codex")) {
      out.write(JSON.stringify(unchecked(`Sift's hook could not run (${why}), so this call was not checked.`, clientOf(event, named))));
    }
  }
  return 0;
}
