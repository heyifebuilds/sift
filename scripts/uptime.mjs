// Is siftdata.app up and serving the real app? Run by .github/workflows/uptime.yml
// every 15 minutes, and by hand: `node scripts/uptime.mjs`.
//
// Checks the home page, the app page, the app's own script, the security
// header (including what Large File Mode needs), and the www redirect. Tries
// three times, 30 seconds apart, so one slow request isn't an outage.
// Prints one line per problem and exits 1 if the site is still broken.

import { pathToFileURL } from "node:url";

const SITE = process.env.SIFT_SITE ?? "https://siftdata.app";
const TRIES = Number(process.env.UPTIME_TRIES ?? 3);
const WAIT_MS = Number(process.env.UPTIME_WAIT_MS ?? 30_000);

async function get(url, init = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20_000);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, headers: { "user-agent": "sift-uptime-check" } });
  } finally {
    clearTimeout(t);
  }
}

export async function check(site = SITE) {
  const problems = [];
  const fail = (m) => problems.push(m);
  try {
    const home = await get(`${site}/`);
    const html = await home.text();
    if (home.status !== 200) fail(`home page returned ${home.status}`);
    else if (!/Sift/.test(html)) fail("home page loaded but doesn't mention Sift");
  } catch (e) {
    fail(`home page did not answer (${e.name})`);
  }
  try {
    const app = await get(`${site}/app/`);
    const html = await app.text();
    if (app.status !== 200) fail(`app page returned ${app.status}`);
    const csp = app.headers.get("content-security-policy") ?? "";
    if (!csp) fail("app page has no Content-Security-Policy header");
    else {
      if (!csp.includes("'wasm-unsafe-eval'")) fail("security header blocks WebAssembly, so Large File Mode can't start");
      if (!csp.includes("frame-ancestors 'none'")) fail("security header lost frame-ancestors 'none'");
    }
    const src = /<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1];
    if (!src) fail("app page has no app script");
    else {
      const js = await get(new URL(src, `${site}/app/`).href);
      if (js.status !== 200) fail(`app script ${src} returned ${js.status}`);
      else if (!/javascript/.test(js.headers.get("content-type") ?? "")) fail(`app script ${src} is not served as JavaScript`);
    }
  } catch (e) {
    fail(`app page did not answer (${e.name})`);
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
