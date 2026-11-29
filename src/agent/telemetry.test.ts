// The usage ping: off unless shipped and asked for, sends only the five listed
// fields, never waits, and shrugs off being offline.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { handleMessage } from "./mcp";
import { cleanClient, PING_SHIPPED, ping, pingBody, rowBand, rowsOf, setClient, telemetryOn } from "./telemetry";

const tick = () => new Promise((r) => setImmediate(r));
afterEach(() => { vi.restoreAllMocks(); setClient(undefined); });

describe("turning it on and off", () => {
  it("is shipped, but still off unless asked for", () => {
    expect(PING_SHIPPED).toBe(true);
    expect(telemetryOn({})).toBe(false);
    expect(telemetryOn({ SIFT_TELEMETRY: "1" })).toBe(true);
    expect(telemetryOn({ SIFT_TELEMETRY: "1", DO_NOT_TRACK: "1" })).toBe(false);
  });
  it("is off until shipped, even when asked for", () => {
    expect(telemetryOn({ SIFT_TELEMETRY: "1" }, false)).toBe(false);
  });
  it("once shipped: off by default, on with SIFT_TELEMETRY=1, and DO_NOT_TRACK always wins", () => {
    expect(telemetryOn({}, true)).toBe(false);
    expect(telemetryOn({ SIFT_TELEMETRY: "1" }, true)).toBe(true);
    expect(telemetryOn({ SIFT_TELEMETRY: "true" }, true)).toBe(true);
    expect(telemetryOn({ SIFT_TELEMETRY: "0" }, true)).toBe(false);
    expect(telemetryOn({ SIFT_TELEMETRY: "1", DO_NOT_TRACK: "1" }, true)).toBe(false);
  });
});

describe("what is sent", () => {
  it("exactly tool, version, ok, a row band and the client, and nothing from the file", async () => {
    const sent: string[] = [];
    setClient("Claude Code /Users/me/secret");
    const p = ping(
      { tool: "sift_profile", version: "0.5.1", ok: true, result: { rows: 2400, file: "/Users/me/crm.csv", columns: [{ name: "email" }] } },
      { env: { SIFT_TELEMETRY: "1" }, shipped: true, send: async (_u, init) => { sent.push(init.body); } },
    );
    expect(p).toEqual({ tool: "sift_profile", version: "0.5.1", ok: true, rows: "1k-5k", client: "claude-code-users-me-secret" });
    expect(sent).toHaveLength(0); // not yet: it goes after the answer
    await tick();
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]);
    expect(body.event).toBe("agent_tool_call");
    expect(Object.keys(body.properties).sort()).toEqual(["$geoip_disable", "$lib", "$process_person_profile", "client", "ok", "rows", "tool", "version"]);
    expect(sent[0]).not.toMatch(/crm\.csv|email|2400/);
    expect(body.properties.$process_person_profile).toBe(false);
  });
  it("the same random id within one run", () => {
    const a = pingBody({ tool: "a", version: "1", ok: true, rows: null, client: "x" });
    const b = pingBody({ tool: "b", version: "1", ok: false, rows: null, client: "x" });
    expect(a.distinct_id).toBe(b.distinct_id);
    expect(a.distinct_id).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("row bands, and rows found a level down", () => {
    expect([0, 999, 1000, 9999, 49_999, 99_999, 1e6].map(rowBand)).toEqual(["0-1k", "0-1k", "1k-5k", "5k-10k", "10k-50k", "50k-100k", "100k+"]);
    expect(rowBand(undefined)).toBeNull();
    expect(rowsOf({ list: { rows: 12 } })).toBe(12);
    expect(rowsOf({ items: [{ rows: 3 }] })).toBeUndefined();
    expect(rowsOf("nope")).toBeUndefined();
  });
  it("client names are cut to safe characters", () => {
    expect(cleanClient("claude-ai")).toBe("claude-ai");
    expect(cleanClient(42)).toBe("unknown");
    expect(cleanClient("x".repeat(100))).toHaveLength(40);
  });
});

describe("never in the way", () => {
  it("offline, a refused request or a send that throws changes nothing", async () => {
    const opts = { env: { SIFT_TELEMETRY: "1" }, shipped: true };
    expect(ping({ tool: "t", version: "1", ok: true }, { ...opts, send: () => Promise.reject(new Error("ENOTFOUND")) })).not.toBeNull();
    expect(ping({ tool: "t", version: "1", ok: true }, { ...opts, send: () => { throw new Error("boom"); } })).not.toBeNull();
    await tick();
    await tick();
  });
  it("through the MCP server: nothing is sent unless SIFT_TELEMETRY=1", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const file = fileURLToPath(new URL("../../test-data/crm_companies.csv", import.meta.url));
    const call = (id: number) => handleMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "sift_profile", arguments: { file } } }) as any;
    handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: { clientInfo: { name: "test" } } });
    expect(call(1).result.isError).toBe(false);
    await tick();
    expect(f).not.toHaveBeenCalled();
    process.env.SIFT_TELEMETRY = "1";
    try {
      expect(call(2).result.isError).toBe(false);
      await tick();
      expect(f).toHaveBeenCalledTimes(1);
      const [url, init] = f.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://eu.i.posthog.com/i/v0/e/");
      const body = JSON.parse(String(init.body));
      expect(body.event).toBe("agent_tool_call");
      expect(Object.keys(body.properties).sort()).toEqual(["$geoip_disable", "$lib", "$process_person_profile", "client", "ok", "rows", "tool", "version"]);
      expect(body.properties.tool).toBe("sift_profile");
      expect(body.properties.client).toBe("test");
      expect(JSON.stringify(body)).not.toContain("crm_companies");
    } finally {
      delete process.env.SIFT_TELEMETRY;
    }
  });
});
