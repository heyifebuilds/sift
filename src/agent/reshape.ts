import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { autoMap, unmappedSources } from "../lib/mapping";
import { buildTargetSchema, checkReadiness } from "../lib/readiness";
import type { Dataset } from "../lib/types";
import { isAmbiguousDate } from "./cellfixes";
import { encodeCell } from "./csvspans";
import type { Source } from "./duck";
import { sha256, writeNew } from "./fix";
import { outputDir } from "./output";
import { columnIndex, readTable } from "./read";
import type { Rules } from "./types";

// Reshape a file into another system's layout: the columns a booking form,
// a CRM import or a supplier portal expects, in its order.
//
// Sift never picks the mapping. Without one it proposes a mapping from the
// column names, with a confidence for each pair, and writes nothing. The agent
// shows the person, and sends back the mapping they agreed. Only then does
// Sift write a new CSV, with a receipt naming the source, the mapping and the
// output by hash. The source is never changed, so the original is the undo.
//
// Readiness is checked against the template and reported as counts, with the
// fix that would help. Values are never changed here, and never returned.

/** Where each target column's value comes from: a source column, a fixed
 * value for every row, or nothing (left blank). */
export type MappingValue = string | null | { value: string };
export type Mapping = Record<string, MappingValue>;

/** A mapping saved in the rules file, so a layout mapped once is reused. */
export type SavedMapping = {
  columns: string[];
  mapping: Mapping;
  /** The template file it was made with, so readiness can use it again. */
  template?: string;
};

export type ReshapeRequest = {
  file?: string;
  source?: Source;
  /** A file whose header row is the target layout. Any data rows in it teach
   * readiness what the target expects (required fields, types, allowed values). */
  template?: string;
  /** Or the target columns, in order. */
  templateColumns?: string[];
  /** The agreed mapping, every target column named. */
  mapping?: Mapping;
  /** Or a mapping saved in the rules file's mappings. */
  mappingName?: string;
  /** Check readiness and counts, but write nothing. */
  checkOnly?: boolean;
  /** Save the mapping into the rules file under this name. Needs rulesPath. */
  saveAs?: string;
  outputDir?: string;
};

export type ProposedPair = {
  target: string;
  /** The source column Sift suggests, or null when nothing looked close. */
  source: string | null;
  confidence: "high" | "medium" | "low" | null;
  /** exact: same name. synonym: a known alias (Email Address for email).
   * similar: the names are spelled alike, which can be wrong. */
  reason: "exact" | "synonym" | "similar" | "none";
};

export type ReadinessSummary = {
  ready: boolean;
  /** Were the target's rules learned from data rows in the template? */
  fromTemplateData: boolean;
  blockers: number;
  warnings: number;
  issues: Array<{
    target: string;
    kind: "required" | "type" | "enum" | "duplicate" | "spacing" | "ambiguous_date";
    rows: number;
    detail: string;
    blocker: boolean;
    /** The source column behind it, when there is one, and a fix that would help. */
    sourceColumn: string | null;
    suggestion: string | null;
  }>;
};

export type ReshapeResult =
  | {
      status: "proposed";
      file: string;
      rows: number;
      targetColumns: string[];
      sourceColumns: string[];
      proposal: ProposedPair[];
      /** The proposal as a mapping to confirm. Every guess in it is the
       * person's to accept or change; Sift applies none of it. */
      mappingToConfirm: Mapping;
      /** Source columns the proposal leaves out. */
      unusedSourceColumns: string[];
      note: string;
      filesWritten: [];
    }
  | {
      status: "checked" | "written";
      file: string;
      rowsIn: number;
      rowsOut: number;
      targetColumns: string[];
      mapping: Mapping;
      /** Target columns left blank on purpose (mapped to null). */
      blankTargets: string[];
      /** Source columns the mapping doesn't use, so they are left out. */
      unusedSourceColumns: string[];
      readiness: ReadinessSummary;
      outputPath: string | null;
      receiptPath: string | null;
      receiptId: string | null;
      savedMapping: { name: string; rulesPath: string } | null;
      filesWritten: string[];
    };

export type ReshapeReceipt = {
  receiptId: string;
  kind: "sift-reshape-receipt";
  version: 1;
  writtenAt: string;
  source: { path: string; sha256: string | null; rows: number };
  template: { path: string | null; sha256: string | null; columns: string[] };
  mapping: Mapping;
  mappingName: string | null;
  output: { path: string; sha256: string; rows: number };
  readiness: { ready: boolean; blockers: number; warnings: number };
  note: string;
};

// --- Inputs -------------------------------------------------------------------

async function loadSource(req: ReshapeRequest): Promise<{ ds: Dataset; label: string; sha: string | null; path: string | null }> {
  if (req.file) {
    const path = resolve(req.file);
    return { ds: await readTable(path), label: path, sha: sha256(readFileSync(path)), path };
  }
  if (req.source) {
    const { readSourceDataset } = await import("./duck");
    const ds = await readSourceDataset(req.source);
    return { ds, label: ds.label, sha: null, path: null };
  }
  throw new Error("sift_reshape needs a file or a source.");
}

function checkName(v: unknown, what: string): string {
  if (typeof v !== "string" || v.trim() === "") throw new Error(`${what} must be a column name.`);
  return v;
}

/** Target columns, from a template file, a list, or a saved mapping. Names must be unique. */
async function loadTarget(req: ReshapeRequest, saved: SavedMapping | null) {
  let columns: string[];
  let data: Dataset | null = null;
  let path: string | null = null;
  let sha: string | null = null;
  if (req.template !== undefined && req.templateColumns !== undefined) {
    throw new Error("Give template (a file) or templateColumns (a list), not both.");
  }
  if (req.template !== undefined) {
    path = resolve(req.template);
    data = await readTable(path);
    sha = sha256(readFileSync(path));
    columns = data.columns.slice();
  } else if (req.templateColumns !== undefined) {
    if (!Array.isArray(req.templateColumns) || req.templateColumns.length === 0) {
      throw new Error("templateColumns must be a non-empty list of column names.");
    }
    columns = req.templateColumns.map((c, i) => checkName(c, `templateColumns[${i}]`));
  } else if (saved && saved.template && existsSync(saved.template)) {
    // The template the mapping was saved with: its data rows still teach
    // readiness what the target expects.
    path = resolve(saved.template);
    data = await readTable(path);
    sha = sha256(readFileSync(path));
    columns = data.columns.slice();
  } else if (saved) {
    columns = saved.columns.slice();
  } else {
    throw new Error("sift_reshape needs the target layout: template (a file whose header row is the layout), templateColumns, or mappingName.");
  }
  const seen = new Set<string>();
  for (const c of columns) {
    if (c.trim() === "") throw new Error("The template has a column with no name. Name every target column.");
    if (seen.has(c)) throw new Error(`The template names ${c} twice. Each target column must be named once.`);
    seen.add(c);
  }
  if (saved && (saved.columns.length !== columns.length || saved.columns.some((c, i) => c !== columns[i]))) {
    throw new Error(`The saved mapping was made for the columns ${saved.columns.join(", ")}, which is not this template's layout. Map this template afresh.`);
  }
  return { columns, data: data && data.rows.length > 0 ? data : null, path, sha };
}

function savedMapping(rules: Rules, name: string): SavedMapping {
  const all = (rules.mappings ?? {}) as Record<string, SavedMapping>;
  if (!Object.hasOwn(all, name)) {
    const known = Object.keys(all);
    throw new Error(`The rules file has no mapping called ${name}.${known.length ? ` Mappings: ${known.join(", ")}.` : ""}`);
  }
  const m = all[name];
  if (!m || !Array.isArray(m.columns) || typeof m.mapping !== "object" || m.mapping === null) {
    throw new Error(`The rules file's mappings.${name} must hold columns (a list) and mapping (an object).`);
  }
  return m;
}

/** Check a mapping names every target column exactly once and only real source columns. */
function resolveMapping(mapping: unknown, targets: string[], ds: Dataset): Array<{ src: number } | { value: string } | null> {
  if (typeof mapping !== "object" || mapping === null || Array.isArray(mapping)) {
    throw new Error("mapping must be an object: {targetColumn: sourceColumn, or null to leave it blank, or {\"value\": \"...\"} for the same value on every row}.");
  }
  const m = mapping as Record<string, unknown>;
  const extra = Object.keys(m).filter((k) => !targets.includes(k));
  if (extra.length > 0) throw new Error(`mapping names ${extra.join(", ")}, which the template doesn't have. Target columns: ${targets.join(", ")}.`);
  const missing = targets.filter((t) => !Object.hasOwn(m, t));
  if (missing.length > 0) {
    throw new Error(`mapping doesn't say where ${missing.join(", ")} come${missing.length === 1 ? "s" : ""} from. Name a source column for each, or null to leave it blank. Nothing was written.`);
  }
  return targets.map((t) => {
    const v = m[t];
    if (v === null) return null;
    if (typeof v === "string") {
      const src = columnIndex(ds, v);
      if (src === -1) throw new Error(`mapping.${t}: the source file has no column called ${v}. Columns are: ${ds.columns.join(", ")}.`);
      return { src };
    }
    if (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { value?: unknown }).value === "string") {
      return { value: (v as { value: string }).value };
    }
    throw new Error(`mapping.${t} must be a source column name, null, or {"value": "..."}.`);
  });
}

// --- Readiness ----------------------------------------------------------------

function suggestionFor(kind: "required" | "type" | "enum" | "duplicate" | "spacing", expected: string, hasSource: boolean): string | null {
  if (kind === "spacing") return "trim on the source column";
  if (kind === "duplicate") return "mark_duplicates to see which rows repeat, or sift_prepare_import to hold repeats back; never delete without the person's say";
  if (!hasSource) return kind === "required" ? "map a source column to it, or a fixed value" : null;
  if (kind === "required") return "fill the blanks in the source first (blank_to or fill_id), or check they should be blank";
  if (kind === "enum") return "map_values on the source column, with a table the person agrees, to the target's allowed values";
  if (expected === "date") return "date_format on the source column";
  if (expected === "number") return "strip_currency takes off currency symbols and thousands separators; any other text needs a person";
  if (expected === "email") return "the email fix on the source column";
  return null;
}

function readinessOf(out: Dataset, templateData: Dataset | null, plan: Array<{ src: number } | { value: string } | null>, source: Dataset): ReadinessSummary {
  const schema = buildTargetSchema(templateData, out.columns);
  // Check the output itself, column by column; a target left blank on purpose
  // has no source, so a required one is reported as unmapped.
  const result = checkReadiness(out, schema, plan.map((p, i) => (p === null ? null : i)), templateData !== null);
  // The shared check reads 03/04/2026 as a date and moves on. It could be
  // 3 April or 4 March, so Sift says how many there are.
  const ambiguous: ReadinessSummary["issues"] = [];
  schema.forEach((tc, t) => {
    const p = plan[t];
    if (tc.expectedType !== "date" || p === null) return;
    const n = out.rows.filter((r) => isAmbiguousDate(r[t] ?? "")).length;
    if (n === 0) return;
    ambiguous.push({
      target: tc.name,
      kind: "ambiguous_date",
      rows: n,
      detail: `has ${n} ${n === 1 ? "date" : "dates"} that could be day first or month first`,
      blocker: false,
      sourceColumn: "src" in p ? source.columns[p.src] : null,
      suggestion: "date_format on the source column, with the order the person confirms (day_first or month_first)",
    });
  });
  return {
    ready: result.ready,
    fromTemplateData: result.fromData,
    blockers: result.blockers,
    warnings: result.warnings + ambiguous.length,
    issues: [...result.issues.map((iss) => {
      const t = out.columns.indexOf(iss.targetName);
      const p = plan[t];
      const sourceColumn = p && "src" in p ? source.columns[p.src] : null;
      const expected = schema[t]?.expectedType ?? "any";
      // The detail never quotes a source value. Allowed values come from the
      // template, which is the destination's own list.
      return {
        target: iss.targetName,
        kind: iss.kind,
        rows: iss.count,
        detail: iss.detail,
        blocker: iss.blocker,
        sourceColumn,
        suggestion: suggestionFor(iss.kind, expected, p !== null),
      };
    }), ...ambiguous],
  };
}

// --- Saving a mapping into the rules file ---------------------------------------

function saveMapping(rulesPath: string, name: string, saved: SavedMapping): void {
  const text = readFileSync(rulesPath, "utf8");
  const rules = JSON.parse(text) as Record<string, unknown>;
  const mappings = (rules.mappings ?? {}) as Record<string, unknown>;
  if (typeof mappings !== "object" || Array.isArray(mappings)) throw new Error("The rules file's mappings must be an object.");
  if (Object.hasOwn(mappings, name)) {
    if (JSON.stringify(mappings[name]) === JSON.stringify(saved)) return; // already saved, same
    throw new Error(`The rules file already has a mapping called ${name}, and it is different. Pick another name, or edit the rules file by hand. Nothing was written.`);
  }
  // Keep a copy of the rules file as it was, so the change can be undone.
  const backup = `${rulesPath}.before-${name}.json`;
  if (!existsSync(backup)) writeFileSync(backup, text);
  rules.mappings = { ...mappings, [name]: saved };
  writeFileSync(rulesPath, JSON.stringify(rules, null, 2) + "\n");
}

// --- The tool -----------------------------------------------------------------

export async function reshape(req: ReshapeRequest, rules: Rules = {}, rulesPath?: string): Promise<ReshapeResult> {
  if (req.mapping !== undefined && req.mappingName !== undefined) throw new Error("Give mapping or mappingName, not both.");
  if (req.saveAs !== undefined) {
    if (typeof req.saveAs !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(req.saveAs)) {
      throw new Error("saveAs must be a short name of letters, digits, _ or -, e.g. booking_form.");
    }
    if (!rulesPath) throw new Error("saveAs needs rules: the rules file to save the mapping in.");
    if (req.mapping === undefined) throw new Error("saveAs saves an agreed mapping, so it needs mapping.");
  }
  const saved = req.mappingName !== undefined ? savedMapping(rules, req.mappingName) : null;
  const src = await loadSource(req);
  const target = await loadTarget(req, saved);
  const mapping = saved ? saved.mapping : req.mapping;

  // No mapping: propose one, write nothing.
  if (mapping === undefined) {
    const auto = autoMap(src.ds.columns, target.columns);
    const proposal: ProposedPair[] = auto.map((a) => ({
      target: a.targetName,
      source: a.sourceIndex === null ? null : src.ds.columns[a.sourceIndex],
      confidence: a.confidence,
      reason: a.reason,
    }));
    return {
      status: "proposed",
      file: src.label,
      rows: src.ds.rows.length,
      targetColumns: target.columns,
      sourceColumns: src.ds.columns.slice(),
      proposal,
      mappingToConfirm: Object.fromEntries(proposal.map((p) => [p.target, p.source])),
      unusedSourceColumns: unmappedSources(src.ds.columns, auto.map((a) => a.sourceIndex)).map((c) => c.name),
      note: "A proposal from the column names only, not applied. Show it to the person: similar and low-confidence pairs are often wrong, and null means nothing looked close. Send back the mapping they agree as mapping.",
      filesWritten: [],
    };
  }

  const plan = resolveMapping(mapping, target.columns, src.ds);
  const out: Dataset = {
    columns: target.columns.slice(),
    rows: src.ds.rows.map((row) => plan.map((p) => (p === null ? "" : "value" in p ? p.value : row[p.src] ?? ""))),
  };
  const readiness = readinessOf(out, target.data, plan, src.ds);
  const used = plan.filter((p): p is { src: number } => p !== null && "src" in p).map((p) => p.src);
  const base = {
    file: src.label,
    rowsIn: src.ds.rows.length,
    rowsOut: out.rows.length,
    targetColumns: target.columns,
    mapping: mapping as Mapping,
    blankTargets: target.columns.filter((_, i) => plan[i] === null),
    unusedSourceColumns: unmappedSources(src.ds.columns, used).map((c) => c.name),
    readiness,
  };
  // Saving the agreed mapping is its own step: it works with checkOnly too.
  let saveResult: { name: string; rulesPath: string } | null = null;
  if (req.saveAs !== undefined) {
    saveMapping(rulesPath!, req.saveAs, { columns: target.columns, mapping: mapping as Mapping, ...(target.path ? { template: target.path } : {}) });
    saveResult = { name: req.saveAs, rulesPath: rulesPath! };
  }
  const savedFiles = saveResult ? [saveResult.rulesPath] : [];
  if (req.checkOnly) {
    return { status: "checked", ...base, outputPath: null, receiptPath: null, receiptId: null, savedMapping: saveResult, filesWritten: savedFiles };
  }

  // Write the new file and its receipt. The same source, template and mapping
  // always give the same file name and bytes.
  const text = [out.columns, ...out.rows].map((r) => r.map(encodeCell).join(",")).join("\n") + "\n";
  const receiptId = `rshp_${sha256(`reshape\n${src.sha ?? src.label}\n${JSON.stringify(target.columns)}\n${JSON.stringify(mapping)}`).slice(0, 16)}`;
  const dir = outputDir(src.path ?? process.cwd(), req.outputDir);
  const stem = src.path ? basename(src.path, extname(src.path)) : "source";
  const outputPath = join(dir, `${stem}.sift-reshape-${receiptId.slice(5, 13)}.csv`);
  const receiptPath = join(dir, `${stem}.sift-reshape-${receiptId.slice(5, 13)}.receipt.json`);
  const forbidden = [src.path, target.path].filter((p): p is string => p !== null);
  const receipt: ReshapeReceipt = {
    receiptId,
    kind: "sift-reshape-receipt",
    version: 1,
    writtenAt: new Date().toISOString(),
    source: { path: src.label, sha256: src.sha, rows: src.ds.rows.length },
    template: { path: target.path, sha256: target.sha, columns: target.columns },
    mapping: mapping as Mapping,
    mappingName: req.mappingName ?? null,
    output: { path: outputPath, sha256: sha256(text), rows: out.rows.length },
    readiness: { ready: readiness.ready, blockers: readiness.blockers, warnings: readiness.warnings },
    note: "The source was not changed. To undo, use the source; this receipt proves which source and mapping made the output.",
  };
  writeNew(outputPath, text, forbidden);
  if (!existsSync(receiptPath)) writeNew(receiptPath, JSON.stringify(receipt, null, 2) + "\n", forbidden);
  const filesWritten = [outputPath, receiptPath, ...savedFiles];
  return { status: "written", ...base, outputPath, receiptPath, receiptId, savedMapping: saveResult, filesWritten };
}
