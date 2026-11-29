// Usage ping for Sift for agents. OFF unless the person turns it on with
// SIFT_TELEMETRY=1, and off for good with DO_NOT_TRACK=1 or SIFT_TELEMETRY=0.
//
// When on, each tool call sends one small event to PostHog (EU) with exactly
// these fields, and nothing else:
//   tool     the tool's name, e.g. sift_profile
//   version  Sift's version, e.g. 0.5.1
//   ok       whether the call worked
//   rows     the row count in a band (0-1k, 1k-5k, ...), never the number
//   client   the MCP client's name as it introduces itself, e.g. claude-code
// plus a random id made fresh each time Sift starts and never saved, so one
// session's calls can be told apart from another's. No file paths, file
// names, column names, values, counts, error messages or machine details.
//
// It never waits: the event is sent in the background after the answer has
// gone back, gives up after 2 seconds, and any failure (offline, blocked,
// PostHog down) is ignored.

import { randomUUID } from "node:crypto";

/** The shipping switch. While false, nothing is ever sent, even with
 * SIFT_TELEMETRY=1. Flip to true once the privacy wording is approved. */
export const PING_SHIPPED = false;

const ENDPOINT = "https://eu.i.posthog.com/i/v0/e/";
/** The site's public PostHog key (project 207869). It already ships in the site's page code. */
const KEY = "phc_uFCMnri5XNn3HXuVSenXQXSEb9ZKBtNuGFApDxb879wL";
const SESSION = randomUUID();

type Env = Record<string, string | undefined>;
const yes = (v: string | undefined) => v !== undefined && /^(1|true|yes|on)$/i.test(v.trim());
const no = (v: string | undefined) => v !== undefined && /^(0|false|no|off)$/i.test(v.trim());

/** On only when shipped, asked for, and not refused. DO_NOT_TRACK always wins. */
export function telemetryOn(env: Env = process.env, shipped = PING_SHIPPED): boolean {
  if (!shipped) return false;
  if (yes(env.DO_NOT_TRACK) || no(env.SIFT_TELEMETRY)) return false;
  return yes(env.SIFT_TELEMETRY);
}

/** Row count in the same bands the site uses. */
export function rowBand(rows: number | undefined): string | null {
  if (rows === undefined || !Number.isFinite(rows)) return null;
  if (rows < 1_000) return "0-1k";
  if (rows < 5_000) return "1k-5k";
  if (rows < 10_000) return "5k-10k";
  if (rows < 50_000) return "10k-50k";
  if (rows < 100_000) return "50k-100k";
  return "100k+";
}

/** The row count of a tool result: its own `rows`, or the first one a level down. */
export function rowsOf(result: unknown): number | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (typeof r.rows === "number") return r.rows;
  for (const v of Object.values(r)) {
    if (v && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>).rows === "number") {
      return (v as Record<string, number>).rows;
    }
  }
  return undefined;
}

/** The client's name, cut down to letters, digits and . _ - so nothing else can ride along. */
export function cleanClient(name: unknown): string {
  if (typeof name !== "string") return "unknown";
  const s = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s || "unknown";
}

export type Ping = { tool: string; version: string; ok: boolean; rows: string | null; client: string };

/** The exact event that would be sent. Exported so tests can hold it to the list above. */
export function pingBody(p: Ping) {
  return {
    api_key: KEY,
    event: "agent_tool_call",
    distinct_id: SESSION,
    properties: {
      tool: p.tool, version: p.version, ok: p.ok, rows: p.rows, client: p.client,
      $process_person_profile: false, // no person record in PostHog
      $geoip_disable: true, // no location lookup
      $lib: "siftdata",
    },
  };
}

type Send = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<unknown>;

let client = "unknown";
/** Remember the MCP client's name from initialize. */
export function setClient(name: unknown): void {
  client = cleanClient(name);
}

/** Send one ping in the background, if the person turned it on. Never throws, never waits. */
export function ping(
  call: { tool: string; version: string; ok: boolean; result?: unknown },
  opts: { env?: Env; shipped?: boolean; send?: Send } = {},
): Ping | null {
  try {
    if (!telemetryOn(opts.env, opts.shipped)) return null;
    const p: Ping = { tool: call.tool, version: call.version, ok: call.ok, rows: rowBand(rowsOf(call.result)), client };
    const send = opts.send ?? (fetch as unknown as Send);
    setImmediate(() => {
      try {
        Promise.resolve(send(ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(pingBody(p)),
          signal: AbortSignal.timeout(2000),
        })).catch(() => {});
      } catch { /* ignored */ }
    });
    return p;
  } catch {
    return null;
  }
}
