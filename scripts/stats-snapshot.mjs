// Daily usage snapshot for the repo and the npm package. GitHub keeps traffic
// for 14 days only, so this records it before it rolls off.
//
// What it records: daily views and unique visitors, daily clones and unique
// cloners, npm downloads per day, and at each run the star, fork and watcher
// counts, the top referring sites and the top pages. All of these are totals
// GitHub and npm already publish to the repo owner. No names, no accounts, no
// IP addresses: GitHub's traffic API does not hand those out, and nothing here
// asks for them.
//
// Run: GH_TOKEN=... node scripts/stats-snapshot.mjs [path/to/history.json]
// Optional: POSTHOG_KEY=phc_... also sends the totals to PostHog (EU), as
// events from one fixed "sift-stats" id with no person profile.
//
// Traffic needs push access. The Actions GITHUB_TOKEN can't read it, so the
// workflow uses a fine-grained token with "Administration: read" on this repo
// when one is set, and records stars and npm alone when not.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

export const REPO = process.env.STATS_REPO || "heyifebuilds/sift";
export const NPM_PACKAGE = process.env.STATS_NPM_PACKAGE || "@heyife/siftdata";
const POSTHOG_HOST = "https://eu.i.posthog.com";
/** A day is sent to PostHog once it is this many days old, so GitHub and npm have finished counting it. */
export const SETTLE_DAYS = 2;

export const emptyHistory = () => ({ repo: REPO, package: NPM_PACKAGE, days: {}, snapshots: [] });

const day = (iso) => iso.slice(0, 10);

/** Merge one run into the history. Newer numbers for a day replace older ones. Pure. */
export function merge(history, run) {
  const h = structuredClone(history);
  const put = (d, fields) => { h.days[d] = { ...(h.days[d] ?? {}), ...fields }; };
  for (const v of run.views ?? []) put(day(v.timestamp), { views: v.count, view_uniques: v.uniques });
  for (const c of run.clones ?? []) put(day(c.timestamp), { clones: c.count, clone_uniques: c.uniques });
  for (const n of run.npmDays ?? []) put(n.day, { npm_downloads: n.downloads });
  h.days = Object.fromEntries(Object.entries(h.days).sort(([a], [b]) => a.localeCompare(b)));
  h.snapshots.push(run.snapshot);
  return h;
}

/** Days old enough to count as final and not yet sent to PostHog. */
export function daysToSend(history, today) {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - SETTLE_DAYS);
  const last = cutoff.toISOString().slice(0, 10);
  return Object.keys(history.days).filter((d) => d <= last && !history.days[d].sent);
}

/** A stable event id, so a day sent twice is stored once. */
const uuidFor = (s) => {
  const h = createHash("sha256").update(s).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/** The PostHog events for one run. Only totals; one fixed id; no person profile. */
export function posthogEvents(history, today, snapshot) {
  const base = { $process_person_profile: false, $geoip_disable: true, repo: history.repo, package: history.package };
  const events = daysToSend(history, today).map((d) => {
    const v = history.days[d];
    return {
      event: "sift_stats_day", distinct_id: "sift-stats", uuid: uuidFor(`day:${history.repo}:${d}`),
      timestamp: `${d}T12:00:00Z`,
      properties: {
        ...base, day: d,
        views: v.views ?? null, view_uniques: v.view_uniques ?? null,
        clones: v.clones ?? null, clone_uniques: v.clone_uniques ?? null,
        npm_downloads: v.npm_downloads ?? null,
      },
    };
  });
  events.push({
    event: "sift_stats_snapshot", distinct_id: "sift-stats", uuid: uuidFor(`snap:${history.repo}:${snapshot.taken_at}`),
    timestamp: snapshot.taken_at,
    properties: {
      ...base, stars: snapshot.stars, forks: snapshot.forks, watchers: snapshot.watchers,
      top_referrer: snapshot.referrers?.[0]?.referrer ?? null,
      referrers: (snapshot.referrers ?? []).map((r) => `${r.referrer}:${r.count}`).join(", "),
      npm_status: snapshot.npm.status, npm_latest: snapshot.npm.latest ?? null,
    },
  });
  return events;
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { "user-agent": "sift-stats", ...headers } });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

/** npm's download counts. A package npm hasn't counted yet answers "not found"
 * (it happens for about a day after a first publish), so that is a status, not a failure. */
export async function fetchNpm(pkg, get = getJson) {
  const reg = await get(`https://registry.npmjs.org/${pkg.replace("/", "%2f")}`);
  const latest = reg.ok ? reg.body?.["dist-tags"]?.latest ?? null : null;
  const range = await get(`https://api.npmjs.org/downloads/range/last-month/${pkg}`);
  if (range.ok && Array.isArray(range.body?.downloads)) {
    const days = range.body.downloads;
    return { status: "ok", latest, total_last_month: days.reduce((s, d) => s + d.downloads, 0), days };
  }
  const err = String(range.body?.error ?? `HTTP ${range.status}`);
  return { status: /not found/i.test(err) && reg.ok ? "not_counted_yet" : "error", error: err, latest, days: [] };
}

async function fetchGithub(repo, token) {
  const h = { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const api = (p) => getJson(`https://api.github.com/repos/${repo}${p}`, h);
  const [info, views, clones, refs, paths] = await Promise.all([
    api(""), api("/traffic/views"), api("/traffic/clones"), api("/traffic/popular/referrers"), api("/traffic/popular/paths"),
  ]);
  if (!info.ok) throw new Error(`GitHub ${repo}: HTTP ${info.status}`);
  const traffic = views.ok && clones.ok;
  return {
    stars: info.body.stargazers_count, forks: info.body.forks_count, watchers: info.body.subscribers_count,
    open_issues: info.body.open_issues_count,
    traffic: traffic ? "ok" : `unavailable (HTTP ${views.status}): needs a token with Administration read`,
    views: traffic ? views.body.views : [], clones: traffic ? clones.body.clones : [],
    referrers: refs.ok ? refs.body.map(({ referrer, count, uniques }) => ({ referrer, count, uniques })) : [],
    paths: paths.ok ? paths.body.map(({ path, count, uniques }) => ({ path, count, uniques })) : [],
  };
}

async function main() {
  const file = process.argv[2] || "stats/history.json";
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const history = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : emptyHistory();
  const now = new Date().toISOString();
  const [gh, npm] = await Promise.all([fetchGithub(REPO, token), fetchNpm(NPM_PACKAGE)]);
  const snapshot = {
    taken_at: now, stars: gh.stars, forks: gh.forks, watchers: gh.watchers, open_issues: gh.open_issues,
    traffic: gh.traffic, referrers: gh.referrers, paths: gh.paths,
    npm: { status: npm.status, latest: npm.latest, total_last_month: npm.total_last_month ?? null, ...(npm.error ? { error: npm.error } : {}) },
  };
  let next = merge(history, { views: gh.views, clones: gh.clones, npmDays: npm.days, snapshot });

  const key = process.env.POSTHOG_KEY;
  if (key) {
    const batch = posthogEvents(next, day(now), snapshot);
    const res = await fetch(`${POSTHOG_HOST}/batch/`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: key, batch }),
    });
    if (res.ok) for (const e of batch) if (e.event === "sift_stats_day") next.days[e.properties.day].sent = true;
    console.log(`PostHog: ${res.ok ? "sent" : `failed (HTTP ${res.status})`} ${batch.length} events.`);
  }

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  console.log(`${file}: ${Object.keys(next.days).length} days, ${next.snapshots.length} snapshots. ` +
    `Stars ${gh.stars}, forks ${gh.forks}. Traffic: ${gh.traffic}. npm: ${npm.status}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
