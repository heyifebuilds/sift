import { isPrivateMode } from "./settings";

// Product analytics, designed to never compromise the core promise: your
// spreadsheet data never leaves the browser. We capture ONLY explicit events
// with non-sensitive props (counts, flags) and disable autocapture + session
// recording, so PostHog can never see column names, cell values or DOM input.
//
// Analytics is OFF unless VITE_PUBLIC_POSTHOG_KEY is configured (self-hosters
// get full privacy), and OFF in private mode.

type Posthog = (typeof import("posthog-js"))["default"];

let ph: Posthog | null = null;
let started = false;

export async function initAnalytics(): Promise<void> {
  if (started) return;
  started = true;
  const key = import.meta.env.VITE_PUBLIC_POSTHOG_KEY as string | undefined;
  if (!key || isPrivateMode()) return;
  try {
    const mod = await import("posthog-js");
    mod.default.init(key, {
      api_host: "https://eu.i.posthog.com",
      capture_pageview: true,
      autocapture: false, // never read DOM/input contents (could hold user data)
      disable_session_recording: true,
      capture_performance: false,
      // GDPR: fully cookieless. Nothing is written to cookies, localStorage or
      // sessionStorage, so no consent banner is required. Unique users are
      // counted by PostHog's server-side privacy-preserving hash instead of a
      // client identifier. Requires "Cookieless server hash mode" to be enabled
      // in the PostHog project settings (Web analytics), or events are dropped.
      // Tradeoff, accepted: cross-day retention cannot be measured.
      cookieless_mode: "always",
      persistence: "memory",
    });
    ph = mod.default;
  } catch {
    // analytics is best-effort; never break the app over it
  }
}

export function track(event: string, props?: Record<string, string | number | boolean>): void {
  ph?.capture(event, props);
}

// Bucket a row count into coarse bands so we can segment usage (and reason about
// where a future free/paid line would fall) without ever sending the raw file.
// The band boundaries sit around the candidate free-line thresholds (5k, 10k) on
// purpose, so "what share of sessions cross the line" is a one-filter query.
export function rowBucket(rows: number): string {
  if (rows < 1_000) return "0-1k";
  if (rows < 5_000) return "1k-5k";
  if (rows < 10_000) return "5k-10k";
  if (rows < 50_000) return "10k-50k";
  if (rows < 100_000) return "50k-100k";
  return "100k+";
}

// Let private mode opt out of analytics mid-session, not just at startup.
export function setAnalyticsEnabled(on: boolean): void {
  if (!ph) return;
  if (on) ph.opt_in_capturing();
  else ph.opt_out_capturing();
}
