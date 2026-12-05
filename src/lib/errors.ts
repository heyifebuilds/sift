import { rowBucket, track } from "./analytics";

// Problem reporting. When something fails, send one `app_error` event saying
// WHAT failed and WHERE, so a crash in the wild shows up instead of looking like
// someone simply left. Never the error's message: messages can quote a cell,
// a header or a file name, and the user's data must not leave the browser.
// Every value sent is from a fixed list or a number band.
//
// Goes through track(), so it is off without a PostHog key and in private mode,
// like the rest of Sift's analytics.

export type ProblemKind =
  | "render_crash" // the error boundary caught a crash while drawing the page
  | "uncaught" // an error nothing caught
  | "unhandled_rejection" // a promise failed and nothing caught it
  | "file_load_failed" // the file could not be read or parsed
  | "file_too_large" // over the size the normal flow takes
  | "file_empty" // a header but no rows
  | "worker_crashed" // the background worker died while loading a file
  | "recompute_failed" // re-profiling after a change failed (falls back to the main thread)
  | "score_failed" // the after-score worker failed (falls back to the main thread)
  | "pdf_failed" // a PDF could not be turned into a table
  | "large_file_failed"; // DuckDB large-file mode failed

export type ProblemDetail = {
  /** Which step: a fixed word from the caller, never user text. */
  stage?: "profile" | "preview" | "clean" | "load" | "apply";
  /** File name or extension; only a known extension is ever sent. */
  file?: string;
  /** Rows in play, sent as a band ("1k-5k"), never the exact count. */
  rows?: number;
};

const ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "DOMException",
  "QuotaExceededError",
  "NotReadableError",
  "AbortError",
  "SecurityError",
  "DataCloneError",
]);

const EXTENSIONS = new Set(["csv", "tsv", "txt", "xlsx", "xls", "pdf", "json"]);
const MAX_PER_PAGE = 10;

let sent = 0;
const seen = new Set<string>();

/** The error's type if it's a standard one, else "Other". Never its message. */
export function safeErrorName(err: unknown): string {
  if (err && typeof err === "object" && "name" in err) {
    const n = String((err as { name: unknown }).name);
    return ERROR_NAMES.has(n) ? n : "Other";
  }
  return err === undefined || err === null ? "None" : "Other";
}

/** A file's extension if it's one Sift reads, else "other". Never the name. */
export function safeExtension(file?: string): string | undefined {
  if (!file) return undefined;
  const m = /\.([a-z0-9]{1,5})$/i.exec(file.trim());
  const ext = m ? m[1].toLowerCase() : "";
  return EXTENSIONS.has(ext) ? ext : "other";
}

/** The event properties for a problem: only fixed words and bands. */
export function problemProps(kind: ProblemKind, err?: unknown, detail: ProblemDetail = {}): Record<string, string> {
  const props: Record<string, string> = { kind, error_name: safeErrorName(err) };
  if (detail.stage) props.stage = detail.stage;
  const ext = safeExtension(detail.file);
  if (ext) props.file_type = ext;
  if (typeof detail.rows === "number" && Number.isFinite(detail.rows) && detail.rows >= 0) props.rows_band = rowBucket(detail.rows);
  if (typeof navigator !== "undefined" && navigator.onLine === false) props.offline = "yes";
  return props;
}

/** Report a problem. At most 10 per page load, and each kind/stage/name once. */
export function reportProblem(kind: ProblemKind, err?: unknown, detail: ProblemDetail = {}): void {
  try {
    const props = problemProps(kind, err, detail);
    const key = `${props.kind}|${props.stage ?? ""}|${props.error_name}`;
    if (seen.has(key) || sent >= MAX_PER_PAGE) return;
    seen.add(key);
    sent++;
    track("app_error", props);
  } catch {
    // reporting must never become the thing that breaks the page
  }
}

/** Only for tests: forget what has been sent this page. */
export function resetProblemReporting(): void {
  sent = 0;
  seen.clear();
}

let installed = false;

/** Catch errors nothing else caught. Ignores scripts from other sites (extensions). */
export function installProblemReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (ev) => {
    // A browser extension's error carries its own script URL; only report ours.
    if (ev.filename && !ev.filename.startsWith(window.location.origin)) return;
    reportProblem("uncaught", ev.error ?? { name: "Error" });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    reportProblem("unhandled_rejection", ev.reason);
  });
}
