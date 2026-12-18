// Is siftdata.app up and serving the site? Run by .github/workflows/uptime.yml
// every 15 minutes, and by hand: `node scripts/uptime.mjs`.
//
// Since 0.13.0 the site is static docs and guides: no browser app, no Large
// File Mode. So this checks the pages that exist (home, docs, guides, proof,
// terms), the security header on them, the shared script they load, that the
// old /app address still redirects home, and the www redirect. Tries three
// times, 30 seconds apart, so one slow request isn't an outage. Prints one
// line per problem and exits 1 if the site is still broken.

import { pathToFileURL } from "node:url";

const SITE = process.env.SIFT_SITE ?? "https://siftdata.app";
const TRIES = Number(process.env.UPTIME_TRIES ?? 3);
const WAIT_MS = Number(process.env.UPTIME_WAIT_MS ?? 30_000);

// Each page must answer 200 and still say something only that page says, so
// a host serving the home page for every path does not pass.
export const PAGES = [
  { path: "/", name: "home page", mark: /Sift/ },
  { path: "/docs/", name: "docs page", mark: /siftdata/ },
  { path: "/guides/", name: "guides page", mark: /[Gg]uides/ },
  { path: "/proof/", name: "proof page", mark: /[Pp]roof/ },
  { path: "/terms/", name: "terms page", mark: /[Tt]erms/ },
];

function getter(fetchImpl) {
  return async (url, init = {}) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20_000);
    try {
      return await fetchImpl(url, { ...init, signal: ctrl.signal, headers: { "user-agent": "sift-uptime-check" } });
    } finally {
      clearTimeout(t);
    }
  };
}

export async function check(site = SITE, fetchImpl = fetch) {
  const get = getter(fetchImpl);
  const problems = [];
  const fail = (m) => problems.push(m);
  for (const page of PAGES) {
    try {
      const res = await get(`${site}${page.path}`);
      const html = await res.text();
      if (res.status !== 200) {
        fail(`${page.name} returned ${res.status}`);
        continue;
      }
      if (!page.mark.test(html)) fail(`${page.name} loaded but is not the ${page.name}`);
      if (page.path === "/") {
        const csp = res.headers.get("content-security-policy") ?? "";
        if (!csp) fail("home page has no Content-Security-Policy header");
        else if (!csp.includes("frame-ancestors 'none'")) fail("security header lost frame-ancestors 'none'");
        if (!/<script[^>]+src="\/site\.js"/.test(html)) fail("home page no longer loads /site.js");
      }
    } catch (e) {
      fail(`${page.name} did not answer (${e.name})`);
    }
  }
  try {
    const js = await get(`${site}/site.js`);
    if (js.status !== 200) fail(`/site.js returned ${js.status}`);
    else if (!/javascript/.test(js.headers.get("content-type") ?? "")) fail("/site.js is not served as JavaScript");
  } catch (e) {
    fail(`/site.js did not answer (${e.name})`);
  }
  try {
    // The browser app was removed in 0.13.0; old links must land on the home page.
    const app = await get(`${site}/app/`, { redirect: "manual" });
    const to = app.headers.get("location") ?? "";
    if (![301, 308].includes(app.status) || !(to === "/" || to === `${site}/`)) fail(`/app/ did not redirect home (got ${app.status})`);
  } catch (e) {
    fail(`/app/ did not answer (${e.name})`);
  }
  try {
    const www = await get(site.replace("://", "://www.") + "/", { redirect: "manual" });
    const to = www.headers.get("location") ?? "";
    if (![301, 308].includes(www.status) || !to.startsWith(site)) fail(`www did not redirect to ${site} (got ${www.status})`);
  } catch (e) {
    fail(`www did not answer (${e.name})`);
  }
  return problems;
}

async function main() {
  let problems = [];
  for (let i = 1; i <= TRIES; i++) {
    problems = await check();
    if (problems.length === 0) {
      console.log(`${SITE} is up${i > 1 ? ` (after ${i} tries)` : ""}.`);
      return;
    }
    if (i < TRIES) await new Promise((r) => setTimeout(r, WAIT_MS));
  }
  for (const p of problems) console.log(`- ${p}`);
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
