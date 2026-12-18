// Sift as a hook: it saves a listed tool's exact result for checking, and
// blocks a listed write that breaks the rules file. The tool names and data
// are made up; the result shape (one text part, JSON inside markers) is the
// one a real connector gave.
import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStdin, runCli } from "./cli";
import { PassThrough } from "node:stream";
import { checkHookConfig, hookCommand, resultData, runHook, type HookConfig } from "./hook";

const root = mkdtempSync(join(tmpdir(), "sift-hook-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
function project(): string {
  const dir = join(root, `p${++n}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "rules.json"), JSON.stringify({
    row_id_field: "id",
    hands_off: ["owner"],
    row_rules: [
      { name: "status allowed", must: { field: "status", op: "in", value: ["open", "closed"] } },
      { name: "orders not negative", must: { field: "orders", op: "gte", value: 0 } },
    ],
  }));
  return dir;
}
const QUERY = "mcp__1a2b3c4d-0000__execute_sql";
const UPDATE = "mcp__crm__update_stores";
const config: HookConfig = {
  tools: [
    { match: "mcp__.*__execute_sql", check_result_with: "rules.json" },
    { match: UPDATE, write: { rules: "rules.json", records: "stores", fields: "set", id: "id", max_records: 3, log: ".sift/writes.jsonl" } },
  ],
};
const wrapped = (data: unknown) => [{ type: "text", text: `<data boundary="ab12">\n${JSON.stringify(data)}\n</data boundary="ab12">` }];
const STORES = { cols: [{ name: "id" }, { name: "store" }, { name: "status" }, { name: "orders" }], rows: [[1, "Leeds", "open", 12], [2, "York", "paused", 3], [3, "Bath", "closed", 4]], query_handle: "q1" };
const read = (response: unknown, tool = QUERY) => ({ hook_event_name: "PostToolUse", tool_name: tool, tool_input: { sql: "select 1" }, tool_response: response });
const write = (stores: unknown) => ({ hook_event_name: "PreToolUse", tool_name: UPDATE, tool_input: { stores } });
const context = (o: { output?: Record<string, any> }) => String(o.output?.hookSpecificOutput?.additionalContext ?? "");
const reason = (o: { output?: Record<string, any> }) => String(o.output?.hookSpecificOutput?.permissionDecisionReason ?? "");

describe("reading a tool's result", () => {
  it("takes JSON out of a connector's markers and names the columns", () => {
    expect(resultData(wrapped(STORES))).toEqual([
      { id: 1, store: "Leeds", status: "open", orders: 12 },
      { id: 2, store: "York", status: "paused", orders: 3 },
      { id: 3, store: "Bath", status: "closed", orders: 4 },
    ]);
  });
  it("reads plain JSON text, structured content and a content list too", () => {
    expect(resultData([{ type: "text", text: '[{"a":1}]' }])).toEqual([{ a: 1 }]);
    expect(resultData({ structuredContent: { columns: ["a"], rows: [[1]] } })).toEqual([{ a: 1 }]);
    expect(resultData({ content: [{ type: "text", text: '{"rows":[{"a":1}]}' }] })).toEqual({ rows: [{ a: 1 }] });
  });
  it("leaves text that holds no JSON as text", () => {
    expect(resultData([{ type: "text", text: "Sent." }])).toBe("Sent.");
  });
});

describe("after a read", () => {
  it("saves the exact rows, checks them and tells the agent what failed", async () => {
    const dir = project();
    const r = await runHook(read(wrapped(STORES)), config, dir);
    expect(JSON.parse(readFileSync(r.captured!, "utf8"))).toHaveLength(3);
    expect(context(r)).toContain(r.captured!);
    expect(context(r)).toContain("Don't retype the rows");
    expect(context(r)).toMatch(/Sift check FAILED/);
    expect(context(r)).toMatch(/rule\.status allowed: 1 of 3 rows/);
    expect(context(r)).not.toMatch(/paused|York/);
  });
  it("says pass when every rule holds", async () => {
    const dir = project();
    const ok = { ...STORES, rows: [[1, "Leeds", "open", 12], [3, "Bath", "closed", 4]] };
    expect(context(await runHook(read(wrapped(ok)), config, dir))).toMatch(/Sift check: Pass/);
  });
  it("saves without a check when no rules file is named", async () => {
    const dir = project();
    const r = await runHook(read(wrapped(STORES)), { tools: [{ match: "mcp__.*__execute_sql" }] }, dir);
    expect(existsSync(r.captured!)).toBe(true);
    expect(context(r)).not.toMatch(/Sift check/);
  });
  it("does nothing for a tool the hooks file doesn't list", async () => {
    const dir = project();
    expect(await runHook(read(wrapped(STORES), "mcp__mail__search"), config, dir)).toEqual({});
    expect(existsSync(join(dir, ".sift"))).toBe(false);
  });
  it("saves a text result as text and says it can't be checked", async () => {
    const dir = project();
    const r = await runHook(read([{ type: "text", text: "No rows." }]), config, dir);
    expect(r.captured).toMatch(/\.txt$/);
    expect(context(r)).toMatch(/text, not a table/);
  });
  it("says so when the check itself can't run", async () => {
    const dir = project();
    const r = await runHook(read(wrapped({ cols: ["id"], rows: [[1]] })), config, dir);
    expect(context(r)).toMatch(/Sift could not check it/);
  });
  it("deletes saved results past the limit, and only files it saved", async () => {
    const dir = project();
    const first = await runHook(read(wrapped(STORES)), config, dir);
    const mine = join(dir, ".sift", "captures", "notes.json");
    writeFileSync(mine, "{}");
    const old = new Date(Date.now() - 25 * 3_600_000);
    utimesSync(first.captured!, old, old);
    utimesSync(mine, old, old);
    // A later moment, so the second result can't take the first one's name.
    const second = await runHook(read(wrapped(STORES)), config, dir, Date.now() + 1000);
    expect(second.cleared).toBe(1);
    expect(existsSync(first.captured!)).toBe(false);
    expect(existsSync(mine)).toBe(true);
    expect(existsSync(second.captured!)).toBe(true);
  });
});

describe("before a write", () => {
  it("lets through a change the rules allow, and prints nothing", async () => {
    const dir = project();
    expect(await runHook(write([{ id: 1, set: { status: "closed" } }]), config, dir)).toEqual({});
  });
  it("blocks a hands_off field written in another case", async () => {
    const dir = project();
    const r = await runHook(write([{ id: 1, set: { " OWNER": "Sam" } }]), config, dir);
    expect(r.blocked).toBe(true);
    expect(reason(r)).toMatch(/OWNER, which the rules file lists under hands_off/);
  });
  it("blocks a change to a hands_off field", async () => {
    const dir = project();
    const r = await runHook(write([{ id: 1, set: { owner: "Sam", status: "open" } }]), config, dir);
    expect(r.blocked).toBe(true);
    expect(r.output?.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(reason(r)).toMatch(/changes owner, which the rules file lists under hands_off/);
    expect(reason(r)).toMatch(/Nothing was sent/);
  });
  it("blocks a value that breaks a row rule, without quoting it", async () => {
    const dir = project();
    const r = await runHook(write([{ id: 1, set: { status: "open" } }, { id: 2, set: { status: "paused" } }]), config, dir);
    expect(r.blocked).toBe(true);
    expect(reason(r)).toMatch(/rule\.status allowed: 1 of 2 rows/);
    expect(reason(r)).not.toContain("paused");
    expect(readdirSync(join(dir, ".sift", "captures"))).toEqual([]);
  });
  it("blocks more records than the tool's limit", async () => {
    const dir = project();
    const many = [1, 2, 3, 4].map((id) => ({ id, set: { status: "open" } }));
    expect(reason(await runHook(write(many), config, dir))).toMatch(/changes 4 records in one call; the limit for this tool is 3/);
  });
  it("skips a rule whose field the change doesn't set", async () => {
    const dir = project();
    expect(await runHook(write([{ id: 1, set: { store: "Leeds North" } }]), config, dir)).toEqual({});
  });
  it("blocks a call it can't find the change in: no check is not a pass", async () => {
    const dir = project();
    const r = await runHook({ hook_event_name: "PreToolUse", tool_name: UPDATE, tool_input: { rows: [] } }, config, dir);
    expect(reason(r)).toMatch(/could not find the change in this call/);
  });
  it("blocks when the rules file can't be read", async () => {
    const dir = project();
    rmSync(join(dir, "rules.json"));
    expect((await runHook(write([{ id: 1, set: { status: "open" } }]), config, dir)).blocked).toBe(true);
  });
  it("leaves a write tool it doesn't list alone", async () => {
    const dir = project();
    expect(await runHook({ hook_event_name: "PreToolUse", tool_name: "mcp__mail__send", tool_input: { to: "x" } }, config, dir)).toEqual({});
  });
  it("logs blocked and sent writes with IDs and field names, never values", async () => {
    const dir = project();
    await runHook(write([{ id: 7, set: { owner: "Sam" } }]), config, dir);
    await runHook({ ...write([{ id: 8, set: { status: "closed" } }]), hook_event_name: "PostToolUse" }, config, dir);
    const text = readFileSync(join(dir, ".sift", "writes.jsonl"), "utf8");
    const lines = text.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.outcome, l.records, l.fields, l.ids])).toEqual([["blocked", 1, ["owner"], [7]], ["sent", 1, ["status"], [8]]]);
    expect(text).not.toMatch(/Sam|closed/);
  });
});

describe("the hooks file", () => {
  it("refuses a setting it doesn't know, at each level", () => {
    expect(() => checkHookConfig({ tools: [], capture: "x" })).toThrow(/doesn't know: "capture"/);
    expect(() => checkHookConfig({ tools: [{ match: "a", rules: "r.json" }] })).toThrow(/tools\[0\] has a setting Sift doesn't know: "rules"/);
    expect(() => checkHookConfig({ tools: [{ match: "a", write: { rules: "r.json", field: "set" } }] })).toThrow(/write has a setting Sift doesn't know: "field"/);
  });
  it("refuses a missing or broken pattern, and a write with no rules file", () => {
    expect(() => checkHookConfig({ tools: [{}] })).toThrow(/needs match/);
    expect(() => checkHookConfig({ tools: [{ match: "mcp__(" }] })).toThrow(/not a valid pattern/);
    expect(() => checkHookConfig({ tools: [{ match: "a", write: {} }] })).toThrow(/write needs rules/);
    expect(() => checkHookConfig({})).toThrow(/needs tools/);
  });
});

describe("siftdata hook", () => {
  const io = () => { const o = { text: "", write(s: string) { this.text += s; } }; return o; };
  it("prints the outcome and exits 0", async () => {
    const dir = project();
    writeFileSync(join(dir, "sift.hooks.json"), JSON.stringify(config));
    const out = io(), err = io();
    expect(await runCli(["hook", "--config", join(dir, "sift.hooks.json")], out, err, undefined, JSON.stringify(write([{ id: 1, set: { owner: "x" } }])))).toBe(0);
    expect(JSON.parse(out.text).hookSpecificOutput.permissionDecision).toBe("deny");
  });
  it("never breaks the agent's call: a missing hooks file exits 0 and asks the person on a write", async () => {
    const out = io(), err = io();
    expect(await hookCommand(join(root, "none.json"), JSON.stringify(write([])), out, err)).toBe(0);
    expect(JSON.parse(out.text).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(err.text).toMatch(/No hooks file/);
    const out2 = io();
    expect(await hookCommand(join(root, "none.json"), "not json", out2, io())).toBe(0);
    expect(out2.text).toBe("");
  });
});

describe("siftdata init --hooks", () => {
  const io = () => { const o = { text: "", write(s: string) { this.text += s; } }; return o; };
  it("adds the hook, keeps every other setting, and is safe to run twice", async () => {
    const dir = project();
    mkdirSync(join(dir, ".claude"));
    const settings = join(dir, ".claude", "settings.json");
    writeFileSync(settings, JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "./stop.sh" }] }], PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./log.sh" }] }] } }));
    expect(await runCli(["init", dir, "--hooks", "--no-ledger"], io(), io())).toBe(0);
    const once = readFileSync(settings, "utf8");
    expect(await runCli(["init", dir, "--hooks", "--no-ledger"], io(), io())).toBe(0);
    expect(readFileSync(settings, "utf8")).toBe(once);
    const s = JSON.parse(once);
    expect(s.model).toBe("x");
    expect(s.hooks.Stop).toHaveLength(1);
    expect(s.hooks.PostToolUse).toHaveLength(2);
    expect(s.hooks.PreToolUse).toHaveLength(1);
    expect(s.hooks.PreToolUse[0].matcher).toBe("mcp__.*");
    expect(s.hooks.PreToolUse[0].hooks[0].command).toMatch(/siftdata@[\d.]+ hook --config ".*sift\.hooks\.json"$/);
    expect(checkHookConfig(JSON.parse(readFileSync(join(dir, "sift.hooks.json"), "utf8"))).tools).toEqual([]);
  });
  it("keeps a hooks file that is already there", async () => {
    const dir = project();
    writeFileSync(join(dir, "sift.hooks.json"), JSON.stringify(config));
    await runCli(["init", dir, "--hooks", "--no-ledger"], io(), io());
    expect(JSON.parse(readFileSync(join(dir, "sift.hooks.json"), "utf8")).tools).toHaveLength(2);
  });
  it("writes nothing at all when the settings file is broken", async () => {
    const dir = project();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude", "settings.json"), "{ not json");
    const err = io();
    expect(await runCli(["init", dir, "--hooks", "--no-ledger"], io(), err)).toBe(2);
    expect(err.text).toMatch(/not valid JSON.*Nothing was written/);
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
    expect(existsSync(join(dir, "sift.hooks.json"))).toBe(false);
  });
  it("leaves the settings file alone without --hooks", async () => {
    const dir = project();
    await runCli(["init", dir, "--no-ledger"], io(), io());
    expect(existsSync(join(dir, ".claude"))).toBe(false);
  });
});

describe("history for a saved result", () => {
  it("files each run under the tool and its query, so the same query is compared run to run", async () => {
    const dir = project();
    const cfg: HookConfig = { tools: [{ match: "mcp__.*__execute_sql", check_result_with: "rules.json", history: ".sift/runs.jsonl", query: "sql" }] };
    const run = (rows: unknown[][], sql: string, at: string) => runHook({ ...read(wrapped({ ...STORES, rows })), tool_input: { sql } }, cfg, dir, Date.parse(at));
    await run([[1, "Leeds", "open", 12]], "select * from stores", "2026-12-08T09:00:00Z");
    await run([[1, "Leeds", "open", 12], [2, "York", "paused", 3]], "SELECT * FROM stores;", "2026-12-09T09:00:00Z");
    await run([[9, "Ayr", "open", 1]], "select * from other", "2026-12-09T09:05:00Z");
    const lines = readFileSync(join(dir, ".sift", "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(3);
    expect(lines[0].source).toBe(lines[1].source);
    expect(lines[0].source).toMatch(/^mcp__1a2b3c4d-0000__execute_sql query [0-9a-f]{12}$/);
    expect(lines[2].source).not.toBe(lines[0].source);
    expect([lines[0].rows, lines[1].rows]).toEqual([1, 2]);
  });
});

describe("reading the event from stdin", () => {
  // Claude Code pipes the event in. A large write arrives in pieces, and
  // readFileSync(0) on a pipe that isn't full yet fails with EAGAIN: the hook
  // then let the write through unchecked. Found by scripts/probe.mjs.
  it("waits for every piece of a large event", async () => {
    const pipe = new PassThrough();
    const event = JSON.stringify({ hook_event_name: "PreToolUse", records: Array.from({ length: 10000 }, (_, i) => ({ id: `C${i}` })) });
    const read = readStdin(pipe);
    for (let i = 0; i < event.length; i += 65536) {
      pipe.write(event.slice(i, i + 65536));
      await new Promise((r) => setTimeout(r, 1));
    }
    pipe.end();
    expect(await read).toBe(event);
  });
});

describe("the hook under Codex", () => {
  it("a call Sift could not check is refused, not put to an ask Codex doesn't have", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sift-codex-"));
    const cfg = join(dir, "sift.hooks.json");
    writeFileSync(cfg, "{ not json");
    const event = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "mcp__crm__update_records", tool_input: {} });
    for (const [args, want] of [[["--client", "codex"], "deny"], [[], "ask"]] as const) {
      let text = "";
      const out = { write: (s: string) => { text += s; } };
      expect(await runCli(["hook", "--config", cfg, ...args], out, { write: () => {} }, undefined, event)).toBe(0);
      expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe(want);
    }
  });
  it("refuses an unknown client", async () => {
    let err = "";
    await runCli(["hook", "--config", "x.json", "--client", "cursor"], { write: () => {} }, { write: (s: string) => { err += s; } }, undefined, "{}");
    expect(err).toMatch(/--client is claude or codex/);
  });
  it("Codex is known by turn_id alone, and an explicit --client claude can't make it fail open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sift-codex-"));
    const cfg = join(dir, "sift.hooks.json");
    writeFileSync(cfg, "{ not json");
    const event = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "mcp__crm__update_records", tool_input: {}, turn_id: "t1" });
    for (const args of [[], ["--client", "claude"]]) {
      let text = "";
      await runCli(["hook", "--config", cfg, ...args], { write: (s: string) => { text += s; } }, { write: () => {} }, undefined, event);
      expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("deny");
    }
  });
  it("under Codex, input Sift can't read is refused, not passed", async () => {
    let text = "";
    await runCli(["hook", "--config", "x.json", "--client", "codex"], { write: (s: string) => { text += s; } }, { write: () => {} }, undefined, "not json");
    expect(JSON.parse(text).hookSpecificOutput.permissionDecision).toBe("deny");
  });
  it("the docs' .codex/hooks.json runs every event with --client codex", () => {
    const docs = readFileSync(fileURLToPath(new URL("../../public/docs.md", import.meta.url)), "utf8");
    const block = docs.slice(docs.indexOf("### In Codex")).match(/```json\n([\s\S]*?)```/)![1];
    const hooks = JSON.parse(block).hooks;
    expect(Object.keys(hooks)).toEqual(["SessionStart", "PreToolUse", "PostToolUse"]);
    for (const groups of Object.values(hooks) as any[]) for (const g of groups) for (const h of g.hooks) {
      expect(h.type).toBe("command");
      expect(h.command).toMatch(/@heyife\/siftdata@[\d.]+ hook --config \S+ --client codex$/);
    }
  });
});

