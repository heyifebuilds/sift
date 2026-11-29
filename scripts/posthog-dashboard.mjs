// Build the usage tiles on the "Sift · Usage" dashboard in PostHog (EU,
// project 207869): site visitors, files loaded, GitHub and npm per day, stars,
// and agent calls by tool and by client. Adds to the dashboard if it exists,
// creates it if not, and skips any tile already there by name, so it is safe
// to run again.
//
// Run: POSTHOG_PERSONAL_API_KEY=phx_... node scripts/posthog-dashboard.mjs
// The key needs dashboard and insight write access on the project.
import { pathToFileURL } from "node:url";

const HOST = "https://eu.posthog.com";
const PROJECT = process.env.POSTHOG_PROJECT_ID || "207869";
const DASHBOARD = "Sift · Usage";
const KEY = process.env.POSTHOG_PERSONAL_API_KEY;

const ev = (event, math = "total", math_property) => ({ kind: "EventsNode", event, name: event, math, ...(math_property ? { math_property } : {}) });
const notSelftest = [{ type: "event", key: "tool", operator: "is_not", value: ["sift_selftest"] }];
const trend = (series, extra = {}) => ({
  kind: "InsightVizNode",
  source: { kind: "TrendsQuery", series, interval: "day", dateRange: { date_from: "-90d" }, ...extra },
});

export const TILES = [
  { name: "Site visitors per day", description: "Unique visitors to siftdata.app (cookieless).", query: trend([ev("$pageview", "dau")]) },
  { name: "Files loaded per day", description: "Files opened in the site. Nothing from the file is sent.", query: trend([ev("file_loaded")]) },
  {
    name: "GitHub views and clones per day",
    description: "From the daily stats job (stats.yml). Needs SIFT_STATS_TOKEN for traffic.",
    query: trend([ev("sift_stats_day", "sum", "views"), ev("sift_stats_day", "sum", "view_uniques"), ev("sift_stats_day", "sum", "clones"), ev("sift_stats_day", "sum", "clone_uniques")]),
  },
  { name: "npm downloads per day", description: "@heyife/siftdata, from the daily stats job.", query: trend([ev("sift_stats_day", "sum", "npm_downloads")]) },
  { name: "GitHub stars", description: "Stars at each daily run.", query: trend([ev("sift_stats_snapshot", "max", "stars")]) },
  {
    name: "Agent calls by tool",
    description: "Opt-in usage ping from Sift for agents (SIFT_TELEMETRY=1).",
    query: trend([ev("agent_tool_call")], { breakdownFilter: { breakdown: "tool", breakdown_type: "event" }, properties: notSelftest }),
  },
  {
    name: "Agent calls by client",
    description: "Which agent called Sift, as it names itself.",
    query: trend([ev("agent_tool_call")], { breakdownFilter: { breakdown: "client", breakdown_type: "event" }, properties: notSelftest }),
  },
];

async function api(path, init = {}) {
  const res = await fetch(`${HOST}/api/projects/${PROJECT}${path}`, {
    ...init, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function main() {
  if (!KEY) throw new Error("Set POSTHOG_PERSONAL_API_KEY (PostHog > Settings > Personal API keys).");
  const found = (await api(`/dashboards/?search=${encodeURIComponent(DASHBOARD)}`)).results?.find((d) => d.name === DASHBOARD && !d.deleted);
  const dash = found ?? (await api("/dashboards/", { method: "POST", body: JSON.stringify({ name: DASHBOARD, description: "Is anyone using Sift? Site, GitHub, npm and the agent tool." }) }));
  const full = await api(`/dashboards/${dash.id}/`);
  const have = new Set((full.tiles ?? []).map((t) => t.insight?.name).filter(Boolean));
  for (const t of TILES) {
    if (have.has(t.name)) { console.log(`Already there: ${t.name}`); continue; }
    await api("/insights/", { method: "POST", body: JSON.stringify({ ...t, dashboards: [dash.id] }) });
    console.log(`Added: ${t.name}`);
  }
  console.log(`${HOST}/project/${PROJECT}/dashboard/${dash.id}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
