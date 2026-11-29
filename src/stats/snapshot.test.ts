// The daily stats snapshot (scripts/stats-snapshot.mjs): merging runs, what goes
// to PostHog, and npm's "not found" for a package it hasn't counted yet.
import { describe, expect, it } from "vitest";
import { daysToSend, emptyHistory, fetchNpm, merge, posthogEvents } from "../../scripts/stats-snapshot.mjs";

const snap = (taken_at: string, extra = {}) => ({
  taken_at, stars: 1, forks: 0, watchers: 0, referrers: [{ referrer: "github.com", count: 2, uniques: 1 }],
  npm: { status: "ok", latest: "0.5.1" }, ...extra,
});
const run1 = {
  views: [{ timestamp: "2026-11-27T00:00:00Z", count: 3, uniques: 1 }, { timestamp: "2026-11-28T00:00:00Z", count: 1, uniques: 1 }],
  clones: [{ timestamp: "2026-11-28T00:00:00Z", count: 21, uniques: 12 }],
  npmDays: [{ day: "2026-11-28", downloads: 5 }],
  snapshot: snap("2026-11-29T06:17:00Z"),
};

describe("merge", () => {
  const h = merge(emptyHistory(), run1);
  it("keeps one row per day, with views, clones and npm side by side", () => {
    expect(h.days["2026-11-28"]).toEqual({ views: 1, view_uniques: 1, clones: 21, clone_uniques: 12, npm_downloads: 5 });
    expect(h.days["2026-11-27"]).toEqual({ views: 3, view_uniques: 1 });
    expect(h.snapshots).toHaveLength(1);
  });
  it("a later run replaces a day's numbers, keeps days GitHub has dropped, and leaves the input alone", () => {
    const h2 = merge(h, { views: [{ timestamp: "2026-11-28T00:00:00Z", count: 4, uniques: 2 }], snapshot: snap("2026-11-30T06:17:00Z") });
    expect(h2.days["2026-11-28"]).toMatchObject({ views: 4, view_uniques: 2, clones: 21 });
    expect(h2.days["2026-11-27"].views).toBe(3);
    expect(h2.snapshots).toHaveLength(2);
    expect(h.days["2026-11-28"].views).toBe(1);
  });
});

describe("PostHog events", () => {
  const h = merge(emptyHistory(), run1);
  it("sends a day once it has settled, and not again once marked sent", () => {
    expect(daysToSend(h, "2026-11-29")).toEqual(["2026-11-27"]);
    expect(daysToSend(h, "2026-11-30")).toEqual(["2026-11-27", "2026-11-28"]);
    h.days["2026-11-27"].sent = true;
    expect(daysToSend(h, "2026-11-30")).toEqual(["2026-11-28"]);
  });
  it("carries totals only, from one fixed id, with no person profile and a stable event id", () => {
    const a = posthogEvents(h, "2026-11-30", run1.snapshot);
    const b = posthogEvents(h, "2026-11-30", run1.snapshot);
    expect(a.map((e) => e.event)).toEqual(["sift_stats_day", "sift_stats_snapshot"]);
    expect(a.every((e) => e.distinct_id === "sift-stats" && e.properties.$process_person_profile === false)).toBe(true);
    expect(a.map((e) => e.uuid)).toEqual(b.map((e) => e.uuid));
    expect(a[0].properties).toMatchObject({ day: "2026-11-28", views: 1, clones: 21, npm_downloads: 5 });
    expect(a[1].properties).toMatchObject({ stars: 1, top_referrer: "github.com", referrers: "github.com:2" });
  });
});

describe("npm", () => {
  const fake = (registryOk: boolean, range: { ok: boolean; status: number; body: unknown }) => async (url: string) =>
    url.startsWith("https://registry.npmjs.org") ? { ok: registryOk, status: 200, body: { "dist-tags": { latest: "0.5.1" } } } : range;
  it("a published package npm hasn't counted yet is 'not_counted_yet', not an error", async () => {
    const r = await fetchNpm("@heyife/siftdata", fake(true, { ok: false, status: 404, body: { error: "package @heyife/siftdata not found" } }));
    expect(r).toMatchObject({ status: "not_counted_yet", latest: "0.5.1", days: [] });
  });
  it("a package missing from the registry too is an error", async () => {
    const r = await fetchNpm("@heyife/nope", fake(false, { ok: false, status: 404, body: { error: "package @heyife/nope not found" } }));
    expect(r.status).toBe("error");
  });
  it("counts downloads per day when npm has them", async () => {
    const days = [{ day: "2026-11-30", downloads: 2 }, { day: "2026-12-01", downloads: 3 }];
    const r = await fetchNpm("@heyife/siftdata", fake(true, { ok: true, status: 200, body: { downloads: days } }));
    expect(r).toMatchObject({ status: "ok", total_last_month: 5, days });
  });
});
