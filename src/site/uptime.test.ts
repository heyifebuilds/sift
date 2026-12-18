// The uptime check (scripts/uptime.mjs) tests the pages the site has since
// 0.13.0, not the removed browser app.
import { describe, expect, it } from "vitest";
import { check, PAGES } from "../../scripts/uptime.mjs";

const SITE = "https://siftdata.app";
const CSP = "default-src 'self'; frame-ancestors 'none'";
const body: Record<string, string> = {
  "/": '<h1>Sift</h1><script src="/site.js" defer></script>',
  "/docs/": "npx siftdata init",
  "/guides/": "Guides",
  "/proof/": "Proof",
  "/terms/": "Terms",
};

type Over = Record<string, { status?: number; body?: string; headers?: Record<string, string> }>;
function fakeSite(over: Over = {}) {
  const seen: string[] = [];
  const impl = async (url: string, _init?: unknown) => {
    seen.push(url);
    const u = new URL(url);
    const key = u.host.startsWith("www.") ? "www" : u.pathname;
    const base: { status: number; body: string; headers: Record<string, string> } =
      key === "www" ? { status: 308, body: "", headers: { location: `${SITE}/` } }
      : key === "/app/" ? { status: 308, body: "", headers: { location: "/" } }
      : key === "/site.js" ? { status: 200, body: "", headers: { "content-type": "application/javascript" } }
      : key in body ? { status: 200, body: body[key], headers: { "content-security-policy": CSP } }
      : { status: 404, body: "not found", headers: {} };
    const r = { ...base, ...over[key] };
    return new Response(r.status === 308 || r.status === 301 ? null : r.body, { status: r.status, headers: r.headers });
  };
  return { impl, seen };
}

describe("uptime check", () => {
  it("passes on the site as it is now", async () => {
    const { impl, seen } = fakeSite();
    expect(await check(SITE, impl)).toEqual([]);
    for (const p of PAGES) expect(seen).toContain(`${SITE}${p.path}`);
  });
  it("no longer asks for the browser app or Large File Mode", async () => {
    const { impl } = fakeSite({ "/": { headers: { "content-security-policy": CSP } } });
    const problems = await check(SITE, impl);
    expect(problems.join(" ")).not.toMatch(/WebAssembly|Large File Mode|app script/);
  });
  it("reports a missing page", async () => {
    const { impl } = fakeSite({ "/guides/": { status: 404 } });
    expect(await check(SITE, impl)).toEqual(["guides page returned 404"]);
  });
  it("reports a host serving the home page for every path", async () => {
    const { impl } = fakeSite({ "/proof/": { body: "<h1>Sift</h1>" } });
    expect(await check(SITE, impl)).toEqual(["proof page loaded but is not the proof page"]);
  });
  it("reports a lost security header", async () => {
    const { impl } = fakeSite({ "/": { headers: {} } });
    expect(await check(SITE, impl)).toContain("home page has no Content-Security-Policy header");
  });
  it("reports /app/ no longer redirecting home", async () => {
    const { impl } = fakeSite({ "/app/": { status: 404 } });
    expect(await check(SITE, impl)).toEqual(["/app/ did not redirect home (got 404)"]);
  });
  it("reports a page that does not answer", async () => {
    const { impl: ok } = fakeSite();
    const impl = async (url: string, init?: any) => {
      if (url.endsWith("/docs/")) throw Object.assign(new Error("x"), { name: "AbortError" });
      return ok(url, init);
    };
    expect(await check(SITE, impl as any)).toEqual(["docs page did not answer (AbortError)"]);
  });
});
