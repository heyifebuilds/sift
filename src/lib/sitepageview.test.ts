import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// The static pages send one cookieless page view from public/site.js. These
// checks keep that true: every page loads it, and it stays as private as the
// cleaner app's analytics (no cookies, no storage writes, no other hosts).

const root = join(__dirname, "..", "..");
const site = readFileSync(join(root, "public", "site.js"), "utf8");

function staticPages(): string[] {
  const pub = join(root, "public");
  const pages = [join(root, "index.html")];
  for (const name of readdirSync(pub)) {
    const page = join(pub, name, "index.html");
    if (existsSync(page)) pages.push(page);
  }
  return pages;
}

describe("static page view", () => {
  it("every static page loads /site.js", () => {
    const pages = staticPages();
    expect(pages.length).toBeGreaterThan(50);
    const missing = pages.filter((p) => !readFileSync(p, "utf8").includes('<script src="/site.js"'));
    expect(missing).toEqual([]);
  });

  it("is off until the build writes a key in", () => {
    expect(site).toContain('var PH_KEY = "__SIFT_POSTHOG_KEY__";');
    expect(site).toContain('PH_KEY.indexOf("phc_") === 0');
  });

  it("sends a cookieless $pageview to PostHog EU only", () => {
    expect(site).toContain('event: "$pageview"');
    expect(site).toContain('distinct_id: "$posthog_cookieless"');
    expect(site).toContain("$cookieless_mode: true");
    expect(site).toContain('credentials: "omit"');
    const hosts = [...site.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]);
    expect([...new Set(hosts)]).toEqual(["eu.i.posthog.com"]);
  });

  it("writes nothing to the device", () => {
    expect(site).not.toMatch(/document\.cookie|localStorage\.setItem|sessionStorage|indexedDB/);
  });

  it("respects the cleaner's private mode", () => {
    expect(site).toContain('localStorage.getItem("sift.privateMode") === "1"');
  });
});
