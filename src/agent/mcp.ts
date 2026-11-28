import { TOOLS } from "./tools";

// Sift's MCP server: newline-delimited JSON-RPC 2.0 over stdin and stdout, as
// in the MCP stdio transport. stdout carries protocol messages only; anything
// else goes to stderr. No network, no AI calls.

export const SERVER_INFO = { name: "sift", title: "Sift", version: "0.1.0" };
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Sift audits and cleans customer data files (CSV) deterministically. Use it for any file over a few hundred rows, " +
  "any count that will be quoted to someone, and any change to customer data. Pass absolute file paths; Sift never returns rows. " +
  "To fix data: run sift_fix_dry_run, report what it found, then sift_fix_apply with its dryRunId. If a guardrail stops the fix, " +
  "explain why and only raise the limit if the person agrees.";

type Json = Record<string, unknown>;
type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json };

const ok = (id: Message["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: Message["id"], code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** Handle one message. Returns the response, or null for notifications. */
export function handleMessage(msg: Message): Json | null {
  const isNotification = msg.id === undefined || msg.id === null;
  if (typeof msg.method !== "string") return isNotification ? null : fail(msg.id, -32600, "Invalid request.");

  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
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
      try {
        const result = tool.run(args) as Json;
        return ok(msg.id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          structuredContent: result,
          isError: false,
        });
      } catch (e) {
        // Input problems go back to the agent as a tool error it can read and fix.
        const message = e instanceof Error ? e.message : String(e);
        return ok(msg.id, { content: [{ type: "text", text: `Sift could not run ${tool.name}: ${message}` }], isError: true });
      }
    }
    default:
      if (isNotification) return null; // e.g. notifications/initialized
      return fail(msg.id, -32601, `Method not found: ${msg.method}.`);
  }
}

/** Run the stdio loop. */
export function serve(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): void {
  let buffer = "";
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
      if (reply) output.write(JSON.stringify(reply) + "\n");
    }
  });
  input.on("end", () => process.exit(0));
}
