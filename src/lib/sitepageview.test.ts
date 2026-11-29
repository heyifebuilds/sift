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

  it("sends browser, OS, device and time zone, since PostHog can't work them out", () => {
    for (const p of ["$browser:", "$browser_version:", "$os:", "$device_type:", "$timezone:"]) expect(site).toContain(p);
  });
});

// The user agent parser, pulled out of site.js and run on real strings. Names
// match what the cleaner app's PostHog library records.
const src = site.match(/function siftUa\(ua\) \{[\s\S]*?\n  \}\n/);
const siftUa = new Function(`${src ? src[0] : ""}; return siftUa;`)() as (ua: string) => {
  browser: string; browserVersion: number | null; os: string; deviceType: string;
};

describe("site.js user agent parser", () => {
  const cases: [string, string, number | null, string, string][] = [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome", 131, "Windows", "Desktop"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70", "Microsoft Edge", 131, "Windows", "Desktop"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari", 18, "Mac OS X", "Desktop"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome", 131, "Mac OS X", "Desktop"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Mobile Safari", 18, "iOS", "Mobile"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "Chrome iOS", 131, "iOS", "Mobile"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome", 131, "Android", "Mobile"],
    ["Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome", 131, "Android", "Tablet"],
    ["Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox", 133, "Linux", "Desktop"],
    ["Mozilla/5.0 (iPad; CPU OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1", "Mobile Safari", 17, "iOS", "Tablet"],
  ];
  for (const [ua, browser, version, os, device] of cases) {
    it(`${browser} on ${os} (${device})`, () => {
      expect(siftUa(ua)).toEqual({ browser, browserVersion: version, os, deviceType: device });
    });
  }

  it("never throws on an empty or odd user agent", () => {
    expect(siftUa("")).toEqual({ browser: "Other", browserVersion: null, os: "Other", deviceType: "Desktop" });
    expect(siftUa("curl/8.4.0").browser).toBe("Other");
  });
});
