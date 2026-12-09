import { countTable, type CountRequest } from "./count";
import { approvedQuery, conditionId, expandCondition, normaliseQuery, queryId, type Definition } from "./definitions";
import { describeCondition } from "./describe";
import { pickEngine, toSource } from "./engine";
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
