import { countTable, type CountRequest } from "./count";
import { approvedQuery, conditionId, expandCondition, normaliseQuery, queryId, type Definition } from "./definitions";
import { describeCondition } from "./describe";
import { pickEngine, toSource } from "./engine";
import { looksPersonal, PERSONAL, showValue } from "./profile";
import { readTable, requireColumn } from "./read";
import type { Rules } from "./types";

// The team's definitions, held. Three jobs, all read-only:
//
//   list     what is approved, where each came from, and its approved query
//   compare  two or more versions of one term, each counted on the same file,
//            with how many rows each pair disagrees on
//   sources  the sources' wording as read today, against what was approved
//
// Sift connects to nothing here. The agent reads the sources and runs the
// queries with its own tools; Sift compares what it is handed.

export type DefinitionLine = {
  name: string;
  /** Plain English: the condition, or that a query computes it. */
  meaning: string;
  approved?: string;
  /** True when nobody has approved it. It is in the file but agreed by no one. */
  unapproved?: true;
  source?: string;
  sourceRead?: string;
  /** The approved query, word for word, and its fingerprint. */
  query?: string;
  queryId?: string;
  /** A fingerprint of the condition, the same one a count's basis carries. */
  id?: string;
};

const defs = (rules: Rules) => Object.entries((rules.definitions ?? {}) as Record<string, Definition>);

export function listDefinitions(rules: Rules, withQueries = true): DefinitionLine[] {
  return defs(rules).map(([name, d]) => ({
    name,
    meaning: d.where !== undefined ? describeCondition(d.where) : "computed by its approved query",
    ...(d.approved ? { approved: d.approved } : { unapproved: true as const }),
    ...(d.source ? { source: d.source } : {}),
    ...(d.source_read ? { sourceRead: d.source_read } : {}),
    ...(d.query !== undefined ? { ...(withQueries ? { query: d.query } : {}), queryId: queryId(d.query) } : {}),
    ...(d.where !== undefined ? { id: conditionId(expandCondition({ definition: name }, rules, "single").condition) } : {}),
  }));
}

export type QueryVerdict = {
  queryId: string;
  /** The approved definition this exact query computes. */
  definition?: string;
  approved?: string;
  verdict: "approved" | "not_approved";
  note: string;
};

/** Is this the approved query for a definition? Sift compares the text with
 * comments, spacing and capitals outside quotes set aside. It can't read what
 * a query means, so a different query is "not approved", never "wrong". */
export function judgeQuery(rules: Rules, text: string): QueryVerdict {
  if (normaliseQuery(text) === "") throw new Error("query is empty.");
  const hit = approvedQuery(rules, text);
  const id = queryId(text);
  if (hit) {
    return { queryId: id, definition: hit.name, approved: hit.approved, verdict: "approved", note: `This is the approved query for "${hit.name}" (approved ${hit.approved}). A figure from it can be called ${hit.name}.` };
  }
  const withQuery = defs(rules).filter(([, d]) => d.query !== undefined && d.approved).map(([n]) => `"${n}"`);
  return {
    queryId: id, verdict: "not_approved",
    note: withQuery.length
      ? `This is not the approved query for any definition. Definitions with an approved query: ${withQuery.join(", ")}. If the figure is meant to be one of them, run that query as approved. Otherwise tell the person the figure does not come from an approved definition.`
      : "The rules file has no definition with an approved query, so no query is approved.",
  };
}

export type Version = { label: string; where: unknown };
export type VersionCount = { label: string; meaning: string; count: number; of: number; sharePct: string; warnings: string[] };
export type VersionGap = { a: string; b: string; onlyA: number; onlyB: number; both: number };
export type Comparison = { file: string; rows: number; versions: VersionCount[]; gaps: VersionGap[]; agree: boolean; note: string };

/** Count each version of a term on one file, and for each pair, how many rows
 * only one of them counts. The person picks; Sift only shows the gap. */
export async function compareVersions(file: string, rules: Rules, versions: Version[], asOf?: string): Promise<Comparison> {
  if (!Array.isArray(versions) || versions.length < 2) throw new Error("versions needs two or more, each {\"label\": \"where it came from\", \"where\": <condition>}.");
  if (versions.length > 8) throw new Error("versions takes up to 8 at a time.");
  const labels = new Set<string>();
  const plain = versions.map((v, i) => {
    if (typeof v !== "object" || v === null || typeof v.label !== "string" || v.label.trim() === "") throw new Error(`versions[${i}] needs a label, e.g. the page or dashboard it came from.`);
    if (labels.has(v.label)) throw new Error(`versions[${i}]: the label "${v.label}" is used twice.`);
    labels.add(v.label);
    return { label: v.label, where: expandCondition(v.where, rules, "single", `versions[${i}].where`).condition };
  });
  const run = async (where: unknown) => {
    const request: CountRequest = { where: where as CountRequest["where"], missing: [], invalid: [], duplicates: { fields: [] }, ...(asOf ? { asOf } : {}) };
    const r = pickEngine("auto", [{ file }]) === "duckdb"
      ? await (await import("./duck")).duckCount(toSource({ file }), rules, request)
      : await countTable(file, rules, request);
    return r.where!;
  };
  const counted: VersionCount[] = [];
  for (const v of plain) {
    const w = await run(v.where);
    counted.push({ label: v.label, meaning: describeCondition(v.where), count: w.count, of: w.of, sharePct: w.sharePct, warnings: w.warnings });
  }
  const gaps: VersionGap[] = [];
  for (let i = 0; i < plain.length; i++) {
    for (let j = i + 1; j < plain.length; j++) {
      const both = (await run({ all: [plain[i].where, plain[j].where] })).count;
      gaps.push({ a: plain[i].label, b: plain[j].label, onlyA: counted[i].count - both, onlyB: counted[j].count - both, both });
    }
  }
  const agree = gaps.every((g) => g.onlyA === 0 && g.onlyB === 0);
  return {
    file, rows: counted[0].of, versions: counted, gaps, agree,
    note: agree
      ? "Every version counts the same rows on this file. That holds for this file only."
      : "The versions count different rows. Show the person each count and each gap, and let them pick one. Don't pick for them, and don't average.",
  };
}

export type SourceReading = { definition: string; wording: string };
export type SourceCheck = { definition: string; status: "same" | "changed" | "nothing_to_compare" | "no_such_definition"; approvedWording?: string; wordingNow?: string; note?: string };

const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Has a source's wording changed since the definition was approved? The
 * agent reads the source; Sift compares it with the wording kept at approval. */
export function checkSources(rules: Rules, readings: SourceReading[]): SourceCheck[] {
  if (!Array.isArray(readings) || readings.length === 0) throw new Error("sources needs one or more, each {\"definition\": \"name\", \"wording\": \"the source's words as read now\"}.");
  const all = (rules.definitions ?? {}) as Record<string, Definition>;
  return readings.map((r, i) => {
    if (typeof r !== "object" || r === null || typeof r.definition !== "string" || typeof r.wording !== "string") throw new Error(`sources[${i}] needs definition and wording, both text.`);
    if (!Object.hasOwn(all, r.definition)) return { definition: r.definition, status: "no_such_definition" as const };
    const d = all[r.definition];
    if (d.wording === undefined) return { definition: r.definition, status: "nothing_to_compare" as const, note: "No wording was kept when this was approved, so Sift can't say whether the source changed." };
    if (fold(d.wording) === fold(r.wording)) return { definition: r.definition, status: "same" as const };
    return {
      definition: r.definition, status: "changed" as const, approvedWording: d.wording, wordingNow: r.wording,
      note: "The source no longer says what was approved. The approved definition still stands until a person changes it: tell them, and propose the new wording if they want it.",
    };
  });
}

/** What Sift has noted about sources since approval, kept in the terms file. */
export type SourceNotes = { changed?: Record<string, { at: string; wording: string }>; reread?: Record<string, string> };

/** Approved definitions that want a second look: `changed` are those whose
 * source no longer says what was approved, `old` those nobody has looked at
 * for `days`. A definition is dated by the last read of its source, or by its
 * approval when it has no source to read. */
export function dueForRecheck(rules: Rules, now: number, days: number, notes: SourceNotes = {}): { changed: string[]; old: string[] } {
  const cutoff = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  const approved = defs(rules).filter(([, d]) => d.approved !== undefined);
  // A change noted before the latest approval has been dealt with.
  const changed = approved.filter(([n, d]) => notes.changed?.[n] && notes.changed[n].at.slice(0, 10) >= d.approved!).map(([n]) => n);
  const old = approved
    .filter(([n, d]) => !changed.includes(n) && [d.source_read, d.approved, notes.reread?.[n]].filter((x): x is string => !!x).sort().pop()! < cutoff)
    .map(([n]) => n);
  return { changed, old };
}

/** Keep what a source check found, so the next session knows. */
export function noteSources(notes: SourceNotes, checks: SourceCheck[], now: number): void {
  const at = new Date(now).toISOString();
  for (const c of checks) {
    if (c.status === "changed") (notes.changed ??= {})[c.definition] = { at, wording: (c.wordingNow ?? "").slice(0, 5000) };
    if (c.status === "same") { delete notes.changed?.[c.definition]; (notes.reread ??= {})[c.definition] = at.slice(0, 10); }
  }
}

export type GapTrait = { column: string; value: string; inGap: string; inShared: string };
export type ResultSide = { label: string; rows: number; only: number; whatTheyShare: GapTrait[]; sampleKeys?: string[] };
export type ResultGap = { key: string; both: number; a: ResultSide; b: ResultSide; agree: boolean; note: string };

/**
 * Two results for one term, each a saved file with a record key. How many
 * records are in both, how many in only one, and what the records in each
 * gap have in common that the shared records mostly don't. That last part
 * is usually what tells a person which version they meant.
 *
 * A value is shown only when nine in ten of a gap's records hold it, and
 * never from a column that looks personal.
 */
export async function compareResults(a: { label: string; file: string }, b: { label: string; file: string }, key: string): Promise<ResultGap> {
  if (!a?.label || !b?.label || a.label === b.label) throw new Error("results needs two, each with its own label, e.g. where the version came from.");
  const [da, db] = [await readTable(a.file), await readTable(b.file)];
  const [ka, kb] = [requireColumn(da, key, `The ${a.label} result`), requireColumn(db, key, `The ${b.label} result`)];
  const keys = (rows: string[][], k: number) => new Set(rows.map((r) => (r[k] ?? "").trim()).filter((v) => v !== ""));
  const [sa, sb] = [keys(da.rows, ka), keys(db.rows, kb)];
  const side = (label: string, ds: typeof da, k: number, mine: Set<string>, other: Set<string>): ResultSide => {
    const gap = ds.rows.filter((r) => { const v = (r[k] ?? "").trim(); return v !== "" && !other.has(v); });
    const shared = ds.rows.filter((r) => other.has((r[k] ?? "").trim()));
    const traits: Array<GapTrait & { sharedShare: number }> = [];
    if (gap.length >= 3) {
      ds.columns.forEach((column, c) => {
        if (c === k || PERSONAL.test(column) || looksPersonal(gap.map((r) => r[c] ?? ""))) return;
        const counts = new Map<string, number>();
        for (const r of gap) { const v = (r[c] ?? "").trim(); counts.set(v, (counts.get(v) ?? 0) + 1); }
        const [value, n] = [...counts].sort((x, y) => y[1] - x[1])[0];
        if (n / gap.length < 0.9) return;
        const inShared = shared.filter((r) => (r[c] ?? "").trim() === value).length;
        const sharedShare = shared.length ? inShared / shared.length : 0;
        if (sharedShare >= 0.9) return; // the shared records hold it too: it tells nothing apart
        traits.push({ column, value: value === "" ? "(blank)" : showValue(value), inGap: `${n} of ${gap.length}`, inShared: `${inShared} of ${shared.length}`, sharedShare });
      });
    }
    const keyPersonal = PERSONAL.test(ds.columns[k]) || looksPersonal(gap.map((r) => r[k] ?? ""));
    return {
      label, rows: mine.size, only: [...mine].filter((v) => !other.has(v)).length,
      whatTheyShare: traits.sort((x, y) => x.sharedShare - y.sharedShare).slice(0, 5).map(({ sharedShare: _drop, ...t }) => t),
      ...(keyPersonal ? {} : { sampleKeys: gap.slice(0, 5).map((r) => showValue((r[k] ?? "").trim())) }),
    };
  };
  const both = [...sa].filter((v) => sb.has(v)).length;
  const [ra, rb] = [side(a.label, da, ka, sa, sb), side(b.label, db, kb, sb, sa)];
  const agree = ra.only === 0 && rb.only === 0;
  return {
    key, both, a: ra, b: rb, agree,
    note: agree
      ? "Both results hold the same records."
      : "The two results hold different records. Show the person each count, the size of each gap and what the records in it have in common, and let them pick. Don't pick for them.",
  };
}
