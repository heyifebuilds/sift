#!/usr/bin/env node
// PROOF OF CONCEPT, not part of the released package.
//
// A Claude Code hook that lets Sift tag along with an agent's MCP calls:
//
//   PostToolUse: saves the tool's exact result to a local file, so Sift can
//                check it without the model retyping a row. Runs a Sift check
//                on it when the config names a rules file for that tool.
//   PreToolUse:  for a tool the config lists as a write, checks the change the
//                agent is about to send against the rules file and blocks the
//                call when it breaks one.
//
// Claude Code passes the call as JSON on stdin. Nothing here touches the
// network or the tool the agent is calling.
//
//   node sift-hook.mjs --config sift-hooks.json
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const arg = (name) => { const i = process.argv.indexOf(name); return i === -1 ? undefined : process.argv[i + 1]; };
const configPath = resolve(arg("--config") ?? "sift-hooks.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
const base = dirname(configPath);
const event = JSON.parse(readFileSync(0, "utf8"));
const tool = event.tool_name ?? "";
const entry = (config.tools ?? []).find((t) => new RegExp(`^(?:${t.match})$`).test(tool));

/** Run `siftdata check` and return its exit code and text. 0 pass, 1 fail, 2 could not run. */
function siftCheck(file, rules) {
  const cmd = config.sift ?? ["npx", "-y", "@heyife/siftdata"];
  try {
    return { code: 0, text: execFileSync(cmd[0], [...cmd.slice(1), "check", file, "--rules", resolve(base, rules)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { code: e.status ?? 2, text: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** A value at a dotted path, e.g. "fields" or "record.properties". "" is the whole thing. */
const at = (o, path) => (path ? path.split(".").reduce((x, k) => (x == null ? x : x[k]), o) : o);

/** JSON out of a tool's text. Some connectors wrap it in markers, such as
 * <data boundary=...> ... </data>, so when the text is not JSON as it stands,
 * take what sits between the first { or [ and the last } or ]. */
function jsonIn(text) {
  try { return JSON.parse(text); } catch { /* wrapped: look inside */ }
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((i) => i !== -1);
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  for (const start of starts.sort((x, y) => x - y)) {
    if (end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch { /* try the next start */ } }
  }
  return undefined;
}

/** A query result given as column names and rows of values becomes a list of
 * records, so every column keeps its name. Anything else is left as it is. */
function namedRows(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return d;
  const cols = d.columns ?? d.cols, rows = d.rows;
  if (!Array.isArray(cols) || !Array.isArray(rows) || !rows.every(Array.isArray)) return d;
  const names = cols.map((c, i) => String((c && typeof c === "object" ? c.name ?? c.display_name : c) ?? `column_${i + 1}`));
  return rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? null])));
}

/** The data in an MCP result: structured content, else JSON in its text, else the result as it is. */
function resultData(r) {
  if (r && typeof r === "object" && !Array.isArray(r) && r.structuredContent !== undefined) return namedRows(r.structuredContent);
  const parts = Array.isArray(r) ? r : Array.isArray(r?.content) ? r.content : null;
  const text = parts ? parts.filter((p) => p?.type === "text").map((p) => p.text).join("") : typeof r === "string" ? r : null;
  if (text === null) return namedRows(r);
  const parsed = jsonIn(text);
  return parsed === undefined ? text : namedRows(parsed);
}

const say = (o) => process.stdout.write(JSON.stringify(o));

if (event.hook_event_name === "PostToolUse") {
  // Only tools the config names are saved: a result is real data on disk.
  if (!entry) process.exit(0);
  const dir = resolve(base, config.capture_dir ?? ".sift-captures");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const data = resultData(event.tool_response);
  const file = join(dir, `${tool}-${stamp}.json`);
  writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data), { mode: 0o600 });
  let note = `Sift saved this tool's exact result to ${file}. To count or check it, give Sift that file. Don't retype the rows.`;
  if (entry?.check_result_with) {
    const r = siftCheck(file, entry.check_result_with);
    note += r.code === 0 ? ` Sift check: ${r.text.trim().split("\n")[0]}`
      : r.code === 1 ? ` Sift check FAILED on this result:\n${r.text.trim()}`
      : ` Sift could not check it: ${r.text.trim().split("\n")[0]}`;
  }
  say({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note } });
  process.exit(0);
}

if (event.hook_event_name === "PreToolUse" && entry?.write) {
  const w = entry.write;
  const rules = JSON.parse(readFileSync(resolve(base, w.rules), "utf8"));
  const found = at(event.tool_input, w.records ?? "");
  const records = Array.isArray(found) ? found : found && typeof found === "object" ? [found] : [];
  const reasons = [];
  if (records.length === 0) reasons.push(`Sift could not find the change in this call (looked at "${w.records ?? ""}"), so it can't be checked.`);
  const fields = [...new Set(records.flatMap((r) => Object.keys(at(r, w.fields ?? "") ?? {})))];
  const locked = fields.filter((f) => (rules.hands_off ?? []).includes(f));
  if (locked.length) reasons.push(`It changes ${locked.join(", ")}, which the rules file lists under hands_off.`);
  if (w.max_records !== undefined && records.length > w.max_records) reasons.push(`It changes ${records.length} records in one call; the limit here is ${w.max_records}.`);
  if (records.length && (rules.row_rules ?? []).length && reasons.length === 0) {
    // Check the values being sent against the team's row rules. A rule on a
    // field this change doesn't set can't be judged from the call, so only
    // rules whose fields are all in the change are run.
    const fieldsOf = (c) => (c.field ? [c.field] : [...(c.all ?? []), ...(c.any ?? []), ...(c.not ? [c.not] : [])].flatMap(fieldsOf));
    const usable = rules.row_rules.filter((r) => fieldsOf(r.must).every((f) => fields.includes(f)));
    if (usable.length) {
      const dir = resolve(base, config.capture_dir ?? ".sift-captures");
      mkdirSync(dir, { recursive: true });
      const proposed = join(dir, `proposed-${Date.now()}.json`);
      const subset = join(dir, `proposed-${Date.now()}.rules.json`);
      writeFileSync(proposed, JSON.stringify(records.map((r) => at(r, w.fields ?? ""))), { mode: 0o600 });
      writeFileSync(subset, JSON.stringify({ row_rules: usable }), { mode: 0o600 });
      const r = siftCheck(proposed, subset);
      if (r.code === 1) reasons.push(`The values break a team rule:\n${r.text.trim()}`);
      else if (r.code !== 0) reasons.push(`Sift could not check the values: ${r.text.trim().split("\n")[0]}`);
    }
  }
  if (reasons.length) {
    say({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
      permissionDecisionReason: `Sift blocked this write. ${reasons.join(" ")} Nothing was sent. Change the call, or ask the person to change the rules file.` } });
  }
  process.exit(0);
}
process.exit(0);
