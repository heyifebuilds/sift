import { ping, setClient } from "./telemetry";
import { TOOLS } from "./tools";

// Sift's MCP server: newline-delimited JSON-RPC 2.0 over stdin and stdout, as
// in the MCP stdio transport. stdout carries protocol messages only; anything
// else goes to stderr. No AI calls, and no network unless the person turns on
// a live database source (SIFT_ALLOW_DATABASES=1) or the usage ping
// (SIFT_TELEMETRY=1, see telemetry.ts; off by default).

export const SERVER_INFO = { name: "sift", title: "Sift", version: "0.8.2" };
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Sift audits and cleans customer data deterministically: CSV, Excel, JSON and Parquet files, and read-only database tables. Use it for any file over a few hundred rows, " +
  "any count that will be quoted to someone, and any change to customer data. Pass absolute file paths; Sift never returns rows. " +
  "To fix data: run sift_fix_dry_run, report what it found, then sift_fix_apply with its dryRunId. If a guardrail stops the fix, " +
  "explain why and only raise the limit if the person agrees.";

type Json = Record<string, unknown>;
type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json };

const ok = (id: Message["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: Message["id"], code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

const toolOk = (id: Message["id"], result: unknown) =>
  ok(id, {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
    isError: false,
  });
// Input problems go back to the agent as a tool error it can read and fix.
const toolFail = (id: Message["id"], name: string, e: unknown) =>
  ok(id, { content: [{ type: "text", text: `Sift could not run ${name}: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

/** Handle one message. Returns the response, or null for notifications. Tools
 * that read through DuckDB answer with a promise of the response. */
export function handleMessage(msg: Message): Json | null | Promise<Json> {
  const isNotification = msg.id === undefined || msg.id === null;
  if (typeof msg.method !== "string") return isNotification ? null : fail(msg.id, -32600, "Invalid request.");

  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      setClient((msg.params?.clientInfo as Json | undefined)?.name);
      const protocolVersion = typeof asked === "string" && SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0];
      return ok(msg.id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return isNotification ? null : ok(msg.id, {});
    case "tools/list":
      return ok(msg.id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
          name, title, description, inputSchema, annotations,
        })),
      });
    case "tools/call": {
      const name = msg.params?.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return fail(msg.id, -32602, `Unknown tool: ${String(name)}.`);
      const args = (msg.params?.arguments ?? {}) as Json;
      const done = (ok: boolean, result?: unknown) => ping({ tool: tool.name, version: SERVER_INFO.version, ok, result });
      try {
        checkShape(args, tool.inputSchema, "");
        const result = tool.run(args);
        if (result instanceof Promise) {
          return result.then(
            (r) => { const reply = toolOk(msg.id, r); done(true, r); return reply; },
            (e) => { const reply = toolFail(msg.id, tool.name, e); done(false); return reply; },
          );
        }
        const reply = toolOk(msg.id, result);
        done(true, result);
        return reply;
      } catch (e) {
        done(false);
        return toolFail(msg.id, tool.name, e);
      }
    }
    default:
      if (isNotification) return null; // e.g. notifications/initialized
      return fail(msg.id, -32601, `Method not found: ${msg.method}.`);
  }
}

const TYPE_WORDS: Record<string, string> = {
  object: "an object", array: "a list", string: "text", number: "a number", integer: "a whole number", boolean: "true or false",
};

function typeOf(v: unknown): string {
  if (Array.isArray(v)) return "array";
  if (v === null) return "null";
  return typeof v;
}

/**
 * Check a call's arguments against the tool's input schema before it runs:
 * each value is the kind the schema names, and a nested object has its
 * required fields.
 * Clients are meant to check this and many don't, and without it a wrongly
 * shaped argument fails deep inside a tool with a message about code.
 * Unknown extra fields are left alone.
 */
export function checkShape(value: unknown, schema: unknown, path: string): void {
  if (!schema || typeof schema !== "object") return;
  const s = schema as { type?: unknown; properties?: Record<string, unknown>; required?: unknown; items?: unknown };
  const want = typeof s.type === "string" ? s.type : undefined;
  const got = typeOf(value);
  const name = path || "The arguments";
  if (want && !(got === want || (want === "integer" && got === "number"))) {
    throw new Error(`${name} should be ${TYPE_WORDS[want] ?? want}.`);
  }
  if (got === "object") {
    const o = value as Record<string, unknown>;
    // Top-level required fields are left to each tool, which says more about them.
    const missing = (path && Array.isArray(s.required) ? s.required as string[] : []).filter((k) => o[k] === undefined);
    if (missing.length) {
      const sent = Object.keys(o);
      throw new Error(`${path} needs ${missing.join(", ")}.${sent.length ? ` You sent: ${sent.join(", ")}.` : ""}`);
    }
    for (const [k, sub] of Object.entries(s.properties ?? {})) {
      if (o[k] !== undefined) checkShape(o[k], sub, path ? `${path}.${k}` : k);
    }
  } else if (got === "array" && s.items) {
    (value as unknown[]).forEach((v, i) => checkShape(v, s.items, `${path}[${i}]`));
  }
}

/** Run the stdio loop. */
export function serve(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): void {
  let buffer = "";
  let pending = 0;
  let ended = false;
  const write = (reply: Json | null) => {
    if (reply) output.write(JSON.stringify(reply) + "\n");
  };
  input.setEncoding?.("utf8");
  input.on("data", (chunk: string | Buffer) => {
    buffer += chunk.toString();
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line === "") continue;
      let msg: Message;
      try {
        msg = JSON.parse(line);
      } catch {
        output.write(JSON.stringify(fail(null, -32700, "Parse error.")) + "\n");
        continue;
      }
      const reply = handleMessage(msg);
      if (reply instanceof Promise) {
        pending += 1;
        reply.then(write).finally(() => {
          pending -= 1;
          if (ended && pending === 0) process.exit(0);
        });
      } else write(reply);
    }
  });
  // Finish any work still running before exiting.
  input.on("end", () => {
    ended = true;
    if (pending === 0) process.exit(0);
  });
}
