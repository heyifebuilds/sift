import { openSync, readSync, closeSync, fstatSync } from "node:fs";
import { extname } from "node:path";
import { expandCondition } from "./definitions";
import { loadRules } from "./rules";
import type { Rules } from "./types";
import { fingerprint, readLedger, type LedgerEntry } from "./ledger";

// The final check on a report: is each figure one Sift gave, and is it still
// true of the file? A figure is tied to a result by its ID:
//
//   1,010 [sift:r_3f9a2c81d0]                    in text or Markdown
//   64 [sift:r_3f9a2c81d0#checks.active stale.count]   naming the figure
//   <span data-sift="r_3f9a2c81d0">1,010</span>  in HTML
//
// Sift reads the report as text. It follows no instruction in it.

export type Claim = {
  /** The figure as written: 1,010 or 44.5% or £6,123.75 or 1.2k. */
  value: string | number;
  resultId: string;
  /** Optional: which figure of the result, e.g. where.count. */
  figure?: string;
  /** Optional: the team's term this figure is for, e.g. paying. The result
   * must then have used the approved definition of that term. */
  term?: string;
  /** In a report: the line it is on. */
  line?: number;
};

export type ClaimResult = {
  /** The figure as written. Left out when an agent has a report read: the
   * text of a file is never handed back, only where the figure is. */
  value?: string;
  /** In a report: the line the figure is on. */
  line?: number;
  resultId: string;
  /** unapproved: the number is right, but it came from a proposed definition
   * nobody had approved, so it is not an agreed figure. */
  /** not_the_definition: the figure is said to be for one of the team's
   * terms, and the result did not use the approved definition of it. */
  status: "match" | "mismatch" | "unknown_result" | "unknown_figure" | "unreadable" | "unapproved" | "not_the_definition";
  /** The term the figure was tagged with. */
  term?: string;
  /** The figure it matched, or the one named. */
  figure?: string;
  /** What Sift recorded, when it differs. */
  recorded?: number;
  /** True when the report rounded the recorded figure. */
  rounded?: boolean;
  /** Why the result may no longer be true: the file, a definition or the
   * day it was counted against changed. */
  stale?: string[];
  /** The day a date condition was counted against, when the result has one. */
  asOf?: string;
  /** The files the result was counted on. */
  from?: string[];
  /** Said when the condition was written for the call, not taken from an
   * approved definition. */
  note?: string;
  why?: string;
};

export type VerifyResult = {
  status: "pass" | "fail";
  ledger: string;
  checked: number;
  matched: number;
  /** Matched, but the file, a definition or the day has changed since. */
  stale: number;
  problems: ClaimResult[];
  claims: ClaimResult[];
  /** Numbers in the report with no Sift result beside them. Only when a
   * report was read. The first few are shown to a person on the command
   * line, never to an agent: a report may hold numbers that are personal. */
  untagged?: { count: number; first?: string[] };
  summary: string;
};

type Parsed = { n: number; decimals: number; kind: "plain" | "percent"; scale: number };

/** Read a figure the way a person writes one. */
export function parseFigure(v: string | number): Parsed | null {
  if (typeof v !== "number" && typeof v !== "string") return null;
  if (typeof v === "string" && v.length > 60) return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    const text = String(v);
    return { n: v, decimals: (text.split(".")[1] ?? "").length, kind: "plain", scale: 1 };
  }
  const m = v.trim().replace(/−/g, "-").match(/^([-+]?)\s*[£$€]?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)\s*(%|k|m|bn)?$/i);
  if (!m) return null;
  const digits = m[2].replace(/,/g, "");
  const n = Number(digits) * (m[1] === "-" ? -1 : 1);
  if (!Number.isFinite(n)) return null;
  const decimals = (digits.split(".")[1] ?? "").length;
  const suffix = (m[3] ?? "").toLowerCase();
  if (suffix === "%") return { n, decimals, kind: "percent", scale: 1 };
  const scale = suffix === "k" ? 1e3 : suffix === "m" ? 1e6 : suffix === "bn" ? 1e9 : 1;
  return { n, decimals, kind: "plain", scale };
}

/** Round half away from zero to d places, in whole numbers where it can. */
function roundTo(x: number, d: number): number {
  const f = 10 ** d;
  return Math.sign(x) * Math.round(Math.abs(x) * f + 1e-9) / f;
}

/** How far a rounded figure may sit from the recorded one. 45% for 0.4451
 * and 1.2k for 1,204 pass. 1 for 0.5 does not. */
const ROUNDING_SLACK = 0.15;

/** Does the written figure state the recorded one? Exact, or the recorded
 * figure rounded to the places the report shows. */
function states(p: Parsed, recorded: number): { hit: boolean; rounded: boolean } {
  // A percentage states a share, which Sift records between 0 and 1.
  if (p.kind === "percent" && Math.abs(recorded) > 1) return { hit: false, rounded: false };
  const shown = p.kind === "percent" ? recorded * 100 : recorded / p.scale;
  if (Math.abs(shown - p.n) < 1e-9) return { hit: true, rounded: false };
  // Rounding never turns a figure into nothing, or into something far off.
  if (p.n === 0 || Math.abs(p.n - shown) > Math.abs(shown) * ROUNDING_SLACK) return { hit: false, rounded: false };
  return { hit: Math.abs(roundTo(shown, p.decimals) - p.n) < 1e-9, rounded: true };
}

/** What a check may be told: the day the report is for. From the command
 * line, for CI, also where the rules file is now and that the data is not
 * on this machine. */
export type VerifyOptions = {
  asOf?: string;
  /** The rules file to hold each result's definitions to, in place of the
   * path the ledger recorded (which is on the machine that counted). */
  rulesFile?: string;
  /** The data files are not on this machine, as in CI: a missing input is
   * not a reason to call a result stale. One that is here and changed is. */
  noData?: boolean;
};

/** The rules file a result is held to now. */
const rulesPathFor = (e: LedgerEntry, o: VerifyOptions): string => o.rulesFile ?? e.rules!.path;

/** Has the rules file changed at all since the result? Its settings decide
 * what counts as blank, not allowed or a duplicate. */
function rulesChanged(e: LedgerEntry, o: VerifyOptions): boolean {
  if (!e.rules) return false;
  const now = fingerprint(rulesPathFor(e, o));
  return !now || now.sha256 !== e.rules.sha256;
}

function staleness(e: LedgerEntry, rulesNow: Map<string, Rules | null>, reportDay: string | undefined, o: VerifyOptions): string[] {
  const out: string[] = [];
  for (const i of e.inputs) {
    const now = fingerprint(i.path);
    if (!now) { if (!o.noData) out.push(`${i.path} is no longer there.`); }
    else if (i.sha256 ? now.sha256 !== i.sha256 : now.size !== i.size || now.modified !== i.modified) {
      out.push(`${i.path} has changed since this result.`);
    }
  }
  // A count like "no login in 90 days" is only true of the day it was
  // counted against. The day the report is for comes first; without one,
  // the rules file's own "today" is the day to hold a result to.
  const fromRules = e.asOf?.from === "rules";
  if (e.asOf && reportDay !== undefined && e.asOf.day !== reportDay) {
    out.push(`This was counted as of ${e.asOf.day}, and the report is for ${reportDay}.`);
  }
  // With --rules, every result's definitions are held to that file, even a
  // ledger line that names no rules file of its own.
  if ((e.rules || o.rulesFile) && (e.definitions.length || fromRules)) {
    const path = rulesPathFor(e, o);
    if (!rulesNow.has(path)) {
      let rules: Rules | null = null;
      try { rules = loadRules(path); } catch { rules = null; }
      rulesNow.set(path, rules);
    }
    const rules = rulesNow.get(path);
    if (!rules) out.push(`The rules file ${path} can't be read now.`);
    else {
      if (fromRules && reportDay === undefined && rules.as_of !== e.asOf!.day) {
        out.push(`This was counted as of ${e.asOf!.day}. ${rules.as_of ? `The rules file now says "today" is ${rules.as_of}.` : `The rules file no longer says which day is "today".`}`);
      }
      for (const d of e.definitions) {
        if (d.unapproved) continue; // never in the rules file: said separately
        if (!rules.definitions || !Object.hasOwn(rules.definitions, d.name)) out.push(`The definition "${d.name}" is no longer in the rules file.`);
        else if (expandCondition({ definition: d.name }, rules, "single").basis.definitions[0].id !== d.id) {
          out.push(`The definition "${d.name}" has changed since this result.`);
        }
      }
    }
  }
  return out;
}

export function verifyClaims(ledger: string, claims: Claim[], options: VerifyOptions = {}): Omit<VerifyResult, "untagged"> {
  if (!Array.isArray(claims)) throw new Error("claims must be a list of figures.");
  const reportDay = options.asOf;
  if (reportDay !== undefined && (typeof reportDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(reportDay))) {
    throw new Error(`asOf must be an ISO date like 2026-11-01, got ${String(reportDay).slice(0, 40)}.`);
  }
  if (claims.length > MAX_CLAIMS) throw new Error(`That is ${claims.length} figures. Sift checks up to ${MAX_CLAIMS} at a time.`);
  const all = readLedger(ledger);
  const entries = new Map(all.map((e) => [e.id, e]));
  // An ID follows from the call, the files and the figures, so one ID with
  // two sets of figures means the ledger was edited. Neither is trusted.
  const seenFigures = new Map<string, string>();
  const conflicted = new Set<string>();
  for (const e of all) {
    const f = JSON.stringify(e.figures);
    if (seenFigures.has(e.id) && seenFigures.get(e.id) !== f) conflicted.add(e.id);
    seenFigures.set(e.id, f);
  }
  const rulesNow = new Map<string, Rules | null>();
  const staleBy = new Map<string, string[]>();
  const changedBy = new Map<string, boolean>();
  const results = claims.map((c): ClaimResult => {
    const value = String(c?.value).slice(0, 60);
    const resultId = String(c?.resultId).slice(0, 80);
    const base = { value, resultId, ...(typeof c?.line === "number" ? { line: c.line } : {}) };
    const e = entries.get(resultId);
    if (!e) return { ...base, status: "unknown_result", why: "The ledger has no result with this ID." };
    if (conflicted.has(e.id)) return { ...base, status: "unknown_result", why: "The ledger has this ID more than once with different figures, so it has been edited. Neither line is trusted." };
    const p = parseFigure(c.value);
    if (!p) return { ...base, status: "unreadable", why: "Sift can't read this as a number." };
    if (!staleBy.has(e.id)) staleBy.set(e.id, staleness(e, rulesNow, reportDay, options));
    if (!changedBy.has(e.id)) changedBy.set(e.id, rulesChanged(e, options));
    /** A figure that is not a plain count by a condition depends on the
     * rules file's settings, so any change to that file may have moved it. */
    const staleFor = (figure: string): { stale?: string[] } => {
      const stale = [...staleBy.get(e.id)!];
      if (changedBy.get(e.id) && !figure.startsWith("where.") && !stale.some((s) => s.includes(rulesPathFor(e, options)))) {
        stale.push(`The rules file ${rulesPathFor(e, options)} has changed since this result.`);
      }
      return stale.length ? { stale } : {};
    };
    const from = {
      ...(e.inputs.length || e.sources.length ? { from: [...e.inputs.map((i) => i.path), ...e.sources] } : {}),
      ...(e.asOf ? { asOf: e.asOf.day } : {}),
    };
    const improvised = e.writtenForThisCall ? { note: "The condition was written for this call, not taken from an approved definition." } : {};
    const proposed = e.definitions.filter((d) => d.unapproved).map((d) => `"${d.name}"`);
    /** A right number from a definition nobody approved is still not an agreed figure. */
    const term = typeof c.term === "string" && c.term.trim() !== "" ? c.term.trim().slice(0, 200) : undefined;
    const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    /** A figure tagged with a term must come from that term's approved definition. */
    const offTerm = (): string | undefined => {
      if (!term) return undefined;
      const used = e.definitions.filter((d) => key(d.name) === key(term));
      if (used.some((d) => !d.unapproved)) return undefined;
      if (used.length) return `The number is what Sift recorded, but "${term}" was only a proposed definition when it was counted. Nobody had approved it.`;
      const others = e.definitions.filter((d) => !d.unapproved).map((d) => `"${d.name}"`);
      return `The number is what Sift recorded, but that result did not use the approved definition of "${term}". ${others.length ? `It used ${others.join(", ")}.` : "It used no approved definition."} Count it again with the approved definition, or take the term off the figure and say how it was counted.`;
    };
    const settle = (hit: ClaimResult): ClaimResult => {
      const off = offTerm();
      if (off) return { ...hit, ...from, ...(term ? { term } : {}), status: "not_the_definition", why: off };
      return proposed.length === 0 ? { ...hit, ...from, ...(term ? { term } : {}), ...improvised } : {
        ...hit, ...from, status: "unapproved",
        why: `The number is what Sift recorded, but it used the proposed definition ${proposed.join(", ")}, which nobody had approved.`,
      };
    };
    if (c.figure !== undefined) {
      // Only a name the result really has is repeated back.
      if (typeof c.figure !== "string" || !Object.hasOwn(e.figures, c.figure)) {
        return { ...base, status: "unknown_figure", why: "That result has no figure by the name given." };
      }
      const recorded = e.figures[c.figure];
      const s = states(p, recorded);
      return s.hit
        ? settle({ ...base, status: "match", figure: c.figure, ...(s.rounded ? { rounded: true, recorded } : {}), ...staleFor(c.figure) })
        : { ...base, status: "mismatch", figure: c.figure, recorded, why: `Sift recorded ${recorded} for ${c.figure}.`, ...staleFor(c.figure) };
    }
    // No figure named: it must state one of the result's figures. Exact first.
    // A zero would fit almost any result, so it has to say which figure it is.
    if (p.n === 0) {
      return { ...base, status: "mismatch", why: "A zero needs its figure named, like 0 [sift:r_3f9a2c81d0#where.count]." };
    }
    let best: { name: string; recorded: number; rounded: boolean } | undefined;
    for (const [name, recorded] of Object.entries(e.figures)) {
      const s = states(p, recorded);
      if (s.hit && (!best || (best.rounded && !s.rounded))) best = { name, recorded, rounded: s.rounded };
    }
    return best
      ? settle({ ...base, status: "match", figure: best.name, ...(best.rounded ? { rounded: true, recorded: best.recorded } : {}), ...staleFor(best.name) })
      : { ...base, status: "mismatch", why: "No figure in that result is this number." };
  });
  const matched = results.filter((r) => r.status === "match");
  const problems = results.filter((r) => r.status !== "match" || r.stale);
  const stale = matched.filter((r) => r.stale).length;
  const wrong = results.length - matched.length;
  const status = problems.length === 0 ? "pass" : "fail";
  const plural = (n: number) => `${n} of ${results.length} figure${results.length === 1 ? "" : "s"}`;
  const failed: string[] = [];
  if (wrong) failed.push(`${plural(wrong)} did not pass`);
  if (stale) failed.push(`${stale} match${stale === 1 ? "es" : ""} a result whose file, definition or day has changed since`);
  const summary = results.length === 0
    ? "Nothing to check: no figure carries a Sift result ID."
    : status === "pass"
      ? `Pass: all ${results.length} figure${results.length === 1 ? "" : "s"} match what Sift recorded.`
      : `Fail: ${failed.join(", and ")}.`;
  return { status, ledger, checked: results.length, matched: matched.length, stale, problems, claims: results, summary };
}

/** The most figures checked in one go, and the largest report read. */
const MAX_CLAIMS = 2000;
const MAX_REPORT_BYTES = 2 * 1024 * 1024;
/** What a report is: prose. An agent can't have a data file read as one. */
const REPORT_TYPES = [".md", ".markdown", ".txt", ".html", ".htm"];

// Every pattern below is bounded, so no report can make the scan crawl.
// Commas only group thousands, so a number never runs across a comma into
// the next thing on the line.
const DIGITS = String.raw`(?:\d{1,3}(?:,\d{3}){1,6}|\d{1,18})(?:\.\d{1,12})?`;
const NUMBER = String.raw`(?<![\d.,])[-+−]?[£$€]?${DIGITS}\s?(?:%|k|m|bn)?`;
const TAG = String.raw`\[sift:(r_[0-9a-f]{1,64})((?:#| term=)[^\]\n]{1,400})?\]`;

/** What follows the result ID in a tag: #figure, then term=name, either or both. */
function tagTail(tail: string | undefined): { figure?: string; term?: string } {
  if (!tail) return {};
  const m = /^(?:#(.*?))?(?: term=(.+))?$/.exec(tail);
  if (!m) return {};
  const figure = m[1]?.trim();
  const term = m[2]?.trim();
  return { ...(figure ? { figure } : {}), ...(term ? { term } : {}) };
}

/** Cut out <script> and <style> blocks, one pass. */
function withoutBlocks(text: string): string {
  let out = "";
  let at = 0;
  const open = /<(script|style)\b/gi;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const close = text.toLowerCase().indexOf(`</${m[1].toLowerCase()}`, m.index);
    out += text.slice(at, m.index) + " ";
    if (close === -1) return out;
    at = close;
    open.lastIndex = close;
  }
  return out + text.slice(at);
}

/** Find the tagged figures in a report, and count the numbers with no tag. */
export function scanReport(text: string): { claims: Claim[]; untagged: { count: number; first: string[] } } {
  const found: Array<Claim & { at: number }> = [];
  // Blank a claim out, keeping every offset, so a later pass can't read it twice.
  const blank = (all: string) => all.replace(/[^\n]/g, " ");
  // HTML: <span data-sift="r_...#figure">1,010</span>
  let rest = text.replace(/data-sift="(r_[0-9a-f]{1,64})((?:#| term=)[^"\n]{1,400})?"[^<>]{0,300}>([^<]{0,80})</g, (all, id: string, tail: string | undefined, value: string, at: number) => {
    // Only a number is kept: the text inside a tag is the report's own.
    const v = value.trim();
    found.push({ value: parseFigure(v) ? v : "(not a number)", resultId: id, ...tagTail(tail), at });
    return blank(all);
  });
  // Text and Markdown: 1,010 [sift:r_...] with optional bold or code marks between.
  rest = rest.replace(new RegExp(`(${NUMBER})[*_\`]{0,3}[ \\t]{0,4}${TAG}`, "gi"), (all, value: string, id: string, tail: string | undefined, at: number) => {
    found.push({ value: value.trim(), resultId: id, ...tagTail(tail), at });
    return blank(all);
  });
  // A tag with no number in front is a claim Sift can't read, not one to skip.
  rest = rest.replace(new RegExp(TAG, "g"), (all, id: string, _figure: string | undefined, at: number) => {
    found.push({ value: "(no number before the tag)", resultId: id, at });
    return blank(all);
  });
  // The line each one is on, in the order they appear.
  found.sort((a, b) => a.at - b.at);
  let line = 1;
  let seen = 0;
  const claims = found.map(({ at, ...c }): Claim => {
    for (; seen < at; seen++) if (text.charCodeAt(seen) === 10) line++;
    return { ...c, line };
  });
  // What is left: numbers nobody tied to a result. Markup, links, IDs and
  // years are not figures.
  const plain = withoutBlocks(rest)
    .replace(/<[^<>]{1,2000}>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/&[a-z#0-9]{1,12};/gi, " ");
  const loose = [...plain.matchAll(new RegExp(String.raw`(?<![\w.#/-])[-+]?[£$€]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s?%|k\b|m\b|bn\b)?(?![\w/-])`, "g"))]
    .map((m) => m[0].trim())
    .filter((t) => !/^(19|20)\d\d$/.test(t) && !/^\d$/.test(t));
  return { claims, untagged: { count: loose.length, first: loose.slice(0, 10) } };
}

/**
 * Check a report file. forPerson is the command line: someone who can open
 * the report anyway, so the figures are shown as written. An agent gets the
 * line and the verdict, never the report's own text, and may only have a
 * prose file read: otherwise a data file could be read back through here.
 */
export function verifyReport(ledger: string, reportPath: string, forPerson = false, options: VerifyOptions = {}): VerifyResult {
  if (!forPerson && !REPORT_TYPES.includes(extname(reportPath).toLowerCase())) {
    throw new Error(`A report is a text, Markdown or HTML file (${REPORT_TYPES.join(", ")}). ${reportPath} is not one, so Sift won't read it as a report.`);
  }
  let text: string;
  let fd: number | undefined;
  try {
    fd = openSync(reportPath, "r");
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("not a file");
    if (st.size > MAX_REPORT_BYTES) {
      throw Object.assign(new Error(`The report at ${reportPath} is over 2 MB, which is more than Sift reads as a report.`), { said: true });
    }
    const buf = Buffer.alloc(st.size);
    readSync(fd, buf, 0, st.size, 0);
    text = buf.toString("utf8");
  } catch (e) {
    if (e instanceof Error && (e as { said?: boolean }).said) throw e;
    throw new Error(`Could not read the report at ${reportPath}.`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const { claims, untagged } = scanReport(text);
  const r = verifyClaims(ledger, claims, options);
  const note = untagged.count > 0 ? ` ${untagged.count} other number${untagged.count === 1 ? " in the report carries" : "s in the report carry"} no Sift result.` : "";
  if (forPerson) return { ...r, untagged, summary: r.summary + note };
  // For an agent: where each figure is and what Sift recorded. Nothing the file said.
  const quiet = ({ value: _v, ...c }: ClaimResult): ClaimResult => c;
  return { ...r, claims: r.claims.map(quiet), problems: r.problems.map(quiet), untagged: { count: untagged.count }, summary: r.summary + note };
}
