import { useEffect, useMemo, useRef, useState } from "react";
import { SiftMark } from "./components/SiftMark";
import { parseFile } from "./lib/parse";
import { extractPdfTable, type PdfMeta } from "./lib/pdf";
import { profileDataset, scoreDataset, type Scorecard } from "./lib/profile";
import { applyOps, dedupeSuggestionForColumn } from "./lib/fixes";
import { suggestFixesDeep } from "./lib/suggest";
import { downloadCsv, downloadCsvNamed, downloadXlsx, triggerDownload } from "./lib/export";
import { safeRows } from "./lib/formula";
import { accountMergeGroups, generateAccounts, suggestAccountColumns } from "./lib/accounts";
import { joinDatasets } from "./lib/join";
import {
  addConstantColumn,
  appendDataset,
  applyValueMap,
  filterNumericRange,
  filterRows,
  tidyHeaders,
  type FilterOp,
} from "./lib/reshape";
import {
  fuzzyDedupe,
  reviewDedupe,
  type DedupeKeyMode,
  type DedupeOptions,
  type DedupeSurvivor,
  type MergeConflict,
} from "./lib/dedupe";
import {
  deletePipeline,
  listPipelines,
  replayPipeline,
  savePipeline,
  type PipelineStep,
  type SavedPipeline,
} from "./lib/pipeline";
import {
  applyScoring,
  deletePersona,
  listPersonas,
  personaTemplates,
  savePersona,
  SENIORITY_LABEL,
  SENIORITY_TIERS,
  type Persona,
  type ScoreRule,
  type SeniorityTier,
} from "./lib/scoring";
import { autoMap, conform, unmappedSources, type ColumnMapping } from "./lib/mapping";
import {
  buildRecipe,
  deleteRecipe,
  describeFix,
  listRecipes,
  resolveRecipe,
  resolveRecipeMapping,
  saveRecipe,
  type Recipe,
  type RecipeMapping,
} from "./lib/recipe";
import { findOutliers } from "./lib/outliers";
import { revealWs } from "./lib/normalize";
import { buildAuditSummary } from "./lib/summary";
import { downloadHygieneReport, downloadOutliersCsv, downloadProfileCsv } from "./lib/report";
import {
  buildEnumFixMapping,
  buildTargetSchema,
  checkReadiness,
  impliedTypeFromName,
  type ReadinessResult,
} from "./lib/readiness";
import { deleteTemplate, listTemplates, saveTemplate, type SavedTemplate } from "./lib/templates";
import { CRM_PRESETS } from "./lib/crmPresets";
import { clearAllSavedData, isPrivateMode, setPrivateMode } from "./lib/settings";
import { generateSyntheticDataset } from "./lib/synthetic";
import { initAnalytics, rowBucket, setAnalyticsEnabled, track } from "./lib/analytics";
import { reportProblem } from "./lib/errors";
import { submitFeedback } from "./lib/feedback";
import LargeFileMode from "./LargeFileMode";
import type { ApplyResult, ColumnProfile, Dataset, FixOp, FixSuggestion, InferredType } from "./lib/types";

type Loaded = {
  fileName: string;
  dataset: Dataset;
  profiles: ColumnProfile[];
  scorecard: Scorecard;
  suggestions: FixSuggestion[];
  /** Something about how the file was read the person should know, such as a
   * non-UTF-8 encoding. Shown above the workspace until the next file. */
  note?: string;
};

// When the current file landed, for the time-to-first-export activation metric
// (a duration only, nothing about the file). Module-level: one app instance.
let loadedAtMs = 0;

// One line in the audit trail: what an action did and the hygiene score before
// and after it. Kept so the "before" is never lost once a pass is applied.
type TrailEntry = {
  label: string;
  detail: string;
  scoreBefore: number;
  scoreAfter: number;
};

type ChangeGroup = {
  id: string;
  title: string;
  cells: number;
  rows: number;
  examples: { before: string; after: string }[];
  /** For row merges/dedupes: which key merged, what survived, how many dropped.
   * A destructive fix must never report just "N rows removed". */
  merges?: { key: string; kept: string; dropped: number }[];
};

// Detail for a destructive row op: per merged key, the surviving row and the
// number of rows dropped into it, so the review shows WHAT merged, not a count.
function buildMergeDetail(s: FixSuggestion, res: ApplyResult): ChangeGroup["merges"] {
  if (res.removedRows.length === 0) return undefined;
  const preview = (row: string[]) =>
    row.filter((c) => (c ?? "").trim() !== "").slice(0, 3).join(" · ");
  if (s.op.type === "dedupe_by_key" && s.op.columnIndex != null) {
    const col = s.op.columnIndex;
    const droppedByKey = new Map<string, number>();
    for (const rr of res.removedRows) {
      const k = (rr.values[col] ?? "").trim().toLowerCase();
      droppedByKey.set(k, (droppedByKey.get(k) ?? 0) + 1);
    }
    // One pass for each key's surviving row (the first with that key). A find
    // per key was keys x rows: seconds on a 100k-row file with many duplicates.
    const survivors = new Map<string, string[]>();
    for (const r of res.dataset.rows) {
      const k = (r[col] ?? "").trim().toLowerCase();
      if (droppedByKey.has(k) && !survivors.has(k)) survivors.set(k, r);
    }
    const out: NonNullable<ChangeGroup["merges"]> = [];
    for (const [k, n] of droppedByKey) {
      const survivor = survivors.get(k);
      out.push({ key: survivor?.[col] ?? k, kept: survivor ? preview(survivor) : "", dropped: n });
    }
    return out;
  }
  if (s.op.type === "dedupe_rows") {
    return res.removedRows.slice(0, 12).map((rr) => ({
      key: preview(rr.values),
      kept: "the identical first occurrence",
      dropped: 1,
    }));
  }
  return undefined;
}

// Attribute changes to the fix that caused them, with distinct before->after
// examples. Used live (pre-commit) and stashed (post-commit) so you can always
// review the work. Applied CUMULATIVELY (each fix sees the result of the ones
// before it) so overlapping fixes — e.g. casing then cluster on the same column
// — show their incremental change, not an inflated double-count.
function buildChangeGroups(dataset: Dataset, approved: FixSuggestion[]): ChangeGroup[] {
  let running = dataset;
  const groups: ChangeGroup[] = [];
  for (const s of approved) {
    const res = applyOps(running, [s.op]);
    const seen = new Set<string>();
    const examples: { before: string; after: string }[] = [];
    for (const c of res.cellChanges) {
      const key = `${c.before} ${c.after}`;
      if (!seen.has(key)) {
        seen.add(key);
        examples.push({ before: c.before, after: c.after });
      }
    }
    groups.push({
      id: s.op.id,
      title: s.title,
      cells: res.cellChanges.length,
      rows: res.removedRows.length,
      examples,
      merges: buildMergeDetail(s, res),
    });
    running = res.dataset; // carry forward so later fixes see earlier changes
  }
  return groups.filter((g) => g.cells > 0 || g.rows > 0);
}

// A 19-row flat fix list is a wall, especially on mobile. Group by the column
// each fix targets (whole-table ops last), preserving suggestion order inside
// each group so cell ops still run before row ops at apply time.
function groupSuggestions(
  suggestions: FixSuggestion[],
  columns: string[],
): { label: string; items: FixSuggestion[] }[] {
  const byKey = new Map<string, FixSuggestion[]>();
  for (const s of suggestions) {
    const label = s.op.columnIndex == null ? "Whole table" : (columns[s.op.columnIndex] ?? "Column");
    if (!byKey.has(label)) byKey.set(label, []);
    byKey.get(label)!.push(s);
  }
  const groups = [...byKey.entries()].map(([label, items]) => ({ label, items }));
  // Whole-table ops (dedupe, empty rows) read best at the end.
  groups.sort((a, b) => (a.label === "Whole table" ? 1 : 0) - (b.label === "Whole table" ? 1 : 0));
  return groups;
}

function buildLoaded(dataset: Dataset, fileName: string): Loaded {
  const profiles = profileDataset(dataset);
  const suggestions = suggestFixesDeep(dataset, profiles);
  return {
    fileName,
    dataset,
    profiles,
    scorecard: scoreDataset(dataset, profiles, suggestions),
    suggestions,
  };
}

// Parse + profile + score off the main thread so the UI never freezes on a
// large file. Returns a ready-to-render Loaded, or an error message.
function loadViaWorker(
  file: File,
): Promise<{ ok: true; loaded: Loaded } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./load.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      worker.terminate();
      const d = e.data;
      if (!d.ok) {
        resolve({ ok: false, error: d.error });
        return;
      }
      resolve({
        ok: true,
        loaded: {
          fileName: file.name,
          dataset: d.dataset,
          profiles: d.profiles,
          suggestions: d.suggestions,
          scorecard: d.scorecard,
          ...(d.note ? { note: d.note } : {}),
        },
      });
    };
    worker.onerror = () => {
      worker.terminate();
      reportProblem("worker_crashed", undefined, { file: file.name, stage: "load" });
      resolve({ ok: false, error: "Could not process that file." });
    };
    worker.postMessage({ file });
  });
}

// Re-profile an already-built dataset off the main thread. Used after a reshape,
// filter, or score so the heavy profile+suggest+score pass doesn't freeze the UI
// on a big file. A single persistent worker is reused across recomputes so the
// (dev-mode) cold start is paid once, not on every action. Recomputes are
// user-driven and sequential, so a single in-flight slot is enough.
let recomputeWorker: Worker | null = null;
let recomputePending: ((d: { ok: boolean; [k: string]: unknown }) => void) | null = null;
function getRecomputeWorker(): Worker {
  if (!recomputeWorker) {
    recomputeWorker = new Worker(new URL("./load.worker.ts", import.meta.url), { type: "module" });
    recomputeWorker.onmessage = (e: MessageEvent) => {
      const cb = recomputePending;
      recomputePending = null;
      cb?.(e.data);
    };
    recomputeWorker.onerror = () => {
      const cb = recomputePending;
      recomputePending = null;
      cb?.({ ok: false });
    };
  }
  return recomputeWorker;
}

function recomputeViaWorker(dataset: Dataset, fileName: string): Promise<Loaded> {
  return new Promise((resolve) => {
    const w = getRecomputeWorker();
    recomputePending = (d) => {
      if (!d.ok) {
        reportProblem("recompute_failed", undefined, { file: fileName, rows: dataset.rows.length, stage: "apply" });
        resolve(buildLoaded(dataset, fileName));
        return;
      }
      // Reuse the dataset we sent (the worker doesn't echo it back).
      resolve({
        fileName,
        dataset,
        profiles: d.profiles as Loaded["profiles"],
        suggestions: d.suggestions as Loaded["suggestions"],
        scorecard: d.scorecard as Loaded["scorecard"],
      });
    };
    w.postMessage({ dataset });
  });
}

// Files above this size get offered Large file mode before the full audit.
const BIG_OFFER_BYTES = 20 * 1024 * 1024;

// Score the cleaned result ("after" score). Small files do it in place, which
// is instant; above this many cells it runs in score.worker.ts, because
// re-profiling and re-auditing a 100k-row file froze the tab for seconds on
// every ticked fix.
const SYNC_SCORE_CELLS = 200_000;

function scoreAfterSync(ds: Dataset): Scorecard {
  const profiles = profileDataset(ds);
  return scoreDataset(ds, profiles, suggestFixesDeep(ds, profiles));
}

// One persistent score worker. It holds the working dataset (posted once per
// Loaded), so a tick sends only the approved ops. Requests are coalesced: while
// one score runs, only the newest waiting request is kept, so fast ticking on a
// big file doesn't queue up minutes of stale work. A superseded request
// resolves to undefined; a failure resolves to null (caller falls back).
let scoreWorker: Worker | null = null;
let scoreBase: Loaded | null = null;
let scoreBaseId = 0;
let scoreSeq = 0;
let scoreBusy: { seq: number; resolve: (sc: Scorecard | null | undefined) => void } | null = null;
let scoreQueued: { loaded: Loaded; ops: FixOp[]; resolve: (sc: Scorecard | null | undefined) => void } | null =
  null;

function resetScoreWorker() {
  scoreWorker?.terminate();
  scoreWorker = null;
  scoreBase = null;
  scoreBusy?.resolve(null);
  scoreBusy = null;
  scoreQueued?.resolve(null);
  scoreQueued = null;
}

function sendScore(loaded: Loaded, ops: FixOp[], resolve: (sc: Scorecard | null | undefined) => void) {
  if (!scoreWorker) {
    scoreWorker = new Worker(new URL("./score.worker.ts", import.meta.url), { type: "module" });
    scoreWorker.onmessage = (e: MessageEvent) => {
      const d = e.data as { seq: number; ok: boolean; scorecard?: Scorecard };
      if (!scoreBusy || scoreBusy.seq !== d.seq) return;
      scoreBusy.resolve(d.ok ? (d.scorecard as Scorecard) : null);
      scoreBusy = null;
      const next = scoreQueued;
      scoreQueued = null;
      if (next) sendScore(next.loaded, next.ops, next.resolve);
    };
    scoreWorker.onerror = () => resetScoreWorker();
  }
  if (scoreBase !== loaded) {
    scoreBase = loaded;
    scoreBaseId++;
    scoreWorker.postMessage({ kind: "base", baseId: scoreBaseId, dataset: loaded.dataset });
  }
  const seq = ++scoreSeq;
  scoreBusy = { seq, resolve };
  scoreWorker.postMessage({ kind: "score", baseId: scoreBaseId, seq, ops });
}

function scoreViaWorker(loaded: Loaded, ops: FixOp[]): Promise<Scorecard | null | undefined> {
  return new Promise((resolve) => {
    try {
      if (scoreBusy) {
        scoreQueued?.resolve(undefined);
        scoreQueued = { loaded, ops, resolve };
        return;
      }
      sendScore(loaded, ops, resolve);
    } catch {
      resetScoreWorker();
      resolve(null);
    }
  });
}

export default function App() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [approved, setApproved] = useState<Set<string>>(new Set());
  // User-added fixes (e.g. "merge duplicates by a column you picked").
  const [customFixes, setCustomFixes] = useState<FixSuggestion[]>([]);
  // Staging: how many cleaning passes have been committed in-app, and what the
  // most recent committed pass changed (shown so a staged pass can't be misread).
  const [passCount, setPassCount] = useState(0);
  const [lastPass, setLastPass] = useState<{ cells: number; rows: number } | null>(null);
  // Snapshots of prior working state (file + pass count) so a committed pass or
  // a column combine can be undone.
  const [history, setHistory] = useState<{ loaded: Loaded; passCount: number }[]>([]);
  // Audit trail (score before/after per action) and the stashed detail of the
  // last committed pass, so the work stays checkable after it is applied.
  const [trail, setTrail] = useState<TrailEntry[]>([]);
  const [lastPassReview, setLastPassReview] = useState<{ pass: number; groups: ChangeGroup[] } | null>(
    null,
  );
  // Serialised log of every action this session, replayable as a saved pipeline.
  const [steps, setSteps] = useState<PipelineStep[]>([]);
  // Cell-level record of every committed cleaning pass, downloadable as a CSV
  // audit artifact (pass, row, column, before, after, fix). Capped so a huge
  // file can't blow memory; the cap is surfaced in the UI when hit.
  const [changeLog, setChangeLog] = useState<string[][]>([]);
  const CHANGE_LOG_CAP = 100_000;
  // Self-dismissing confirmation shown after a pass is applied.
  const [commitToast, setCommitToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // A reshape/filter/score recompute is running off the main thread.
  const [recomputing, setRecomputing] = useState(false);
  const [bigMode, setBigMode] = useState(false);
  // A big CSV dropped on the normal flow: offer Large file mode first.
  const [bigOffer, setBigOffer] = useState<File | null>(null);
  const [bigFile, setBigFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  // PDF import is a two-step flow (parse, then a preview the user confirms
  // before it enters the pipeline), so it needs its own transient state.
  const [pdfParsing, setPdfParsing] = useState<{ page: number; total: number } | null>(null);
  const [pdfPreview, setPdfPreview] = useState<
    { dataset: Dataset; meta: PdfMeta; fileName: string; rawLines?: Dataset } | null
  >(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const allSuggestions = useMemo(
    () => (loaded ? [...loaded.suggestions, ...customFixes] : []),
    [loaded, customFixes],
  );

  useEffect(() => {
    initAnalytics();
  }, []);

  // Auto-dismiss the commit confirmation after a few seconds.
  useEffect(() => {
    if (!commitToast) return;
    const id = setTimeout(() => setCommitToast(null), 5000);
    return () => clearTimeout(id);
  }, [commitToast]);

  // On the empty state, the whole window is the drop target, not just the box:
  // dropping a file anywhere on the page is what people try first.
  useEffect(() => {
    if (loaded || bigMode) return;
    const over = (e: DragEvent) => {
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget == null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f) void handleFile(f);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, bigMode]);

  // Swap a freshly-built Loaded into the workspace and reset all per-file
  // pipeline state. Shared by CSV/Excel uploads and by the PDF confirm step, so
  // a confirmed PDF is indistinguishable from any other import from here on.
  function commitLoaded(next: Loaded, source: "upload" | "pdf") {
    setLoaded(next);
    loadedAtMs = Date.now();
    track("file_loaded", {
      source,
      rows: next.dataset.rows.length,
      cols: next.dataset.columns.length,
      bucket: rowBucket(next.dataset.rows.length),
      // Value-delivery signal: how dirty the file was on arrival. Counts only,
      // never the data itself. Lets us see whether real files justify the tool.
      issues: next.suggestions.length,
      score: next.scorecard.score,
    });
    // Pre-approve nothing: audit first, the user opts in to each fix.
    setApproved(new Set());
    setCustomFixes([]);
    setPassCount(0);
    setLastPass(null);
    setHistory([]);
    setTrail([]);
    setSteps([]);
    setChangeLog([]);
    setLastPassReview(null);
  }

  async function handleFile(file: File, opts: { skipBigOffer?: boolean } = {}) {
    setError(null);
    setBigOffer(null);
    // From about 20MB (roughly 125k rows) the full audit takes tens of seconds,
    // while Large file mode profiles a million rows in a few. Ask first; the
    // person may still want the full fix set.
    if (!opts.skipBigOffer && file.size > BIG_OFFER_BYTES && /\.(csv|tsv|txt)$/i.test(file.name)) {
      track("large_file_offered", { mb: Math.round(file.size / 1024 / 1024) });
      setBigOffer(file);
      return;
    }
    // PDFs have no table structure, so they take a detour: parse, then let the
    // user sanity-check the inferred table before it enters the pipeline.
    if (file.name.toLowerCase().endsWith(".pdf")) {
      await handlePdfFile(file);
      return;
    }
    setLoading(true);
    const res = await loadViaWorker(file);
    setLoading(false);
    if (!res.ok) {
      // The worker's message is shown to the user but never sent: it can quote the file.
      const crashed = res.error === "Could not process that file."; // already reported as worker_crashed
      const tooLarge = /^That file is \d+MB/.test(res.error);
      if (!crashed) reportProblem(tooLarge ? "file_too_large" : "file_load_failed", undefined, { file: file.name, stage: "load" });
      setError(res.error);
      return;
    }
    if (res.loaded.dataset.rows.length === 0) {
      reportProblem("file_empty", undefined, { file: file.name, stage: "load" });
      setError("That file has a header but no data rows.");
      return;
    }
    commitLoaded(res.loaded, "upload");
  }

  async function handlePdfFile(file: File) {
    setPdfPreview(null);
    setPdfParsing({ page: 0, total: 0 });
    const res = await extractPdfTable(file, (page, total) => setPdfParsing({ page, total }));
    setPdfParsing(null);
    if (!res.ok) {
      reportProblem("pdf_failed", undefined, { file: file.name, stage: "load" });
      setError(res.error);
      return;
    }
    if (res.dataset.rows.length === 0) {
      reportProblem("file_empty", undefined, { file: file.name, stage: "load" });
      setError("Couldn't find any rows in that PDF.");
      return;
    }
    setPdfPreview({ dataset: res.dataset, meta: res.meta, fileName: file.name, rawLines: res.rawLines });
    track("pdf_previewed", {
      pages: res.meta.pages,
      rows: res.meta.rows,
      cols: res.meta.cols,
      wrappedMerges: res.meta.wrappedMerges,
      headerDetected: res.meta.headerDetected,
      fallback: res.meta.fallbackSingleColumn,
      mode: res.meta.mode,
    });
  }

  // User confirmed the PDF preview: run the reconstructed table through the
  // normal profile+score pass and drop it into the workspace like a CSV.
  // The preview may hand back the raw-lines version if the user switched to it.
  async function confirmPdf(chosen?: Dataset) {
    if (!pdfPreview) return;
    const { fileName } = pdfPreview;
    const dataset = chosen ?? pdfPreview.dataset;
    setPdfPreview(null);
    setLoading(true);
    const next = await recomputeViaWorker(dataset, fileName);
    setLoading(false);
    commitLoaded(next, "pdf");
  }

  function discardPdf() {
    track("pdf_discarded");
    setPdfPreview(null);
  }

  // Derived clean result + "after" score, recomputed from the approved set.
  // Nothing approved: the result IS the loaded file and its score, so skip the
  // copy and the re-audit entirely (that pass alone froze a big file on load).
  const approvedOps = useMemo(
    () => allSuggestions.filter((s) => approved.has(s.op.id)).map((s) => s.op),
    [approved, allSuggestions],
  );
  const applied = useMemo<ApplyResult | null>(() => {
    if (!loaded) return null;
    if (approvedOps.length === 0) return { dataset: loaded.dataset, cellChanges: [], removedRows: [] };
    return applyOps(loaded.dataset, approvedOps);
  }, [loaded, approvedOps]);
  const scoreOffThread =
    !!loaded &&
    typeof Worker !== "undefined" &&
    loaded.dataset.rows.length * loaded.dataset.columns.length > SYNC_SCORE_CELLS;
  const syncAfter = useMemo<Scorecard | null>(() => {
    if (!loaded || !applied) return null;
    if (approvedOps.length === 0) return loaded.scorecard;
    if (scoreOffThread) return null;
    return scoreAfterSync(applied.dataset);
  }, [loaded, applied, approvedOps, scoreOffThread]);
  const [workerAfter, setWorkerAfter] = useState<{ loaded: Loaded; ops: FixOp[]; scorecard: Scorecard } | null>(
    null,
  );
  useEffect(() => {
    if (!loaded || !applied || !scoreOffThread || approvedOps.length === 0) return;
    let live = true;
    void scoreViaWorker(loaded, approvedOps).then((sc) => {
      if (!live || sc === undefined) return;
      // Worker failed: score here so the number is still right, if slower.
      if (sc === null) reportProblem("score_failed", undefined, { rows: loaded.dataset.rows.length, stage: "apply" });
      setWorkerAfter({ loaded, ops: approvedOps, scorecard: sc ?? scoreAfterSync(applied.dataset) });
    });
    return () => {
      live = false;
    };
  }, [loaded, applied, approvedOps, scoreOffThread]);
  const workerFresh = !!workerAfter && workerAfter.loaded === loaded && workerAfter.ops === approvedOps;
  const scoring = !!loaded && syncAfter === null && !workerFresh;
  // While a big file's score runs, show the last score for this file (or the
  // before score) under a "Recomputing" pill rather than freezing the page.
  const afterScore =
    syncAfter ?? (workerAfter && workerAfter.loaded === loaded ? workerAfter.scorecard : loaded?.scorecard ?? null);
  const result = useMemo(
    () => (loaded && applied && afterScore ? { applied, afterScore } : null),
    [loaded, applied, afterScore],
  );

  function toggle(id: string) {
    // Count-only signal: WHICH KIND of fix gets approved or unticked (never
    // data or column names). An always-unticked fix type is mistrusted or wrong.
    const s = allSuggestions.find((x) => x.op.id === id);
    if (s) track("fix_toggled", { type: s.op.type, on: !approved.has(id), optIn: !!s.optIn });
    setApproved((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  // Add a "merge duplicates by <column>" fix for any column the user chooses.
  function addDedupeByColumn(colIndex: number): "added" | "none" | "exists" {
    if (!loaded) return "none";
    const already = (s: FixSuggestion) =>
      s.op.type === "dedupe_by_key" && s.op.columnIndex === colIndex;
    if (customFixes.some(already) || loaded.suggestions.some(already)) return "exists";
    const sug = dedupeSuggestionForColumn(loaded.dataset, colIndex);
    if (!sug) return "none";
    setCustomFixes((prev) => [...prev, sug]);
    setApproved((prev) => new Set(prev).add(sug.op.id));
    return "added";
  }

  // Append a line to the audit trail (score before vs after the action).
  function pushTrail(label: string, before: Loaded, next: Loaded, detail: string) {
    setTrail((t) => [
      ...t,
      { label, detail, scoreBefore: before.scorecard.score, scoreAfter: next.scorecard.score },
    ]);
  }

  // Shared tail for every structural mutation (combine/split/join/value-map/
  // filter/append/constant/score/extract): snapshot for undo, re-profile the new
  // dataset OFF the main thread so the UI never freezes on a big file, then swap
  // it in and log the trail. The mutation itself (building the new rows) is fast;
  // the profiling is what used to freeze, so only that is offloaded.
  async function commitMutation(
    newDataset: Dataset,
    label: string,
    detail: string,
    step: PipelineStep,
  ) {
    if (!loaded) return;
    const before = loaded;
    setRecomputing(true);
    try {
      const next = await recomputeViaWorker(newDataset, before.fileName);
      setHistory((h) => [...h, { loaded: before, passCount }]);
      setLoaded(next);
      setApproved(new Set());
      setCustomFixes([]);
      setLastPass(null);
      setLastPassReview(null);
      pushTrail(label, before, next, detail);
      setSteps((s) => [...s, step]);
      track("reshape_action"); // count only, never the data or column names
    } finally {
      setRecomputing(false);
    }
  }

  // Staging: commit the current cleaned result as the new working file and
  // re-audit it, so the user can clean in controlled passes without exporting.
  async function commitPass() {
    if (!loaded || !result || approved.size === 0) return;
    const before = loaded;
    const cells = result.applied.cellChanges.length;
    const rows = result.applied.removedRows.length;
    const groups = buildChangeGroups(
      before.dataset,
      allSuggestions.filter((s) => approved.has(s.op.id)),
    );
    const appliedDataset = result.applied.dataset;
    const pass = passCount + 1;
    setRecomputing(true);
    try {
      const next = await recomputeViaWorker(appliedDataset, before.fileName);
      setHistory((h) => [...h, { loaded: before, passCount }]);
      setLoaded(next);
      setApproved(new Set());
      setCustomFixes([]);
      setPassCount(pass);
      setLastPass({ cells, rows });
      {
        const titleOf = new Map(allSuggestions.map((s) => [s.op.id, s.title.replace(/[“”]/g, '"')]));
        const cols = before.dataset.columns;
        const entries: string[][] = result.applied.cellChanges.map((c) => [
          String(pass),
          String(c.rowIndex + 2), // 1-based + header row, matches the outliers log
          cols[c.colIndex] ?? "",
          c.before,
          c.after,
          titleOf.get(c.fixId) ?? "",
        ]);
        for (const rr of result.applied.removedRows) {
          entries.push([
            String(pass),
            String(rr.rowIndex + 2),
            "(whole row)",
            rr.values.filter((v) => v.trim() !== "").slice(0, 4).join(" · "),
            "",
            `removed: ${rr.reason}`,
          ]);
        }
        setChangeLog((log) => [...log, ...entries].slice(0, CHANGE_LOG_CAP));
      }
      pushTrail(
        `Pass ${pass}: cleaning`,
        before,
        next,
        `${cells.toLocaleString()} ${cells === 1 ? "cell" : "cells"} changed${
          rows > 0 ? `, ${rows.toLocaleString()} ${rows === 1 ? "row" : "rows"} removed` : ""
        }`,
      );
      setLastPassReview({ pass, groups });
      track("pass_applied", {
        pass,
        scoreBefore: before.scorecard.score,
        scoreAfter: next.scorecard.score,
        cells,
        rows,
      });
      // Prominent, self-dismissing confirmation so it is unmistakable that the
      // approved fixes were just written into the file (the small pass-note was
      // easy to miss). Cleared by an effect after a few seconds.
      setCommitToast(
        `Pass ${pass} applied: ${cells.toLocaleString()} ${cells === 1 ? "cell" : "cells"} cleaned` +
          (rows > 0 ? `, ${rows.toLocaleString()} ${rows === 1 ? "row" : "rows"} removed` : "") +
          `. Score ${before.scorecard.score} → ${next.scorecard.score}.`,
      );
      // Bring the scorecard's before -> after moment into view; the user is
      // usually mid-page next to the Apply button when the pass lands.
      window.scrollTo({ top: 0, behavior: "smooth" });
      setSteps((s) => [
        ...s,
        {
          kind: "clean",
          ops: allSuggestions
            .filter((sg) => approved.has(sg.op.id))
            .map((sg) => ({
              type: sg.op.type,
              column: sg.op.columnIndex == null ? null : before.dataset.columns[sg.op.columnIndex],
              params: sg.op.params,
            })),
        },
      ]);
      track("clean_pass", { cells, rows });
    } finally {
      setRecomputing(false);
    }
  }

  // Combine two or more source columns into a new derived column (e.g. First
  // Name + Last Name -> Full Name). The new column is appended and can then be
  // cleaned and mapped like any other. Undoable.
  function combineColumns(indices: number[], sep: string, name: string) {
    if (!loaded || indices.length < 2) return;
    const columns = [...loaded.dataset.columns, name];
    const rows = loaded.dataset.rows.map((r) => {
      const combined = indices
        .map((i) => (r[i] ?? "").trim())
        .filter((v) => v !== "")
        .join(sep);
      return [...r, combined];
    });
    void commitMutation({ columns, rows }, `Combined into “${name}”`, "+1 column", {
      kind: "combine",
      columns: indices.map((i) => loaded.dataset.columns[i]),
      sep,
      name,
    });
  }

  // Split one column into several by a delimiter (e.g. Full Name -> First Name,
  // Last Name). The last new column captures any remainder, so nothing is lost.
  // The new columns are appended and can be cleaned and mapped. Undoable.
  function splitColumn(sourceIndex: number, delimiter: string, names: string[]) {
    if (!loaded || names.length < 2) return;
    const n = names.length;
    const columns = [...loaded.dataset.columns, ...names];
    const rows = loaded.dataset.rows.map((r) => {
      const v = (r[sourceIndex] ?? "").trim().replace(/\s+/g, " ");
      const parts = v === "" ? [] : v.split(delimiter).map((p) => p.trim());
      const out: string[] = [];
      for (let k = 0; k < n; k++) {
        out.push(k < n - 1 ? (parts[k] ?? "") : parts.slice(n - 1).join(delimiter).trim());
      }
      return [...r, ...out];
    });
    void commitMutation(
      { columns, rows },
      `Split “${loaded.dataset.columns[sourceIndex] ?? ""}”`,
      `+${names.length} columns`,
      { kind: "split", column: loaded.dataset.columns[sourceIndex] ?? "", delimiter, names },
    );
  }

  // Lookup / join: enrich the working file with columns from a second file,
  // matched on a column. Appended + undoable.
  function joinFromFile(
    right: Dataset,
    leftKey: number,
    rightKey: number,
    bringCols: number[],
    caseInsensitive: boolean,
  ) {
    if (!loaded) return;
    const res = joinDatasets(loaded.dataset, right, leftKey, rightKey, bringCols, { caseInsensitive });
    void commitMutation(
      res.dataset,
      "Lookup join",
      `+${bringCols.length} ${bringCols.length === 1 ? "column" : "columns"}, ${res.matched.toLocaleString()} matched`,
      { kind: "unsupported", label: "lookup join (needs the second file)" },
    );
  }

  // Lead scoring: append a Lead Score + Score reasons column from a persona's
  // rules. Undoable, logged to the audit trail.
  function applyScoringPass(rules: ScoreRule[]) {
    if (!loaded || rules.length === 0) return;
    const res = applyScoring(loaded.dataset, rules, undefined, undefined, Date.now());
    void commitMutation(
      res.dataset,
      "Scored leads",
      `${rules.length} ${rules.length === 1 ? "rule" : "rules"}, +2 columns (Lead Score, reasons)`,
      { kind: "score", rules },
    );
  }

  // Extract leads whose Lead Score falls in a range (keeps the rest out).
  function extractScoreRange(colIndex: number, min: number | null, max: number | null) {
    if (!loaded) return;
    const res = filterNumericRange(loaded.dataset, colIndex, min, max);
    if (res.removed === 0) return;
    void commitMutation(
      res.dataset,
      "Extracted by score",
      `kept ${res.kept.toLocaleString()}, removed ${res.removed.toLocaleString()}`,
      { kind: "extract", column: loaded.dataset.columns[colIndex] ?? "", min, max },
    );
  }

  // Fuzzy / golden-record dedupe with survivorship (and any per-field picks
  // from the merge review).
  function dedupeFuzzy(opts: DedupeOptions) {
    if (!loaded) return;
    const res = fuzzyDedupe(loaded.dataset, opts);
    if (res.removed === 0) return;
    void commitMutation(
      res.dataset,
      "Fuzzy dedupe",
      `${res.groups.toLocaleString()} ${res.groups === 1 ? "group" : "groups"} merged, ${res.removed.toLocaleString()} rows removed`,
      {
        kind: "dedupe",
        column: loaded.dataset.columns[opts.keyIndex] ?? "",
        mode: opts.mode,
        survivor: opts.survivor,
        recencyColumn:
          opts.recencyIndex != null ? loaded.dataset.columns[opts.recencyIndex] : undefined,
        mergeFields: opts.mergeFields,
      },
    );
  }

  // Headers: trim/collapse whitespace, name blank ones, suffix duplicates.
  function tidyHeadersAction() {
    if (!loaded) return;
    const res = tidyHeaders(loaded.dataset);
    if (res.changes.length === 0) return;
    void commitMutation(
      res.dataset,
      "Tidied column headers",
      `${res.changes.length} ${res.changes.length === 1 ? "header" : "headers"} renamed`,
      { kind: "tidy_headers" },
    );
  }

  // Add a constant column (tag every row, e.g. Lead Source = an event name).
  function addConstant(name: string, value: string) {
    if (!loaded || name.trim() === "") return;
    const res = addConstantColumn(loaded.dataset, name.trim(), value);
    void commitMutation(
      res.dataset,
      `Added column “${name.trim()}”`,
      `+1 column, every row set to “${value}”`,
      { kind: "constant", name: name.trim(), value },
    );
  }

  // Value mapping, filter, append: structural reshapes, all undoable.
  function mapValues(colIndex: number, mapping: Record<string, string>) {
    if (!loaded) return;
    const res = applyValueMap(loaded.dataset, colIndex, mapping);
    if (res.changed === 0) return;
    void commitMutation(
      res.dataset,
      `Mapped values in “${loaded.dataset.columns[colIndex] ?? ""}”`,
      `${res.changed.toLocaleString()} ${res.changed === 1 ? "cell" : "cells"} changed`,
      { kind: "value_map", column: loaded.dataset.columns[colIndex] ?? "", mapping },
    );
  }

  function filterDataset(
    colIndex: number,
    op: FilterOp,
    value: string,
    caseInsensitive: boolean,
    mode: "keep" | "drop",
  ) {
    if (!loaded) return;
    const res = filterRows(loaded.dataset, colIndex, op, value, { caseInsensitive }, mode);
    if (res.removed === 0) return;
    void commitMutation(
      res.dataset,
      "Filtered rows",
      `${res.removed.toLocaleString()} ${res.removed === 1 ? "row" : "rows"} removed`,
      { kind: "filter", column: loaded.dataset.columns[colIndex] ?? "", op, value, ci: caseInsensitive, mode },
    );
  }

  function appendFromFile(extra: Dataset) {
    if (!loaded) return;
    const res = appendDataset(loaded.dataset, extra);
    if (res.added === 0) return;
    void commitMutation(res.dataset, "Appended file", `+${res.added.toLocaleString()} rows`, {
      kind: "unsupported",
      label: "append file (needs the second file)",
    });
  }

  // Replay a saved pipeline on the current file in one pass.
  function replaySavedPipeline(p: SavedPipeline) {
    if (!loaded || p.steps.length === 0) return;
    const res = replayPipeline(loaded.dataset, p.steps);
    track("pipeline_replayed", { steps: p.steps.length, applied: res.applied });
    void commitMutation(
      res.dataset,
      `Replayed “${p.name}”`,
      `${res.applied} ${res.applied === 1 ? "step" : "steps"} applied${
        res.skipped.length ? `, ${res.skipped.length} skipped (${res.skipped.join(", ")})` : ""
      }`,
      { kind: "unsupported", label: `replay ${p.name}` },
    );
  }

  // Revert the most recent committed pass, combine, split, join or reshape, restoring prior state.
  function undoPass() {
    if (history.length === 0) return;
    const snap = history[history.length - 1];
    setLoaded(snap.loaded);
    setPassCount(snap.passCount);
    setHistory(history.slice(0, -1));
    setApproved(new Set());
    setCustomFixes([]);
    setLastPass(null);
    setTrail((t) => t.slice(0, -1));
    setSteps((s) => s.slice(0, -1));
    setLastPassReview(null);
    // Drop the change-log entries of any pass that no longer exists.
    setChangeLog((log) => log.filter((e) => Number(e[0]) <= snap.passCount));
  }

  function reset() {
    setLoaded(null);
    setApproved(new Set());
    setCustomFixes([]);
    setPassCount(0);
    setLastPass(null);
    setHistory([]);
    setTrail([]);
    setSteps([]);
    setChangeLog([]);
    setLastPassReview(null);
    setError(null);
  }

  // Load a realistic but synthetic messy dataset so you can try Sift without
  // putting any real data through it.
  function loadSample() {
    const ds = generateSyntheticDataset();
    const ld = buildLoaded(ds, "sample-messy-data.csv");
    setLoaded(ld);
    loadedAtMs = Date.now();
    track("file_loaded", {
      source: "sample",
      rows: ds.rows.length,
      cols: ds.columns.length,
      bucket: rowBucket(ds.rows.length),
      issues: ld.suggestions.length,
      score: ld.scorecard.score,
    });
    setApproved(new Set());
    setCustomFixes([]);
    setPassCount(0);
    setLastPass(null);
    setHistory([]);
    setTrail([]);
    setSteps([]);
    setChangeLog([]);
    setLastPassReview(null);
    setError(null);
  }

  return (
    <div className="wrap">
      <header className="masthead">
        <div
          className="brand brand-link"
          role="button"
          tabIndex={0}
          aria-label="Sift home: start over with a new file"
          title="Back to the start"
          onClick={() => {
            reset();
            window.scrollTo({ top: 0 });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              reset();
              window.scrollTo({ top: 0 });
            }
          }}
        >
          <div>
            <h1><SiftMark height={26} /></h1>
            <p>Clean a messy file and get it ready to import.</p>
          </div>
        </div>
        <div className="masthead-right">
          <nav className="masthead-nav" aria-label="Main">
            <a href="/">Home</a>
            <a href="/docs/">Docs</a>
            <a href="/guides/">Guides</a>
            <a className="masthead-cta" href="/docs/#install">Add to Claude</a>
          </nav>
          <span className="privacy-pill"><span className="pp-dot" aria-hidden="true" />Private · in-browser · nothing uploaded</span>
        </div>
      </header>

      {(recomputing || scoring) && (
        <div className="recompute-pill" role="status" aria-live="polite">
          <span className="recompute-dot" aria-hidden="true" /> Recomputing…
        </div>
      )}

      {bigMode ? (
        <LargeFileMode
          initialFile={bigFile}
          onBack={() => {
            setBigMode(false);
            setBigFile(null);
          }}
        />
      ) : bigOffer ? (
        <BigFileOffer
          file={bigOffer}
          onLarge={() => {
            track("large_file_mode_opened", { from: "offer" });
            setBigFile(bigOffer);
            setBigOffer(null);
            setBigMode(true);
          }}
          onNormal={() => void handleFile(bigOffer, { skipBigOffer: true })}
          onCancel={() => setBigOffer(null)}
        />
      ) : pdfParsing ? (
        <PdfParsingState page={pdfParsing.page} total={pdfParsing.total} />
      ) : pdfPreview ? (
        <PdfPreview
          dataset={pdfPreview.dataset}
          meta={pdfPreview.meta}
          fileName={pdfPreview.fileName}
          rawLines={pdfPreview.rawLines}
          onConfirm={confirmPdf}
          onDiscard={discardPdf}
        />
      ) : loading ? (
        <LoadingState />
      ) : !loaded ? (
        <EmptyState
          dragging={dragging}
          setDragging={setDragging}
          onPick={() => inputRef.current?.click()}
          onFile={handleFile}
          onSample={loadSample}
          onBigMode={() => {
            track("large_file_mode_opened");
            setBigMode(true);
          }}
          error={error}
        />
      ) : (
        <Workspace
          loaded={loaded}
          suggestions={allSuggestions}
          approved={approved}
          toggle={toggle}
          setApproved={setApproved}
          reset={reset}
          result={result!}
          onAddDedupe={addDedupeByColumn}
          onCombine={combineColumns}
          onSplit={splitColumn}
          onJoin={joinFromFile}
          onAddConstant={addConstant}
          onScore={applyScoringPass}
          onExtractScore={extractScoreRange}
          onMapValues={mapValues}
          onFilter={filterDataset}
          onAppend={appendFromFile}
          onDedupeFuzzy={dedupeFuzzy}
          onTidyHeaders={tidyHeadersAction}
          onCommit={commitPass}
          onUndo={undoPass}
          canUndo={history.length > 0}
          passCount={passCount}
          lastPass={lastPass}
          trail={trail}
          steps={steps}
          onReplayPipeline={replaySavedPipeline}
          lastPassReview={lastPassReview}
          changeLog={changeLog}
          commitToast={commitToast}
          onDismissToast={() => setCommitToast(null)}
        />
      )}

      <input
        ref={inputRef}
        type="file"
        accept=".csv,.tsv,.xlsx,.xls,.pdf"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFile(f);
          e.target.value = "";
        }}
      />

      <FeedbackBox />

      <PrivacyBar />

      <nav className="footer-nav" aria-label="How-to guides">
        <p className="footer-nav-title">How to</p>
        <a href="/guide/">Use Sift: the full guide</a>
        <a href="/is-sift-gdpr-compliant/">Is Sift GDPR-compliant?</a>
        <a href="/excel-ruined-my-csv/">Fix a file Excel mangled</a>
        <a href="/remove-duplicates-csv/">Remove duplicates from a CSV</a>
        <a href="/hubspot-import-errors/">Fix HubSpot import errors</a>
        <a href="/dedupe-contacts-golden-record/">Dedupe into a golden record</a>
        <a href="/guides/">Browse all guides →</a>
      </nav>
      <p className="footnote">
        Free · deterministic, no AI · <a href="/proof/">your file never leaves this device</a>
      </p>
      <p className="footnote">
        Questions or a bug? Email <a href="mailto:hello@heyife.io">hello@heyife.io</a> or <a href="https://github.com/heyifebuilds/sift/issues" target="_blank" rel="noopener noreferrer">open an issue on GitHub</a>.
      </p>
      <p className="footnote">
        Built by <a href="https://www.linkedin.com/in/michael-ukaegbu/" target="_blank" rel="noopener noreferrer">Michael Ukaegbu</a> · <a href="https://heyife.io" target="_blank" rel="noopener noreferrer">heyife →</a>
      </p>
    </div>
  );
}

function FeedbackBox() {
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(() => {
    try {
      return localStorage.getItem("sift.feedback.sent") === "1";
    } catch {
      return false;
    }
  });

  async function submit() {
    const msg = message.trim();
    const mail = email.trim();
    if (!msg) {
      setError("Add a note so I know what to act on.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      setError("An email is required so I can follow up.");
      return;
    }
    setBusy(true);
    const res = await submitFeedback(msg, mail, "app");
    setBusy(false);
    if (!res.ok) {
      setError("Couldn't send that just now. Please try again.");
      return;
    }
    try {
      localStorage.setItem("sift.feedback.sent", "1");
    } catch {
      /* ignore */
    }
    setDone(true);
  }

  if (done) {
    return (
      <div className="feedback-box">
        <p className="feedback-thanks">
          Thanks, your note came through. I read every one.
        </p>
      </div>
    );
  }

  return (
    <div className="feedback-box feedback-box-open">
      <p className="section-title" style={{ margin: 0 }}>
        Feedback or a feature request?
      </p>
      <p className="feedback-intro">
        Tell me what is missing or broken. Only this note and your email are sent. Your spreadsheet
        data never leaves your browser.
      </p>
      <textarea
        className="feedback-textarea"
        rows={3}
        placeholder="What would make Sift better?"
        value={message}
        maxLength={5000}
        onChange={(e) => {
          setMessage(e.target.value);
          setError(null);
        }}
        aria-label="Your feedback or feature request"
      />
      <div className="feedback-row">
        <input
          className="vmap-to feedback-email"
          type="email"
          placeholder="you@work.com (required, so I can reply)"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          aria-label="Your email address (required)"
          aria-required={true}
          required
        />
        <button className="btn primary" onClick={submit} disabled={busy}>
          {busy ? "Sending…" : "Send"}
        </button>
      </div>
      <p className="feedback-note">
        Email is required so I can reply. It is never used for marketing.
      </p>
      {error && <div className="error" style={{ marginTop: 4 }}>{error}</div>}
    </div>
  );
}

function PipelinePanel({
  steps,
  onReplay,
}: {
  steps: PipelineStep[];
  onReplay: (p: SavedPipeline) => void;
}) {
  const [name, setName] = useState("");
  const [saved, setSaved] = useState<SavedPipeline[]>(() => listPipelines());
  const replayable = steps.filter((s) => s.kind !== "unsupported").length;

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Pipelines: save and replay your steps</p>
      <p className="mapper-intro">
        Save everything you did to this file as a named pipeline, then re-run it on next month's list
        in one click. Steps are matched by column name. Lookup / append need their own second file, so
        they're skipped on replay.
      </p>
      {saved.length > 0 && (
        <div className="persona-saved">
          <span className="persona-saved-label">Saved pipelines:</span>
          {saved.map((p) => (
            <span className="persona-chip" key={p.name}>
              <button className="persona-chip-load" onClick={() => onReplay(p)}>
                {p.name} ({p.steps.length})
              </button>
              <button
                className="persona-chip-x"
                aria-label={`Delete ${p.name}`}
                onClick={() => {
                  deletePipeline(p.name);
                  setSaved(listPipelines());
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="actions" style={{ marginTop: 12, flexWrap: "wrap" }}>
        <input
          className="vmap-to"
          style={{ minWidth: 200 }}
          placeholder="Name this pipeline (e.g. Event list prep)…"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="btn"
          disabled={steps.length === 0 || name.trim() === ""}
          onClick={() => {
            savePipeline({ name: name.trim(), steps });
            track("asset_saved", { kind: "pipeline", size: steps.length });
            setSaved(listPipelines());
            setName("");
          }}
        >
          {replayable > 0
            ? `Save ${replayable}-step pipeline`
            : "Save pipeline"}
        </button>
      </div>
      {steps.length === 0 && (
        <p className="mapper-intro" style={{ marginTop: 8 }}>
          No steps yet. Clean, reshape or score this file and each action is recorded here, ready to
          save.
        </p>
      )}
    </div>
  );
}

function PrivacyBar() {
  const [priv, setPriv] = useState(isPrivateMode());
  const [cleared, setCleared] = useState(false);

  function toggle() {
    const next = !priv;
    setPrivateMode(next);
    setAnalyticsEnabled(!next); // private mode also opts out of analytics
    setPriv(next);
  }
  function clear() {
    clearAllSavedData();
    setCleared(true);
  }

  return (
    <div className="privacy-bar">
      <p className="section-title" style={{ margin: "0 0 10px" }}>
        Data &amp; privacy
      </p>
      <p className="privacy-statement">
        Your spreadsheet data never leaves your browser. Rows and cells are never uploaded or
        written to disk; only recipes and templates (column names and fix steps, never your data)
        are stored locally. Because your file never reaches us, Sift never becomes a processor of
        your data, which is what makes it <a href="/is-sift-gdpr-compliant/">GDPR-friendly by design</a>.
        We collect anonymous, cookieless product analytics (which features you use, never your data,
        no tracking cookie) to improve Sift. Private mode turns off both local storage and analytics.
      </p>
      <div className="privacy-controls">
        <label className="toggle">
          <input type="checkbox" checked={priv} onChange={toggle} />
          Private mode (store nothing on this device)
        </label>
        <button className="btn tiny" onClick={clear}>
          {cleared ? "Cleared" : "Clear saved recipes & templates"}
        </button>
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="loading-state">
      <div className="loading-bar">
        <span />
      </div>
      <p>Reading and profiling your file. Large files stay responsive, this runs off the main thread.</p>
    </div>
  );
}

function PdfParsingState({ page, total }: { page: number; total: number }) {
  return (
    <div className="loading-state">
      <div className="loading-bar">
        <span />
      </div>
      <p>
        Reading your PDF{total > 0 ? ` — page ${page} of ${total}` : ""}. It stays on your device;
        nothing is uploaded.
      </p>
    </div>
  );
}

const PATTERN_NOUNS: Record<string, string> = {
  Email: "emails",
  Phone: "phone numbers",
  Website: "websites",
  Postcode: "postcodes",
};
/** Flags grouped by reason, in the order each reason first appears. */
function groupFlags(flags: PdfMeta["flags"]): [string, PdfMeta["flags"]][] {
  const groups = new Map<string, PdfMeta["flags"]>();
  for (const f of flags) groups.set(f.reason, [...(groups.get(f.reason) ?? []), f]);
  return [...groups];
}
const patternNoun = (p: string) => PATTERN_NOUNS[p] ?? p.toLowerCase();
const listJoin = (xs: string[]) =>
  xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

// Preview step for PDF import. PDF table inference is sometimes wrong, so the
// user sanity-checks the reconstructed table (and any wrapped-cell merges)
// before it enters the cleaning pipeline. This builds trust in the feature.
function PdfPreview({
  dataset: built,
  meta,
  fileName,
  rawLines,
  onConfirm,
  onDiscard,
}: {
  dataset: Dataset;
  meta: PdfMeta;
  fileName: string;
  /** One line per row; offered when the rows were built from records. */
  rawLines?: Dataset;
  onConfirm: (chosen: Dataset) => void;
  onDiscard: () => void;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const dataset = showRaw && rawLines ? rawLines : built;
  const builtFromRecords = meta.mode === "records" || meta.mode === "patterns";
  const MAX_ROWS = 12;
  const shown = dataset.rows.slice(0, MAX_ROWS);
  const more = dataset.rows.length - shown.length;
  return (
    <div className="hero pdf-preview">
      <h2>Check the table we found</h2>
      <p>
        We reconstructed this table from <strong>{fileName}</strong>. PDFs have no real table
        structure, so give it a quick look before cleaning.
      </p>

      <div className="pdf-preview-summary">
        {dataset.rows.length} {dataset.rows.length === 1 ? "row" : "rows"} · {dataset.columns.length}{" "}
        {dataset.columns.length === 1 ? "column" : "columns"} · {meta.pages}{" "}
        {meta.pages === 1 ? "page" : "pages"}
        {meta.droppedHeaderRows > 0 ? ` · dropped ${meta.droppedHeaderRows} repeated header ${meta.droppedHeaderRows === 1 ? "row" : "rows"}` : ""}
      </div>

      {builtFromRecords && !showRaw && (
        <div className="error">
          {meta.mode === "records" && built.rows.length === 1
            ? `This PDF isn't a table, so we read its labelled fields (${meta.labels.join(", ")}) into one row.`
            : meta.mode === "records"
            ? `This PDF isn't a table, so we made one row per record from its repeated fields (${meta.labels.join(", ")}).`
            : `This PDF isn't a table, so we grouped its lines into records by their spacing${
                meta.patterns.length ? ` and pulled out ${listJoin(meta.patterns.map((p) => p.replace(/ \d+$/, "")).filter((p, i, a) => a.indexOf(p) === i).map(patternNoun))}` : ""
              }.`}{" "}
          Only labelled text and exact emails, phones, websites and postcodes are
          put in fields, copied as written. Check a few rows below.
          {rawLines && (
            <>
              {" "}
              <button className="btn" onClick={() => setShowRaw(true)}>
                Use the raw lines instead
              </button>
            </>
          )}
        </div>
      )}
      {!showRaw && meta.flags.length > 0 && (
        <details className="pdf-preview-more">
          <summary>
            {meta.flags.length} {meta.flags.length === 1 ? "line was" : "lines were"}{" "}
            {meta.mode === "table" ? "left out of the table or joined to another row" : "not put in a field"}.
            See which, and why.
          </summary>
          {groupFlags(meta.flags).map(([reason, flags]) => (
            <div key={reason}>
              <p>
                {reason} ({flags.length})
              </p>
              <ul>
                {flags.map((f, i) => (
                  <li key={i}>
                    Page {f.page}: "{f.text}"
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </details>
      )}
      {builtFromRecords && showRaw && (
        <div className="error">
          Showing the raw text, one line per row.{" "}
          <button className="btn" onClick={() => setShowRaw(false)}>
            Use the extracted table
          </button>
        </div>
      )}
      {meta.fallbackSingleColumn && (
        <div className="error">
          We couldn't find a table in this PDF, so we imported it as a single column of lines. Clean
          it, or discard and try a CSV or Excel export instead.
        </div>
      )}
      {meta.wrappedMerges > 0 && (
        <div className="error">
          Merged {meta.wrappedMerges} wrapped {meta.wrappedMerges === 1 ? "line" : "lines"} back into
          the row above. Check those rows look right below.
        </div>
      )}
      {!meta.headerDetected && !meta.fallbackSingleColumn && (
        <div className="error">
          We couldn't tell which row was the header, so columns are named Column 1, 2, 3. You can
          rename them after cleaning.
        </div>
      )}

      <div className="pdf-preview-table-wrap">
        <table className="pdf-preview-table">
          <thead>
            <tr>
              {dataset.columns.map((c, i) => (
                <th key={i}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, r) => (
              <tr key={r}>
                {dataset.columns.map((_, c) => (
                  <td key={c}>{row[c] ?? ""}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more > 0 && (
        <p className="pdf-preview-more">
          + {more} more {more === 1 ? "row" : "rows"}
        </p>
      )}

      <div className="pdf-preview-actions">
        <button className="btn primary" onClick={() => onConfirm(dataset)}>
          Looks right — clean it
        </button>
        <button className="btn" onClick={onDiscard}>
          Discard
        </button>
      </div>
    </div>
  );
}

function BigFileOffer({
  file,
  onLarge,
  onNormal,
  onCancel,
}: {
  file: File;
  onLarge: () => void;
  onNormal: () => void;
  onCancel: () => void;
}) {
  const mb = (file.size / 1024 / 1024).toFixed(0);
  return (
    <div className="hero big-offer" role="dialog" aria-labelledby="big-offer-title">
      <h2 id="big-offer-title">That's a big file<span className="dot">.</span></h2>
      <p>
        <b>{file.name}</b> is {mb}MB. The full audit reads every cell in your browser and can take a
        minute or more at this size, with the page slow while it runs.
      </p>
      <p>
        Large file mode profiles it in seconds and applies the common cleans (trim, blanks, phones,
        empty rows, duplicates). The full audit has every fix, the CRM mapping and the readiness
        check.
      </p>
      <div className="big-offer-actions">
        <button className="btn primary" onClick={onLarge}>
          Use Large file mode
        </button>
        <button className="btn" onClick={onNormal}>
          Run the full audit anyway
        </button>
        <button className="link-btn" onClick={onCancel}>
          Choose another file
        </button>
      </div>
    </div>
  );
}

function EmptyState({
  dragging,
  setDragging,
  onPick,
  onFile,
  onSample,
  onBigMode,
  error,
}: {
  dragging: boolean;
  setDragging: (v: boolean) => void;
  onPick: () => void;
  onFile: (f: File) => void;
  onSample: () => void;
  onBigMode: () => void;
  error: string | null;
}) {
  return (
    <div className="hero">
      <h2>Messy file?<br />Diagnose it and fix it <span className="nowrap">in seconds<span className="dot">.</span></span></h2>
      <p>
        Drop a CSV, Excel, or PDF. Sift audits it free, shows every problem, and fixes only what
        you approve. Nothing ever leaves your browser.{" "}
        <a href="/is-sift-gdpr-compliant/">GDPR-friendly by design</a>.
      </p>
      <div
        className={`dropzone${dragging ? " drag" : ""}`}
        role="button"
        tabIndex={0}
        aria-label="Drop a CSV, Excel, or PDF file here, or activate to browse"
        onClick={onPick}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onPick();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onFile(f);
        }}
      >
        <div className="icon" aria-hidden="true">📥</div>
        <strong>Drop a CSV, Excel, or PDF file here</strong>
        <span>or click to browse · .csv .tsv .xlsx .pdf · up to 150MB · stays on your device</span>
      </div>

      <CleanDemo />

      <p className="sample-line">
        New here? Try it with{" "}
        <button
          className="link-btn"
          onClick={onSample}
          title="Loads a built-in messy dataset so you can see how Sift works. None of your data."
        >
          example data
        </button>{" "}
        (a built-in messy dataset, nothing of yours).
      </p>
      <p className="sample-line" style={{ marginTop: 8 }}>
        File over 150MB, or hundreds of thousands of rows?{" "}
        <button className="link-btn" onClick={onBigMode}>
          Use Large file mode
        </button>
        .
      </p>

      <ol className="steps">
        <li>
          <span className="step-n">1</span>
          Drop a CSV, Excel, or PDF file. It is read in your browser, never uploaded.
        </li>
        <li>
          <span className="step-n">2</span>
          Review the audit and approve the fixes you want, one at a time.
        </li>
        <li>
          <span className="step-n">3</span>
          Map to your target, confirm it is import-ready, and download.
        </li>
      </ol>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

function Workspace({
  loaded,
  suggestions,
  approved,
  toggle,
  setApproved,
  reset,
  result,
  onAddDedupe,
  onCombine,
  onSplit,
  onJoin,
  onAddConstant,
  onScore,
  onExtractScore,
  onMapValues,
  onFilter,
  onAppend,
  onDedupeFuzzy,
  onTidyHeaders,
  onCommit,
  onUndo,
  canUndo,
  passCount,
  lastPass,
  trail,
  steps,
  onReplayPipeline,
  lastPassReview,
  changeLog,
  commitToast,
  onDismissToast,
}: {
  loaded: Loaded;
  suggestions: FixSuggestion[];
  approved: Set<string>;
  toggle: (id: string) => void;
  setApproved: React.Dispatch<React.SetStateAction<Set<string>>>;
  reset: () => void;
  result: { applied: ReturnType<typeof applyOps>; afterScore: Scorecard };
  onAddDedupe: (colIndex: number) => "added" | "none" | "exists";
  onCombine: (indices: number[], sep: string, name: string) => void;
  onSplit: (sourceIndex: number, delimiter: string, names: string[]) => void;
  onJoin: (
    right: Dataset,
    leftKey: number,
    rightKey: number,
    bringCols: number[],
    caseInsensitive: boolean,
  ) => void;
  onAddConstant: (name: string, value: string) => void;
  onScore: (rules: ScoreRule[]) => void;
  onExtractScore: (colIndex: number, min: number | null, max: number | null) => void;
  onMapValues: (colIndex: number, mapping: Record<string, string>) => void;
  onFilter: (
    colIndex: number,
    op: FilterOp,
    value: string,
    caseInsensitive: boolean,
    mode: "keep" | "drop",
  ) => void;
  onAppend: (extra: Dataset) => void;
  onDedupeFuzzy: (opts: DedupeOptions) => void;
  onTidyHeaders: () => void;
  onCommit: () => void;
  onUndo: () => void;
  canUndo: boolean;
  passCount: number;
  lastPass: { cells: number; rows: number } | null;
  trail: TrailEntry[];
  steps: PipelineStep[];
  onReplayPipeline: (p: SavedPipeline) => void;
  lastPassReview: { pass: number; groups: ChangeGroup[] } | null;
  changeLog: string[][];
  commitToast: string | null;
  onDismissToast: () => void;
}) {
  const { scorecard, profiles, fileName } = loaded;
  const { applied, afterScore } = result;
  const changedCells = applied.cellChanges.length;
  const removedRows = applied.removedRows.length;
  const liveScore = approved.size > 0 ? afterScore.score : scorecard.score;
  // "Approve all" covers the safe fixes only. Opt-in fixes (nicknames, +1
  // unification) change data on an assumption, so they need an individual tick.
  const safeSuggestions = suggestions.filter((s) => !s.optIn);
  const allApproved =
    safeSuggestions.length > 0 && safeSuggestions.every((s) => approved.has(s.op.id));
  // Values no automatic fix can repair, so the scorecard can say so instead of
  // contradicting the outliers log with "0 issues".
  const reviewCount = useMemo(
    () => findOutliers(loaded.dataset, loaded.profiles).length,
    [loaded],
  );

  // Mapping state lives here (not inside TemplateMapper) so a recipe can capture
  // and replay the column mapping alongside the cleaning fixes.
  const [targetColumns, setTargetColumns] = useState<string[] | null>(null);
  const [overrides, setOverrides] = useState<Map<number, number | null>>(new Map());
  // The full target template (with data, when provided) so we can learn its
  // schema for the import-readiness check.
  const [targetData, setTargetData] = useState<Dataset | null>(null);

  const cleanedColumns = applied.dataset.columns;
  const autoMapped = useMemo<ColumnMapping[]>(
    () => (targetColumns ? autoMap(cleanedColumns, targetColumns) : []),
    [cleanedColumns, targetColumns],
  );
  const sourceForTarget = useMemo(
    () =>
      autoMapped.map((m) =>
        overrides.has(m.targetIndex) ? overrides.get(m.targetIndex)! : m.sourceIndex,
      ),
    [autoMapped, overrides],
  );

  // The current mapping captured by name, for saving into a recipe.
  const currentMapping = targetColumns
    ? {
        targetColumns,
        sources: sourceForTarget.map((idx) => (idx == null ? null : cleanedColumns[idx] ?? null)),
      }
    : null;

  // Import readiness: learn the target's schema, then check the mapped data.
  const fromData = targetData != null && targetData.rows.length > 0;
  const targetSchema = useMemo(
    () => (targetColumns ? buildTargetSchema(targetData, targetColumns) : []),
    [targetColumns, targetData],
  );
  const readiness = useMemo(
    () =>
      targetColumns ? checkReadiness(applied.dataset, targetSchema, sourceForTarget, fromData) : null,
    [applied.dataset, targetSchema, sourceForTarget, targetColumns, fromData],
  );

  function applyRecipeMapping(mapping: { targetColumns: string[]; sources: (string | null)[] } | null) {
    if (!mapping) return;
    const resolved = resolveRecipeMapping(mapping, cleanedColumns);
    setTargetColumns(resolved.targetColumns);
    setOverrides(resolved.overrides);
  }

  const [tab, setTab] = useState<
    "audit" | "clean" | "reshape" | "score" | "match" | "export"
  >("audit");
  // Whether a download happened for this file: gates the one-time
  // "did this save you time?" pulse in the Export tab.
  const [exportedThisFile, setExportedThisFile] = useState(false);
  const TABS = [
    ["audit", "Audit", "See what's wrong: hygiene score, column profile, outliers"],
    ["clean", "Clean", "Approve deterministic fixes with a before/after diff"],
    ["reshape", "Reshape", "Combine, split, join, filter, dedupe, tidy headers"],
    ["score", "Score", "Qualify leads with a persona and a transparent score"],
    ["match", "Match & check", "Map to a CRM or any template and check it will import"],
    ["export", "Export", "Preview and download the cleaned file, accounts, or change log"],
  ] as const;

  return (
    <>
      {commitToast && (
        <div className="commit-toast" role="status" onClick={onDismissToast}>
          <span aria-hidden="true">✓</span>
          <span>{commitToast}</span>
        </div>
      )}
      {loaded.note && (
        <div className="next-step" role="status" style={{ marginTop: 0, marginBottom: 12 }}>
          {loaded.note}
        </div>
      )}
      <div className="diff-bar" style={{ marginTop: 0, marginBottom: 18 }}>
        <div className="diff-summary">
          <b>{fileName}</b> · {scorecard.rows.toLocaleString()} rows × {scorecard.columns} columns
          {passCount > 0 && (
            <span className="chip">
              {passCount} {passCount === 1 ? "pass" : "passes"} applied
            </span>
          )}
          {readiness && (
            <span
              className={`chip readiness-chip ${
                readiness.ready ? (readiness.warnings === 0 ? "ok" : "warn") : "block"
              }`}
            >
              {readiness.ready
                ? readiness.warnings === 0
                  ? "import ready"
                  : `${readiness.warnings} import warning${readiness.warnings === 1 ? "" : "s"}`
                : `${readiness.blockers} import blocker${readiness.blockers === 1 ? "" : "s"}`}
            </span>
          )}
        </div>
        <div className="actions">
          {canUndo && (
            <button className="btn" onClick={onUndo}>
              ↩ Undo
            </button>
          )}
          <button className="btn" onClick={reset}>
            ← Start over
          </button>
        </div>
      </div>

      {lastPass && (
        <p className="pass-note">
          Pass {passCount} applied: <b>{lastPass.cells.toLocaleString()}</b>{" "}
          {lastPass.cells === 1 ? "cell" : "cells"} changed
          {lastPass.rows > 0 && (
            <>
              , <b>{lastPass.rows.toLocaleString()}</b> {lastPass.rows === 1 ? "row" : "rows"} removed
            </>
          )}
          . Now auditing the result below.
        </p>
      )}

      <div className="panel panel-pad">
        <Scorecard
          before={scorecard}
          liveScore={liveScore}
          dirty={approved.size > 0}
          reviewCount={reviewCount}
          fixedSoFar={changeLog.length}
          fixable={suggestions
            .filter((s) => !approved.has(s.op.id))
            .reduce((n, s) => n + s.affected, 0)}
        />
      </div>

      <AuditTrail trail={trail} />

      <nav className="tabs" role="tablist" aria-label="Workflow steps">
        {TABS.map(([id, label, hint]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            aria-label={`${label}: ${hint}`}
            className={`tab${tab === id ? " on" : ""}`}
            onClick={() => {
              setTab(id);
              track("tab_visited", { tab: id });
            }}
          >
            {label}
            {id === "export" && reviewCount > 0 && (
              <span className="tab-badge">{reviewCount}</span>
            )}
            {/* Visible hover/focus tooltip (a native title is too slow and
                easy to miss). Shows on pointer hover and keyboard focus. */}
            <span className="tab-tip" role="tooltip">
              {hint}
            </span>
          </button>
        ))}
      </nav>

      {tab === "audit" && (
        <>
          <AuditSummary
            scorecard={scorecard}
            profiles={profiles}
            suggestions={suggestions}
            dataset={loaded.dataset}
            fileName={fileName}
          />
          <div className="panel panel-pad" style={{ marginTop: 18 }}>
            <div className="panel-head">
              <p className="section-title" style={{ margin: 0 }}>Column profile</p>
              <button className="btn tiny" onClick={() => downloadProfileCsv(profiles, fileName)}>
                Export CSV
              </button>
            </div>
            {profiles.map((p) => (
              <ColumnRow key={p.index} p={p} />
            ))}
          </div>
          <OutliersPanel dataset={loaded.dataset} profiles={loaded.profiles} fileName={fileName} />
          <PipelinePanel steps={steps} onReplay={onReplayPipeline} />
        </>
      )}

      {tab === "clean" && (
        <>
          <div className="panel panel-pad">
            <div className="panel-head">
              <p className="section-title" style={{ margin: 0 }}>Suggested fixes, approve each</p>
              {suggestions.length > 0 && (
                <button
                  className="btn"
                  title="Approves every fix except opt-in ones, which need an individual tick"
                  onClick={() =>
                    setApproved(
                      allApproved ? new Set() : new Set(safeSuggestions.map((s) => s.op.id)),
                    )
                  }
                >
                  {allApproved ? "Clear all" : "Approve safe fixes"}
                </button>
              )}
            </div>
            {suggestions.length === 0 ? (
              <div className="empty-note">
                {reviewCount > 0
                  ? `No automatic fixes left. ${reviewCount.toLocaleString()} ${
                      reviewCount === 1 ? "value" : "values"
                    } still ${reviewCount === 1 ? "needs" : "need"} a manual look (see the outliers log).`
                  : "No issues detected. This file is already tidy."}
              </div>
            ) : (
              groupSuggestions(suggestions, loaded.dataset.columns).map((g) => (
                <div key={g.label}>
                  <p className="fix-col-head">{g.label}</p>
                  {g.items.map((s) => (
                    <FixCard key={s.op.id} s={s} on={approved.has(s.op.id)} toggle={toggle} />
                  ))}
                </div>
              ))
            )}
            {suggestions.some((s) => s.optIn) && (
              <p className="custom-dedupe-note" style={{ marginTop: 10 }}>
                Fixes marked opt-in change data on an assumption, so Approve safe fixes skips them.
                Tick them individually after reviewing their diff.
              </p>
            )}
            {passCount > 0 && safeSuggestions.length === 0 && (
              <div className="next-step">
                Cleaning is done: nothing safe is left to fix.{" "}
                <button className="btn tiny" onClick={() => setTab("match")}>
                  Next: match &amp; check →
                </button>{" "}
                <button className="btn tiny" onClick={() => setTab("export")}>
                  or export →
                </button>
              </div>
            )}
            <CustomDedupe columns={loaded.dataset.columns} onAdd={onAddDedupe} />
          </div>

          <div className="diff-bar" id="clean-apply-bar">
            <div className="diff-summary">
              {approved.size === 0 ? (
                <>Approve fixes to preview the changes.</>
              ) : (
                <>
                  <b>{changedCells.toLocaleString()}</b> cells changed
                  {removedRows > 0 && (
                    <>
                      , <b>{removedRows.toLocaleString()}</b> rows removed
                    </>
                  )}
                  <span className="apply-hint">
                    {" "}
                    · previewed below, not yet written to the file
                  </span>
                </>
              )}
            </div>
            {approved.size > 0 && (
              <button
                className="btn primary"
                onClick={onCommit}
                title="Write these approved fixes into the working file and re-audit the result"
              >
                Apply {changedCells.toLocaleString()}{" "}
                {changedCells === 1 ? "change" : "changes"} →
              </button>
            )}
          </div>
          {approved.size > 0 && (
            <p className="apply-hint" style={{ margin: "0 0 12px" }}>
              Approving a fix only <em>previews</em> it. Nothing changes your file until you click
              Apply, which writes the approved fixes in and lets you keep cleaning the result.
            </p>
          )}
          {approved.size > 0 && (
            <ChangeReview
              loaded={loaded}
              approved={suggestions.filter((s) => approved.has(s.op.id))}
            />
          )}
          {approved.size === 0 && lastPassReview && (
            <LastPassReview pass={lastPassReview.pass} groups={lastPassReview.groups} />
          )}

          <RecipesPanel
            approvedSuggestions={suggestions.filter((s) => approved.has(s.op.id))}
            allSuggestions={suggestions}
            columns={loaded.dataset.columns}
            setApproved={setApproved}
            currentMapping={currentMapping}
            onApplyMapping={applyRecipeMapping}
          />
        </>
      )}

      {tab === "reshape" && (
        <>
          <TidyHeadersPanel dataset={loaded.dataset} onTidy={onTidyHeaders} />
          <CombineColumns
            columns={loaded.dataset.columns}
            sampleRow={loaded.dataset.rows[0] ?? []}
            onCombine={onCombine}
          />
          <SplitColumn
            columns={loaded.dataset.columns}
            sampleRow={loaded.dataset.rows[0] ?? []}
            onSplit={onSplit}
          />
          <LookupJoin dataset={loaded.dataset} onJoin={onJoin} />
          <ConstantColumn onAdd={onAddConstant} />
          <ValueMap dataset={loaded.dataset} onMapValues={onMapValues} />
          <FilterRows dataset={loaded.dataset} onFilter={onFilter} />
          <FuzzyDedupe dataset={loaded.dataset} onDedupe={onDedupeFuzzy} />
          <AppendFile onAppend={onAppend} />
        </>
      )}

      {tab === "score" && (
        <ScorePanel
          dataset={loaded.dataset}
          onScore={onScore}
          onExtractScore={onExtractScore}
        />
      )}

      {tab === "match" && readiness?.ready && (
        <div className="next-step" style={{ marginTop: 18 }}>
          {readiness.warnings === 0
            ? "Mapping checks out: this file is import ready."
            : `No blockers, but ${readiness.warnings} ${readiness.warnings === 1 ? "warning" : "warnings"} below could make rows fail or duplicate. Look at ${readiness.warnings === 1 ? "it" : "them"} before you import.`}{" "}
          <button className="btn tiny" onClick={() => setTab("export")}>
            Next: export →
          </button>
        </div>
      )}
      {tab === "match" && (
        <TemplateMapper
          cleaned={applied.dataset}
          sourceProfiles={loaded.profiles}
          fileName={fileName}
          targetColumns={targetColumns}
          setTargetColumns={setTargetColumns}
          setTargetData={setTargetData}
          setOverrides={setOverrides}
          autoMapped={autoMapped}
          sourceForTarget={sourceForTarget}
          readiness={readiness}
          onMapValues={onMapValues}
        />
      )}

      {tab === "export" && (
        <>
          <div className="panel panel-pad">
            <p className="section-title">Download your cleaned file</p>
            <p className="diff-summary" style={{ margin: "0 0 14px" }}>
              {approved.size === 0 ? (
                passCount > 0
                  ? "Every applied pass is already in the working file, so the download below includes all of it. Approve more fixes in the Clean tab if anything is left."
                  : "No fixes approved yet. You can download as-is, or approve fixes in the Clean tab first."
              ) : (
                <>
                  <b>{changedCells.toLocaleString()}</b> cells changed
                  {removedRows > 0 && (
                    <>
                      , <b>{removedRows.toLocaleString()}</b> rows removed
                    </>
                  )}
                  .
                </>
              )}
            </p>
            <div className="actions">
              <button
                className="btn"
                onClick={() => {
                  track("exported", {
                    kind: "csv",
                    approved: approved.size,
                    review: reviewCount,
                    seconds: loadedAtMs ? Math.round((Date.now() - loadedAtMs) / 1000) : -1,
                  });
                  downloadCsv(applied.dataset, fileName);
                  setExportedThisFile(true);
                }}
              >
                Download CSV
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  track("exported", {
                    kind: "xlsx",
                    approved: approved.size,
                    review: reviewCount,
                    seconds: loadedAtMs ? Math.round((Date.now() - loadedAtMs) / 1000) : -1,
                  });
                  downloadXlsx(applied.dataset, fileName);
                  setExportedThisFile(true);
                }}
              >
                Download .xlsx
              </button>
              {changeLog.length > 0 && (
                <button
                  className="btn"
                  title="A cell-level audit record of every committed pass: row, column, before, after, and which fix did it"
                  onClick={() => {
                    track("exported", { kind: "changelog" });
                    downloadCsvNamed(
                      {
                        columns: ["Pass", "Row", "Column", "Before", "After", "Fix"],
                        // Our own audit file, not the person's data: escape formulas.
                        rows: safeRows(changeLog),
                      },
                      fileName.replace(/\.[^.]+$/, "") + "-changelog.csv",
                    );
                  }}
                >
                  Download change log ({changeLog.length.toLocaleString()})
                </button>
              )}
            </div>
          </div>
          <ExportPulse fired={exportedThisFile} />
          <ExportReview dataset={applied.dataset} fileName={fileName} />
          <TablePeek
            dataset={applied.dataset}
            changed={changedFinalCells(
              loaded.dataset,
              applied,
              suggestions.filter((s) => approved.has(s.op.id)),
            )}
          />
          <AccountsPanel dataset={applied.dataset} fileName={fileName} />
        </>
      )}

      {/* Floating action bar: the moment fixes are approved, an unmissable
          bottom-pinned prompt to apply them, visible from any tab and any
          scroll position. Solves "I didn't notice the Apply button." */}
      {approved.size > 0 && (
        <div className="apply-fab" role="region" aria-label="Pending changes">
          <div className="apply-fab-text">
            <b>
              {changedCells.toLocaleString()} {changedCells === 1 ? "change" : "changes"}
            </b>{" "}
            approved, not applied yet
          </div>
          <button
            className="apply-fab-review"
            onClick={() => {
              setTab("clean");
              // let the Clean tab render, then bring the preview into view
              setTimeout(
                () => document.getElementById("clean-apply-bar")?.scrollIntoView({ behavior: "smooth", block: "center" }),
                140,
              );
            }}
          >
            Review
          </button>
          <button className="btn primary apply-fab-btn" onClick={onCommit}>
            Apply {changedCells.toLocaleString()} {changedCells === 1 ? "change" : "changes"} →
          </button>
        </div>
      )}
    </>
  );
}

function AuditSummary({
  scorecard,
  profiles,
  suggestions,
  dataset,
  fileName,
}: {
  scorecard: Scorecard;
  profiles: ColumnProfile[];
  suggestions: FixSuggestion[];
  dataset: Dataset;
  fileName: string;
}) {
  const { text, outliers } = useMemo(() => {
    const o = findOutliers(dataset, profiles);
    return { text: buildAuditSummary(scorecard, profiles, suggestions, o.length), outliers: o };
  }, [scorecard, profiles, suggestions, dataset]);

  function exportReport() {
    downloadHygieneReport({
      fileName,
      generatedAt: new Date().toLocaleString(),
      scorecard,
      summary: text,
      profiles,
      outliers,
      suggestions,
    });
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <p className="section-title" style={{ margin: 0 }}>Audit summary</p>
        <button className="btn tiny" onClick={exportReport}>
          Download hygiene report
        </button>
      </div>
      <p className="audit-text">{text}</p>
    </div>
  );
}

// One-time, one-line pulse after a successful export: the moment of highest
// goodwill. A yes/no is tracked as a count; either answer points at the
// feedback box. Never nags: answering (or dismissing) sets a flag.
function ExportPulse({ fired }: { fired: boolean }) {
  const [answered, setAnswered] = useState<null | boolean>(null);
  const [hidden] = useState(
    () => typeof localStorage !== "undefined" && localStorage.getItem("sift.exportPulse.done") === "1",
  );
  if (!fired || hidden) return null;

  function answer(useful: boolean) {
    track("export_feedback", { useful });
    setAnswered(useful);
    if (!isPrivateMode()) {
      try {
        localStorage.setItem("sift.exportPulse.done", "1");
      } catch {
        // storage full/blocked: fine, the in-memory state still hides it
      }
    }
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      {answered === null ? (
        <div className="diff-bar" style={{ margin: 0 }}>
          <div className="diff-summary">Did Sift save you time on this file?</div>
          <div className="actions">
            <button className="btn tiny" onClick={() => answer(true)}>
              Yes
            </button>
            <button className="btn tiny" onClick={() => answer(false)}>
              Not really
            </button>
          </div>
        </div>
      ) : (
        <p className="recipe-note" style={{ margin: 0 }}>
          {answered
            ? "Glad to hear it. If anything is still missing, the feedback box at the bottom goes straight to the builder."
            : "Sorry about that. Tell me what was missing in the feedback box at the bottom, it goes straight to the builder."}
        </p>
      )}
    </div>
  );
}

// The last gate before download: values no automatic fix can repair, surfaced
// right next to the export buttons so they can't ship unseen under a good grade.
function ExportReview({ dataset, fileName }: { dataset: Dataset; fileName: string }) {
  const outliers = useMemo(() => findOutliers(dataset, profileDataset(dataset)), [dataset]);
  const MAX = 30;
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <p className="section-title" style={{ margin: 0 }}>
          Needs your eyes before import{outliers.length > 0 ? ` · ${outliers.length}` : ""}
        </p>
        {outliers.length > 0 && (
          <button className="btn tiny" onClick={() => downloadOutliersCsv(outliers, fileName)}>
            Export CSV
          </button>
        )}
      </div>
      {outliers.length === 0 ? (
        <div className="empty-note">
          Nothing flagged for manual review. Every typed column holds values of the expected type.
        </div>
      ) : (
        <>
          <p className="mapper-intro">
            No automatic fix can repair these values, so they are in your download as-is. An
            invalid email or date can still bounce its row on import; check them before you send
            the file up.
          </p>
          <div className="diff-table-wrap" style={{ marginTop: 0 }}>
            <table className="diff">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Column</th>
                  <th>Value</th>
                  <th>Why it stands out</th>
                </tr>
              </thead>
              <tbody>
                {outliers.slice(0, MAX).map((o, i) => (
                  <tr key={i}>
                    <td className="cell-empty">{o.rowIndex + 2}</td>
                    <td>{o.colName}</td>
                    <td className="cell-after">{o.value}</td>
                    <td className="cell-empty">{o.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {outliers.length > MAX && (
            <div className="diff-more">+ {(outliers.length - MAX).toLocaleString()} more</div>
          )}
        </>
      )}
    </div>
  );
}

// Which final-table cells did the pending fixes change? cellChanges carry
// ORIGINAL row indices; row ops then remove rows sequentially, each op's
// removedRows recording positions in the array AS IT WAS for that op. Replaying
// those removals over an index list yields original -> final row mapping.
function changedFinalCells(
  original: Dataset,
  applied: ApplyResult,
  approvedOps: FixSuggestion[],
): Set<string> {
  let positions = original.rows.map((_, i) => i); // original index per current position
  const rowOpIds = approvedOps
    .filter((s) => ["remove_empty_rows", "dedupe_rows", "dedupe_by_key"].includes(s.op.type))
    .map((s) => s.op.id);
  for (const opId of rowOpIds) {
    const removedAt = applied.removedRows
      .filter((r) => r.fixId === opId)
      .map((r) => r.rowIndex)
      .sort((a, b) => b - a);
    for (const pos of removedAt) positions.splice(pos, 1);
  }
  const finalIndexOf = new Map<number, number>();
  positions.forEach((orig, fin) => finalIndexOf.set(orig, fin));
  const out = new Set<string>();
  for (const c of applied.cellChanges) {
    const fin = finalIndexOf.get(c.rowIndex);
    if (fin != null) out.add(`${fin}:${c.colIndex}`);
  }
  return out;
}

// See the cleaned table itself before downloading, instead of trusting the
// counts and opening the file to find out. Cells a pending fix changed are
// highlighted, so the diff and the data connect.
function TablePeek({ dataset, changed }: { dataset: Dataset; changed?: Set<string> }) {
  const [open, setOpen] = useState(false);
  const MAX = 50;
  const rows = dataset.rows.slice(0, MAX);
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <p className="section-title" style={{ margin: 0 }}>Preview the cleaned table</p>
        <button className="btn tiny" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide preview" : "Show preview"}
        </button>
      </div>
      {open && (
        <>
          <div className="diff-table-wrap" style={{ marginTop: 0, maxHeight: 420, overflow: "auto" }}>
            <table className="diff">
              <thead>
                <tr>
                  {dataset.columns.map((c, i) => (
                    <th key={i}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    {dataset.columns.map((_, ci) => (
                      <td key={ci} className={changed?.has(`${ri}:${ci}`) ? "peek-hit" : undefined}>
                        {r[ci] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dataset.rows.length > MAX && (
            <div className="diff-more">
              Showing the first {MAX} of {dataset.rows.length.toLocaleString()} rows. The download
              includes everything.
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OutliersPanel({
  dataset,
  profiles,
  fileName,
}: {
  dataset: Dataset;
  profiles: ColumnProfile[];
  fileName: string;
}) {
  const outliers = useMemo(() => findOutliers(dataset, profiles), [dataset, profiles]);
  const MAX = 60;
  const shown = outliers.slice(0, MAX);

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <div className="panel-head">
        <p className="section-title" style={{ margin: 0 }}>
          Outliers log: values that don’t fit their column{outliers.length > 0 ? ` · ${outliers.length}` : ""}
        </p>
        {outliers.length > 0 && (
          <button className="btn tiny" onClick={() => downloadOutliersCsv(outliers, fileName)}>
            Export CSV
          </button>
        )}
      </div>
      {outliers.length === 0 ? (
        <div className="empty-note">No outliers. Every typed column holds values of the expected type.</div>
      ) : (
        <div className="diff-table-wrap" style={{ marginTop: 0 }}>
          <table className="diff">
            <thead>
              <tr>
                <th>Row</th>
                <th>Column</th>
                <th>Value</th>
                <th>Why it stands out</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((o, i) => (
                <tr key={i}>
                  <td className="cell-empty">{o.rowIndex + 2}</td>
                  <td>{o.colName}</td>
                  <td className="cell-after">{o.value}</td>
                  <td className="cell-empty">{o.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {outliers.length > MAX && (
        <div className="diff-more">+ {(outliers.length - MAX).toLocaleString()} more</div>
      )}
    </div>
  );
}

function RecipesPanel({
  approvedSuggestions,
  allSuggestions,
  columns,
  setApproved,
  currentMapping,
  onApplyMapping,
}: {
  approvedSuggestions: FixSuggestion[];
  allSuggestions: FixSuggestion[];
  columns: string[];
  setApproved: React.Dispatch<React.SetStateAction<Set<string>>>;
  currentMapping: RecipeMapping | null;
  onApplyMapping: (mapping: RecipeMapping | null) => void;
}) {
  const [recipes, setRecipes] = useState<Recipe[]>(() => listRecipes());
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);

  function save() {
    if (approvedSuggestions.length === 0 && !currentMapping) return;
    const recipe = buildRecipe(name, approvedSuggestions, columns, currentMapping ?? undefined);
    setRecipes(saveRecipe(recipe));
    track("asset_saved", { kind: "recipe", size: recipe.fixes.length, mapping: !!recipe.mapping });
    setName("");
    const mapNote = recipe.mapping ? ` and a ${recipe.mapping.targetColumns.length}-column mapping` : "";
    setNote(`Saved “${recipe.name}” (${recipe.fixes.length} fixes${mapNote}). Replay it on any similar file.`);
  }

  function apply(recipe: Recipe) {
    const { matchedIds, unmatched } = resolveRecipe(recipe, allSuggestions, columns);
    track("recipe_applied", { fixes: recipe.fixes.length, matched: matchedIds.length });
    setApproved(new Set(matchedIds));
    onApplyMapping(recipe.mapping ?? null);
    const mapNote = recipe.mapping ? ` Mapping restored.` : "";
    if (unmatched.length === 0) {
      setNote(`Applied “${recipe.name}”. All ${matchedIds.length} steps matched this file.${mapNote}`);
    } else {
      setNote(
        `Applied “${recipe.name}”. ${matchedIds.length} of ${recipe.fixes.length} steps matched.${mapNote} ` +
          `Not needed here: ${unmatched.map(describeFix).join("; ")}.`,
      );
    }
  }

  function remove(id: string) {
    setRecipes(deleteRecipe(id));
  }

  // Recipes hold only column names and fix steps (never data), so they are
  // safe to share: export one as JSON, a teammate imports it on their machine.
  const importRef = useRef<HTMLInputElement>(null);

  function exportRecipe(r: Recipe) {
    const blob = new Blob([JSON.stringify(r, null, 2)], { type: "application/json" });
    triggerDownload(blob, `sift-recipe-${r.name.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}.json`);
  }

  function importRecipe(file: File) {
    file.text().then((text) => {
      try {
        const parsed = JSON.parse(text) as Recipe;
        if (!parsed || typeof parsed.name !== "string" || !Array.isArray(parsed.fixes)) {
          setNote("That file doesn't look like a Sift recipe.");
          return;
        }
        const recipe: Recipe = {
          ...parsed,
          id: `r_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
        };
        setRecipes(saveRecipe(recipe));
        setNote(`Imported “${recipe.name}” (${recipe.fixes.length} fixes). Replay it below.`);
      } catch {
        setNote("Could not read that recipe file.");
      }
    });
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Recipes: save these fixes, replay them next time</p>

      <div className="recipe-save">
        <input
          className="recipe-input"
          placeholder="Name this routine, e.g. “Weekly HubSpot export”"
          aria-label="Recipe name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
        <button
          className="btn"
          disabled={approvedSuggestions.length === 0 && !currentMapping}
          onClick={save}
        >
          Save {approvedSuggestions.length > 0 ? `${approvedSuggestions.length} fixes` : "routine"}
          {currentMapping ? " + mapping" : ""}
        </button>
      </div>

      {recipes.length > 0 && (
        <div className="recipe-list">
          {recipes.map((r) => (
            <div className="recipe-chip" key={r.id}>
              <button className="recipe-apply" onClick={() => apply(r)} title="Apply this recipe">
                ▶ {r.name}
                <span className="recipe-steps">{r.fixes.length}</span>
              </button>
              <button
                className="recipe-del"
                onClick={() => exportRecipe(r)}
                title="Export as a file to share (column names and steps only, never data)"
                aria-label={`Export recipe ${r.name}`}
              >
                ↓
              </button>
              <button
                className="recipe-del"
                onClick={() => remove(r.id)}
                title="Delete recipe"
                aria-label={`Delete recipe ${r.name}`}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {note && <p className="recipe-note">{note}</p>}
      {recipes.length === 0 && !note && (
        <p className="recipe-empty">
          No saved recipes yet. Approve some fixes above, name the routine, and save. Next
          time you import the same kind of file, replay it in one click.
        </p>
      )}
      <div className="actions" style={{ marginTop: 10 }}>
        <button
          className="btn tiny"
          onClick={() => importRef.current?.click()}
          title="Import a recipe file someone exported from Sift"
        >
          Import a recipe file
        </button>
        <input
          ref={importRef}
          type="file"
          accept=".json"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) importRecipe(f);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}

function CombineColumns({
  columns,
  sampleRow,
  onCombine,
}: {
  columns: string[];
  sampleRow: string[];
  onCombine: (indices: number[], sep: string, name: string) => void;
}) {
  const [picked, setPicked] = useState<number[]>([]);
  const [sep, setSep] = useState(" ");
  const [name, setName] = useState("");
  const [note, setNote] = useState<string | null>(null);

  function toggle(i: number) {
    setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]));
    setNote(null);
  }

  const suggestedName = picked.map((i) => columns[i]).join(" ");
  const preview = picked.map((i) => (sampleRow[i] ?? "").trim()).filter(Boolean).join(sep);

  function create() {
    if (picked.length < 2) return;
    const finalName = name.trim() || suggestedName;
    onCombine(picked, sep, finalName);
    setNote(`Created “${finalName}” from ${picked.map((i) => columns[i]).join(" + ")}.`);
    setPicked([]);
    setName("");
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Combine columns (optional)</p>
      <p className="mapper-intro">
        Merge two or more columns into one, for example First Name + Last Name into Full Name. Click
        columns in the order you want them, pick a separator, and create the new column. It is added
        to your data so you can clean and map it.
      </p>
      <div className="combine-cols">
        {columns.map((c, i) => {
          const order = picked.indexOf(i);
          return (
            <button
              key={i}
              className={`combine-chip${order >= 0 ? " on" : ""}`}
              onClick={() => toggle(i)}
              aria-pressed={order >= 0}
            >
              {order >= 0 && <span className="combine-n">{order + 1}</span>}
              {c}
            </button>
          );
        })}
      </div>
      {picked.length > 0 && (
        <p className="combine-formula">{picked.map((i) => columns[i]).join(" + ") || ""}</p>
      )}
      <div className="combine-controls">
        <select
          className="map-select"
          value={sep}
          onChange={(e) => setSep(e.target.value)}
          aria-label="Separator between combined columns"
        >
          <option value=" ">join with: space</option>
          <option value=", ">join with: comma</option>
          <option value=" - ">join with: dash</option>
          <option value="">join with: nothing</option>
        </select>
        <input
          className="recipe-input"
          aria-label="New column name"
          placeholder={suggestedName ? `Name (default: ${suggestedName})` : "New column name"}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn" disabled={picked.length < 2} onClick={create}>
          Create column
        </button>
      </div>
      {picked.length >= 2 && (
        <p className="combine-preview">
          Preview: <b>{preview || "(empty)"}</b>
        </p>
      )}
      {note && <p className="recipe-note">{note}</p>}
    </div>
  );
}

let scoreRuleSeq = 0;
const newRuleId = () => `r${(scoreRuleSeq += 1)}`;

function ScorePanel({
  dataset,
  onScore,
  onExtractScore,
}: {
  dataset: Dataset;
  onScore: (rules: ScoreRule[]) => void;
  onExtractScore: (colIndex: number, min: number | null, max: number | null) => void;
}) {
  const cols = dataset.columns;
  const guess = (re: RegExp) => {
    const i = cols.findIndex((c) => re.test(c));
    return i >= 0 ? cols[i] : cols[0] ?? "";
  };
  const titleCol = guess(/title|role|position|job/i);
  const companyCol = guess(/company|account|organi|employer/i);
  const industryCol = guess(/industry|sector|segment|type/i);
  const numericCol = guess(/value|amount|revenue|deal|size|spend|arr|mrr|count|score/i);
  const dateCol = guess(/date|signup|sign_up|created|joined|last|seen|activ/i);

  const [rules, setRules] = useState<ScoreRule[]>([]);
  const [personaName, setPersonaName] = useState("");
  const [saved, setSaved] = useState<Persona[]>(() => listPersonas());
  const [threshold, setThreshold] = useState(50);
  const [exMin, setExMin] = useState("");
  const [exMax, setExMax] = useState("");

  function addRule(kind: ScoreRule["kind"]) {
    const base = { id: newRuleId() };
    let rule: ScoreRule;
    if (kind === "keyword") {
      rule = { ...base, kind, label: "Role keyword", column: titleCol, terms: [], points: 20 };
    } else if (kind === "seniority") {
      rule = {
        ...base,
        kind,
        label: "Seniority",
        column: titleCol,
        points: { c_suite: 40, vp: 30, director: 20, manager: 10, ic: 0 },
      };
    } else if (kind === "value_in_set") {
      rule = { ...base, kind, label: "Industry / value", column: industryCol, values: [], points: 20 };
    } else if (kind === "numeric_range") {
      rule = { ...base, kind, label: "", column: numericCol, min: null, max: null, points: 20 };
    } else if (kind === "date_window") {
      rule = { ...base, kind, label: "", column: dateCol, withinDays: 180, after: null, before: null, points: 20 };
    } else {
      rule = { ...base, kind: "list_membership", label: "Priority account", column: companyCol, list: [], points: 50, fuzzy: true };
    }
    setRules((r) => [...r, rule]);
  }

  function patch(id: string, fields: Partial<ScoreRule>) {
    setRules((r) => r.map((x) => (x.id === id ? ({ ...x, ...fields } as ScoreRule) : x)));
  }
  function remove(id: string) {
    setRules((r) => r.filter((x) => x.id !== id));
  }

  // Live preview (in-memory, not committed). refMs anchors date-window rules to
  // "now" once per mount so the preview is stable across renders.
  const refMs = useMemo(() => Date.now(), []);
  const preview = useMemo(() => {
    if (rules.length === 0) return null;
    const res = applyScoring(dataset, rules, undefined, undefined, refMs);
    const labelIdx = (() => {
      const i = cols.findIndex((c) => /name|title|email|company/i.test(c));
      return i >= 0 ? i : 0;
    })();
    const reasonsIdx = res.dataset.columns.length - 1;
    const ranked = res.scores
      .map((s, i) => ({ s, i }))
      .sort((a, b) => b.s - a.s)
      .slice(0, 5)
      .map(({ s, i }) => ({
        score: s,
        label: dataset.rows[i]?.[labelIdx] ?? `Row ${i + 1}`,
        reasons: res.dataset.rows[i]?.[reasonsIdx] ?? "",
      }));
    const min = Math.min(...res.scores);
    const max = Math.max(...res.scores);
    const atOrAbove = res.scores.filter((s) => s >= threshold).length;
    return { ranked, min, max, atOrAbove, total: res.scores.length };
  }, [dataset, rules, threshold, cols]);

  // Keep the "at or above" threshold inside the achievable range, so it never
  // reads a confusing "0 at or above" just because the default (50) exceeds the
  // max score the rules can produce.
  const pMin = preview?.min;
  const pMax = preview?.max;
  useEffect(() => {
    if (pMax == null || pMin == null) return;
    if (threshold > pMax || threshold < pMin) {
      setThreshold(Math.max(pMin, Math.min(pMax, Math.round((pMin + pMax) / 2))));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pMin, pMax]);

  const scoreColIdx = (() => {
    for (let i = cols.length - 1; i >= 0; i--) if (/^Lead Score/.test(cols[i])) return i;
    return -1;
  })();

  return (
    <>
      <div className="panel panel-pad">
        <p className="section-title">Score &amp; qualify leads (optional)</p>
        <p className="mapper-intro">
          Build a persona from rules you set, then Sift scores every lead and writes a Lead Score
          column plus a plain-English reason for each. Deterministic and transparent: you can see and
          defend every number. Then extract the range you want.
        </p>

        <div className="persona-templates">
          <span className="rule-add-label">Start from a template:</span>
          {personaTemplates({
            title: titleCol,
            company: companyCol,
            industry: industryCol,
            numeric: numericCol,
            date: dateCol,
          }).map((t) => (
            <button
              key={t.name}
              className="btn tiny"
              title={t.description}
              onClick={() => {
                setRules(t.rules.map((r) => ({ ...r, id: newRuleId() })));
                track("persona_template_used", { template: t.name });
              }}
            >
              {t.name}
            </button>
          ))}
        </div>
        <p className="apply-hint" style={{ margin: "6px 0 0" }}>
          Templates pre-fill rules and point them at this file's likely columns. Adjust the columns,
          terms, and points to fit, then apply.
        </p>

        {saved.length > 0 && (
          <div className="persona-saved">
            <span className="persona-saved-label">Saved personas:</span>
            {saved.map((p) => (
              <span className="persona-chip" key={p.name}>
                <button
                  className="persona-chip-load"
                  onClick={() => setRules(p.rules.map((r) => ({ ...r, id: newRuleId() })))}
                >
                  {p.name}
                </button>
                <button
                  className="persona-chip-x"
                  aria-label={`Delete ${p.name}`}
                  onClick={() => {
                    deletePersona(p.name);
                    setSaved(listPersonas());
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="rule-add">
          <span className="rule-add-label">Add a rule:</span>
          <button className="btn tiny" onClick={() => addRule("keyword")}>+ Role keyword</button>
          <button className="btn tiny" onClick={() => addRule("seniority")}>+ Seniority</button>
          <button className="btn tiny" onClick={() => addRule("value_in_set")}>+ Industry / value</button>
          <button className="btn tiny" onClick={() => addRule("numeric_range")}>+ Numeric range</button>
          <button className="btn tiny" onClick={() => addRule("date_window")}>+ Recency / date</button>
          <button className="btn tiny" onClick={() => addRule("list_membership")}>+ Priority account list</button>
        </div>

        {rules.length === 0 ? (
          <div className="empty-note">No rules yet. Add one above to start scoring.</div>
        ) : (
          <div className="rule-list">
            {rules.map((rule) => (
              <RuleCard key={rule.id} rule={rule} columns={cols} onPatch={patch} onRemove={remove} />
            ))}
          </div>
        )}

        {preview && (
          <div className="score-preview">
            <p className="score-preview-head">
              Preview: {preview.total.toLocaleString()} leads, scores {preview.min} to {preview.max}.{" "}
              <b>{preview.atOrAbove.toLocaleString()}</b> score at or above
              <input
                className="vmap-to score-thresh"
                type="number"
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value) || 0)}
                aria-label="Threshold"
              />
              .
            </p>
            <div className="change-groups">
              {preview.ranked.map((r, i) => (
                <div className="change-group" key={i}>
                  <div className="change-head">
                    <span className="change-title">{r.label || `Row ${i + 1}`}</span>
                    <span className="change-count">Score {r.score}</span>
                  </div>
                  {r.reasons && <p className="score-reasons">{r.reasons}</p>}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="actions" style={{ marginTop: 16, flexWrap: "wrap" }}>
          <button className="btn primary" disabled={rules.length === 0} onClick={() => onScore(rules)}>
            Apply scoring
          </button>
          <input
            className="vmap-to"
            style={{ minWidth: 160 }}
            placeholder="Save as persona…"
            value={personaName}
            onChange={(e) => setPersonaName(e.target.value)}
          />
          <button
            className="btn"
            disabled={rules.length === 0 || personaName.trim() === ""}
            onClick={() => {
              savePersona({ name: personaName.trim(), rules });
              track("asset_saved", { kind: "persona", size: rules.length });
              setSaved(listPersonas());
              setPersonaName("");
            }}
          >
            Save persona
          </button>
        </div>
      </div>

      {scoreColIdx >= 0 && (
        <div className="panel panel-pad" style={{ marginTop: 18 }}>
          <p className="section-title">Extract by score</p>
          <p className="mapper-intro">
            Keep only the leads whose Lead Score falls in a range, the rest are removed (undoable).
            Bulk-qualify: e.g. keep everyone scoring 60 and up for follow-up.
          </p>
          <div className="combine-controls" style={{ flexWrap: "wrap" }}>
            <input
              className="vmap-to"
              type="number"
              style={{ minWidth: 120 }}
              placeholder="min score"
              value={exMin}
              onChange={(e) => setExMin(e.target.value)}
            />
            <input
              className="vmap-to"
              type="number"
              style={{ minWidth: 120 }}
              placeholder="max score"
              value={exMax}
              onChange={(e) => setExMax(e.target.value)}
            />
            <button
              className="btn primary"
              disabled={exMin === "" && exMax === ""}
              onClick={() =>
                onExtractScore(
                  scoreColIdx,
                  exMin === "" ? null : Number(exMin),
                  exMax === "" ? null : Number(exMax),
                )
              }
            >
              Extract leads
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function RuleCard({
  rule,
  columns,
  onPatch,
  onRemove,
}: {
  rule: ScoreRule;
  columns: string[];
  onPatch: (id: string, fields: Partial<ScoreRule>) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <div className="rule-card">
      <div className="rule-card-head">
        <input
          className="vmap-to rule-label"
          value={rule.label}
          onChange={(e) => onPatch(rule.id, { label: e.target.value })}
          aria-label="Rule label"
        />
        <button className="persona-chip-x" aria-label="Remove rule" onClick={() => onRemove(rule.id)}>
          ×
        </button>
      </div>
      <div className="rule-card-body">
        <select
          className="map-select"
          value={rule.column}
          onChange={(e) => onPatch(rule.id, { column: e.target.value })}
          aria-label="Column"
        >
          {columns.map((c, i) => (
            <option key={i} value={c}>
              {c}
            </option>
          ))}
        </select>

        {rule.kind === "keyword" && (
          <input
            className="vmap-to"
            style={{ flex: 1, minWidth: 180 }}
            placeholder="keywords, comma separated (e.g. marketing, demand gen)"
            value={rule.terms.join(", ")}
            onChange={(e) =>
              onPatch(rule.id, { terms: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })
            }
          />
        )}
        {rule.kind === "value_in_set" && (
          <input
            className="vmap-to"
            style={{ flex: 1, minWidth: 180 }}
            placeholder="values, comma separated (e.g. SaaS, Fintech)"
            value={rule.values.join(", ")}
            onChange={(e) =>
              onPatch(rule.id, { values: e.target.value.split(",").map((t) => t.trim()).filter(Boolean) })
            }
          />
        )}
        {rule.kind === "list_membership" && (
          <textarea
            className="vmap-to rule-list-text"
            placeholder="one company per line (your priority accounts)"
            value={rule.list.join("\n")}
            onChange={(e) =>
              onPatch(rule.id, {
                list: e.target.value.split(/[\n,]/).map((t) => t.trim()).filter(Boolean),
              })
            }
          />
        )}
        {rule.kind === "numeric_range" && (
          <div className="rule-range">
            <input
              className="vmap-to"
              type="number"
              style={{ width: 110 }}
              placeholder="min"
              value={rule.min ?? ""}
              onChange={(e) =>
                onPatch(rule.id, { min: e.target.value === "" ? null : Number(e.target.value) })
              }
            />
            <span className="rule-range-to">to</span>
            <input
              className="vmap-to"
              type="number"
              style={{ width: 110 }}
              placeholder="max"
              value={rule.max ?? ""}
              onChange={(e) =>
                onPatch(rule.id, { max: e.target.value === "" ? null : Number(e.target.value) })
              }
            />
          </div>
        )}
        {rule.kind === "date_window" && (
          <label className="rule-points">
            within last
            <input
              className="vmap-to"
              type="number"
              style={{ width: 90 }}
              value={rule.withinDays ?? ""}
              onChange={(e) =>
                onPatch(rule.id, {
                  withinDays: e.target.value === "" ? null : Number(e.target.value),
                })
              }
            />
            days
          </label>
        )}

        {rule.kind === "seniority" ? (
          <div className="seniority-points">
            {SENIORITY_TIERS.map((tier) => (
              <label key={tier} className="seniority-pt">
                <span>{SENIORITY_LABEL[tier]}</span>
                <input
                  className="vmap-to"
                  type="number"
                  value={(rule.points as Partial<Record<SeniorityTier, number>>)[tier] ?? 0}
                  onChange={(e) =>
                    onPatch(rule.id, {
                      points: { ...rule.points, [tier]: Number(e.target.value) || 0 },
                    } as Partial<ScoreRule>)
                  }
                />
              </label>
            ))}
          </div>
        ) : (
          <label className="rule-points">
            points
            <input
              className="vmap-to"
              type="number"
              value={rule.points}
              onChange={(e) => onPatch(rule.id, { points: Number(e.target.value) || 0 })}
            />
          </label>
        )}

        {rule.kind === "list_membership" && (
          <label className="toggle">
            <input
              type="checkbox"
              checked={rule.fuzzy}
              onChange={() => onPatch(rule.id, { fuzzy: !rule.fuzzy })}
            />
            Fuzzy match names
          </label>
        )}
      </div>
    </div>
  );
}

function ConstantColumn({ onAdd }: { onAdd: (name: string, value: string) => void }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const ready = name.trim() !== "";
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Add a column (optional)</p>
      <p className="mapper-intro">
        Stamp every row with the same value, for example tag a whole sign-up list with Lead Source =
        "Autumn webinar" or Event Date = "2026-06-15" before you import it.
      </p>
      <div className="combine-controls" style={{ flexWrap: "wrap" }}>
        <input
          className="vmap-to"
          style={{ minWidth: 180 }}
          placeholder="New column name (e.g. Lead Source)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="vmap-to"
          style={{ minWidth: 220 }}
          placeholder="Value for every row"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
      {ready && (
        <p className="combine-preview">
          Adds “{name.trim()}” = “{value}” to every row.
        </p>
      )}
      <div className="actions" style={{ marginTop: 6 }}>
        <button
          className="btn primary"
          disabled={!ready}
          onClick={() => {
            onAdd(name, value);
            setName("");
            setValue("");
          }}
        >
          Add column
        </button>
      </div>
    </div>
  );
}

function ValueMap({
  dataset,
  onMapValues,
}: {
  dataset: Dataset;
  onMapValues: (colIndex: number, mapping: Record<string, string>) => void;
}) {
  const [colIndex, setColIndex] = useState(0);
  const [edits, setEdits] = useState<Record<string, string>>({});

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of dataset.rows) {
      const v = r[colIndex] ?? "";
      m.set(v, (m.get(v) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [dataset, colIndex]);
  const shown = counts.slice(0, 60);

  const changed = counts.reduce((sum, [val, c]) => {
    const to = edits[val];
    return to !== undefined && to.trim() !== "" && to !== val ? sum + c : sum;
  }, 0);

  function apply() {
    const mapping: Record<string, string> = {};
    for (const [val] of counts) {
      const to = edits[val];
      if (to !== undefined && to.trim() !== "" && to !== val) mapping[val] = to;
    }
    if (Object.keys(mapping).length === 0) return;
    onMapValues(colIndex, mapping);
    setEdits({});
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Map values (optional)</p>
      <p className="mapper-intro">
        Rewrite a column's values to the ones a target system expects, for example "active" to
        "Active" or "cust" to "Customer". Leave a box blank to keep that value as is.
      </p>
      <select
        className="map-select"
        value={String(colIndex)}
        onChange={(e) => {
          setColIndex(Number(e.target.value));
          setEdits({});
        }}
        aria-label="Column to remap"
      >
        {dataset.columns.map((c, i) => (
          <option key={i} value={i}>
            {c}
          </option>
        ))}
      </select>
      <div className="vmap-rows">
        {shown.map(([val, c]) => (
          <div className="vmap-row" key={val}>
            <span className="vmap-from" title={val}>
              {val === "" ? "(empty)" : val} <em>{c.toLocaleString()}</em>
            </span>
            <span className="vmap-arrow">→</span>
            <input
              className="vmap-to"
              placeholder="keep as is"
              value={edits[val] ?? ""}
              onChange={(e) => setEdits((s) => ({ ...s, [val]: e.target.value }))}
            />
          </div>
        ))}
      </div>
      {counts.length > shown.length && (
        <p className="mapper-intro" style={{ marginTop: 8 }}>
          Showing the {shown.length} most common of {counts.length.toLocaleString()} distinct values.
        </p>
      )}
      <div className="actions" style={{ marginTop: 14 }}>
        <button className="btn primary" disabled={changed === 0} onClick={apply}>
          {changed > 0
            ? `Apply to ${changed.toLocaleString()} ${changed === 1 ? "cell" : "cells"}`
            : "Apply mapping"}
        </button>
      </div>
    </div>
  );
}

function FilterRows({
  dataset,
  onFilter,
}: {
  dataset: Dataset;
  onFilter: (
    colIndex: number,
    op: FilterOp,
    value: string,
    caseInsensitive: boolean,
    mode: "keep" | "drop",
  ) => void;
}) {
  const [colIndex, setColIndex] = useState(0);
  const [op, setOp] = useState<FilterOp>("is");
  const [value, setValue] = useState("");
  const [ci, setCi] = useState(true);
  const [mode, setMode] = useState<"keep" | "drop">("keep");

  const needsValue = op !== "is_empty" && op !== "is_not_empty";
  const preview = filterRows(dataset, colIndex, op, value, { caseInsensitive: ci }, mode);
  const OPS: [FilterOp, string][] = [
    ["is", "is"],
    ["is_not", "is not"],
    ["contains", "contains"],
    ["not_contains", "does not contain"],
    ["is_empty", "is empty"],
    ["is_not_empty", "is not empty"],
  ];

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Filter rows (optional)</p>
      <p className="mapper-intro">
        Keep or drop rows by a condition, for example keep only rows where Status is Customer, or
        drop rows with no email. Useful for importing a clean subset.
      </p>
      <div className="combine-controls" style={{ flexWrap: "wrap" }}>
        <select
          className="map-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as "keep" | "drop")}
          aria-label="Keep or drop"
        >
          <option value="keep">Keep rows where</option>
          <option value="drop">Drop rows where</option>
        </select>
        <select
          className="map-select"
          value={String(colIndex)}
          onChange={(e) => setColIndex(Number(e.target.value))}
          aria-label="Column to filter on"
        >
          {dataset.columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        <select
          className="map-select"
          value={op}
          onChange={(e) => setOp(e.target.value as FilterOp)}
          aria-label="Condition"
        >
          {OPS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {needsValue && (
          <input
            className="vmap-to"
            style={{ minWidth: 160 }}
            placeholder="value"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <label className="toggle">
          <input type="checkbox" checked={ci} onChange={() => setCi((v) => !v)} />
          Ignore case
        </label>
      </div>
      <p className="combine-preview">
        <b>{preview.kept.toLocaleString()}</b> {preview.kept === 1 ? "row" : "rows"} kept
        {preview.removed > 0 ? `, ${preview.removed.toLocaleString()} removed` : ""}.
      </p>
      <div className="actions" style={{ marginTop: 6 }}>
        <button
          className="btn primary"
          // Nothing to apply until a value is typed (an empty "is" would keep
          // no rows and remove the whole file), and never a filter that would
          // leave no rows at all.
          disabled={preview.removed === 0 || (needsValue && value.trim() === "") || preview.kept === 0}
          onClick={() => onFilter(colIndex, op, value, ci, mode)}
        >
          Apply filter
        </button>
      </div>
    </div>
  );
}

// Column headers panel: shows what a tidy-up would rename, one click applies.
function TidyHeadersPanel({ dataset, onTidy }: { dataset: Dataset; onTidy: () => void }) {
  const changes = useMemo(() => tidyHeaders(dataset).changes, [dataset]);
  if (changes.length === 0) return null;
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Tidy column headers</p>
      <p className="mapper-intro">
        Headers are the first thing a CRM import validates. These have stray whitespace, are blank,
        or duplicate another header:
      </p>
      <div className="change-examples">
        {changes.slice(0, 10).map((c, i) => (
          <div className="change-ex" key={i}>
            <span className="cell-before">{revealWs(c.before) || "(blank)"}</span>
            <span className="change-arrow">→</span>
            <span className="cell-after">{c.after}</span>
          </div>
        ))}
        {changes.length > 10 && <div className="diff-more">+ {changes.length - 10} more</div>}
      </div>
      <div className="actions" style={{ marginTop: 12 }}>
        <button className="btn primary" onClick={onTidy}>
          Rename {changes.length} {changes.length === 1 ? "header" : "headers"}
        </button>
      </div>
    </div>
  );
}

function FuzzyDedupe({
  dataset,
  onDedupe,
}: {
  dataset: Dataset;
  onDedupe: (opts: DedupeOptions) => void;
}) {
  const [keyIndex, setKeyIndex] = useState(0);
  const [mode, setMode] = useState<DedupeKeyMode>("fuzzy");
  const [survivor, setSurvivor] = useState<DedupeSurvivor>("most_complete");
  const [recencyIndex, setRecencyIndex] = useState(0);
  const [mergeFields, setMergeFields] = useState(true);
  // Merge review: the groups whose rows disagree on some field, and the user's
  // per-field picks (group key + column -> chosen value).
  const [conflicts, setConflicts] = useState<MergeConflict[] | null>(null);
  const [picks, setPicks] = useState<Map<string, string>>(new Map());

  const recIdx = survivor === "most_recent" ? recencyIndex : undefined;
  const baseOpts = useMemo<DedupeOptions>(
    () => ({ keyIndex, mode, survivor, recencyIndex: recIdx, mergeFields }),
    [keyIndex, mode, survivor, recIdx, mergeFields],
  );
  const preview = useMemo(() => fuzzyDedupe(dataset, baseOpts), [dataset, baseOpts]);

  // Any option change makes an open review stale.
  useEffect(() => {
    setConflicts(null);
    setPicks(new Map());
  }, [dataset, baseOpts]);

  function buildOverrides(): Map<string, Map<number, string>> | undefined {
    if (picks.size === 0) return undefined;
    const out = new Map<string, Map<number, string>>();
    for (const [k, v] of picks) {
      const sep = k.lastIndexOf("\u0000");
      const key = k.slice(0, sep);
      const col = Number(k.slice(sep + 1));
      if (!out.has(key)) out.set(key, new Map());
      out.get(key)!.set(col, v);
    }
    return out;
  }

  const MODES: [DedupeKeyMode, string][] = [
    ["fuzzy", "Fuzzy (ignore punctuation, case, word order)"],
    ["exact", "Exact (ignore case only)"],
    ["email", "Email (normalised)"],
    ["phone", "Phone (normalised)"],
  ];
  const SURVIVORS: [DedupeSurvivor, string][] = [
    ["most_complete", "the most complete record"],
    ["most_recent", "the most recent record"],
    ["first", "the first record"],
  ];

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Merge duplicates, fuzzy (optional)</p>
      <p className="mapper-intro">
        The dedupe you can't do by hand: match records on a fuzzy key (a normalised email or phone, or
        a punctuation/case/word-order-insensitive fingerprint), then build one golden record per
        person. Blank keys are never merged.
      </p>
      <div className="combine-controls" style={{ flexWrap: "wrap" }}>
        <span className="rule-add-label">Match on</span>
        <select
          className="map-select"
          value={String(keyIndex)}
          onChange={(e) => setKeyIndex(Number(e.target.value))}
          aria-label="Key column"
        >
          {dataset.columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        <select
          className="map-select"
          value={mode}
          onChange={(e) => setMode(e.target.value as DedupeKeyMode)}
          aria-label="Match mode"
        >
          {MODES.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="combine-controls" style={{ flexWrap: "wrap", marginTop: 10 }}>
        <span className="rule-add-label">Keep</span>
        <select
          className="map-select"
          value={survivor}
          onChange={(e) => setSurvivor(e.target.value as DedupeSurvivor)}
          aria-label="Survivor rule"
        >
          {SURVIVORS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {survivor === "most_recent" && (
          <select
            className="map-select"
            value={String(recencyIndex)}
            onChange={(e) => setRecencyIndex(Number(e.target.value))}
            aria-label="Date column"
          >
            {dataset.columns.map((c, i) => (
              <option key={i} value={i}>
                by {c}
              </option>
            ))}
          </select>
        )}
        <label className="toggle">
          <input type="checkbox" checked={mergeFields} onChange={() => setMergeFields((v) => !v)} />
          Fill its blanks from the duplicates
        </label>
      </div>
      <p className="combine-preview">
        <b>{preview.groups.toLocaleString()}</b> duplicate {preview.groups === 1 ? "group" : "groups"},{" "}
        <b>{preview.removed.toLocaleString()}</b> {preview.removed === 1 ? "row" : "rows"} would be
        merged away.
      </p>
      <div className="actions" style={{ marginTop: 6 }}>
        <button
          className="btn"
          disabled={preview.removed === 0}
          onClick={() => setConflicts(reviewDedupe(dataset, baseOpts))}
        >
          Review conflicts first
        </button>
        <button
          className="btn primary"
          disabled={preview.removed === 0}
          onClick={() => onDedupe({ ...baseOpts, overrides: buildOverrides() })}
        >
          Merge duplicates
        </button>
      </div>

      {conflicts !== null && (
        <div style={{ marginTop: 14 }}>
          {conflicts.length === 0 ? (
            <p className="custom-dedupe-note">
              No conflicts: within every duplicate group the rows agree on every filled field, so
              the merge is safe to run as-is.
            </p>
          ) : (
            <>
              <p className="mapper-intro">
                These groups disagree on a field. The pre-selected value is what the current rule
                would keep; change any of them, then Merge duplicates applies your picks.
              </p>
              <div className="change-groups">
                {conflicts.map((g) => (
                  <div className="change-group" key={g.key}>
                    <div className="change-head">
                      <span className="change-title">{g.keyDisplay}</span>
                      <span className="change-count">
                        {g.rowCount} rows → 1
                      </span>
                    </div>
                    <div className="change-examples">
                      {g.fields.map((f) => {
                        const pickKey = `${g.key}\u0000${f.col}`;
                        return (
                          <div className="change-ex" key={f.col}>
                            <span className="cell-before">{dataset.columns[f.col]}</span>
                            <span className="change-arrow">→</span>
                            <select
                              className="map-select"
                              aria-label={`Value to keep for ${dataset.columns[f.col]}`}
                              value={picks.get(pickKey) ?? f.chosen}
                              onChange={(e) =>
                                setPicks((p) => new Map(p).set(pickKey, e.target.value))
                              }
                            >
                              {!f.values.includes(f.chosen) && (
                                <option value={f.chosen}>
                                  {f.chosen === "" ? "(keep blank)" : f.chosen}
                                </option>
                              )}
                              {f.values.map((v) => (
                                <option key={v} value={v}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AppendFile({ onAppend }: { onAppend: (extra: Dataset) => void }) {
  const [extra, setExtra] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function load(file: File) {
    setError(null);
    const outcome = await parseFile(file);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    if (outcome.dataset.columns.length === 0) {
      setError("Couldn't read any columns from that file.");
      return;
    }
    setExtra(outcome.dataset);
    setNote(null);
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Append another file (optional)</p>
      <p className="mapper-intro">
        Stack a second file of the same kind underneath this one (a UNION). Its columns are matched
        to this file by name; columns this file doesn't have are dropped, missing ones come through
        blank. Tip: dedupe afterwards in the Clean tab.
      </p>
      {!extra ? (
        <>
          <div
            className={`dropzone mini${dragging ? " drag" : ""}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) load(f);
            }}
          >
            <strong>Drop the file to append</strong>
            <span>or click to browse</span>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.tsv,.xlsx,.xls"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) load(f);
              e.target.value = "";
            }}
          />
          {error && <div className="error">{error}</div>}
        </>
      ) : (
        <>
          <p className="combine-preview">
            Adds <b>{extra.rows.length.toLocaleString()}</b> rows from a file with {extra.columns.length}{" "}
            columns.
          </p>
          <div className="actions" style={{ marginTop: 6 }}>
            <button
              className="btn primary"
              onClick={() => {
                onAppend(extra);
                setNote(`Appended ${extra.rows.length.toLocaleString()} rows.`);
                setExtra(null);
              }}
            >
              Append rows
            </button>
            <button className="btn" onClick={() => setExtra(null)}>
              Change file
            </button>
          </div>
        </>
      )}
      {note && <p className="recipe-note">{note}</p>}
    </div>
  );
}

function LookupJoin({
  dataset,
  onJoin,
}: {
  dataset: Dataset;
  onJoin: (
    right: Dataset,
    leftKey: number,
    rightKey: number,
    bringCols: number[],
    caseInsensitive: boolean,
  ) => void;
}) {
  const [right, setRight] = useState<Dataset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [leftKey, setLeftKey] = useState(0);
  const [rightKey, setRightKey] = useState(0);
  const [bring, setBring] = useState<Set<number>>(new Set());
  const [ci, setCi] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function load(file: File) {
    setError(null);
    const outcome = await parseFile(file);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    if (outcome.dataset.columns.length === 0) {
      setError("Couldn't read any columns from that file.");
      return;
    }
    const rd = outcome.dataset;
    const rk = rd.columns.findIndex((c) =>
      dataset.columns.some((lc) => lc.toLowerCase() === c.toLowerCase()),
    );
    const rkIdx = rk >= 0 ? rk : 0;
    const li = rk >= 0 ? dataset.columns.findIndex((lc) => lc.toLowerCase() === rd.columns[rk].toLowerCase()) : 0;
    setRight(rd);
    setRightKey(rkIdx);
    setLeftKey(li >= 0 ? li : 0);
    setBring(new Set(rd.columns.map((_, i) => i).filter((i) => i !== rkIdx)));
    setNote(null);
  }

  const preview = right ? joinDatasets(dataset, right, leftKey, rightKey, [], { caseInsensitive: ci }) : null;

  function apply() {
    if (!right) return;
    const cols = [...bring].filter((i) => i !== rightKey).sort((a, b) => a - b);
    if (cols.length === 0) return;
    onJoin(right, leftKey, rightKey, cols, ci);
    setNote(
      `Added ${cols.length} column${cols.length === 1 ? "" : "s"}; ${preview?.matched ?? 0} of ${dataset.rows.length} rows matched.`,
    );
    setRight(null);
    setBring(new Set());
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Lookup / join (optional)</p>
      <p className="mapper-intro">
        Pull columns in from a second file, matched on a shared column. The VLOOKUP / join you'd do
        in a spreadsheet, but guided: every row is kept, unmatched rows get blank values.
      </p>
      {!right ? (
        <>
          <div
            className={`dropzone mini${dragging ? " drag" : ""}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) load(f);
            }}
          >
            <strong>Drop the second file here</strong>
            <span>or click to browse · the file to look values up in</span>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.tsv,.xlsx,.xls"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) load(f);
              e.target.value = "";
            }}
          />
          {error && <div className="error">{error}</div>}
        </>
      ) : (
        <>
          <div className="combine-controls" style={{ marginBottom: 12 }}>
            <select
              className="map-select"
              value={String(leftKey)}
              onChange={(e) => setLeftKey(Number(e.target.value))}
              aria-label="My column to match on"
            >
              {dataset.columns.map((c, i) => (
                <option key={i} value={i}>
                  my: {c}
                </option>
              ))}
            </select>
            <select
              className="map-select"
              value={String(rightKey)}
              onChange={(e) => setRightKey(Number(e.target.value))}
              aria-label="Their column to match on"
            >
              {right.columns.map((c, i) => (
                <option key={i} value={i}>
                  theirs: {c}
                </option>
              ))}
            </select>
            <label className="toggle">
              <input type="checkbox" checked={ci} onChange={() => setCi((v) => !v)} />
              Ignore case
            </label>
          </div>
          <p className="combine-formula">Bring in these columns (click to include):</p>
          <div className="combine-cols">
            {right.columns.map((c, i) => {
              const on = i !== rightKey && bring.has(i);
              return (
                <button
                  key={i}
                  className={`combine-chip${on ? " on" : ""}`}
                  disabled={i === rightKey}
                  aria-pressed={on}
                  onClick={() =>
                    setBring((s) => {
                      const next = new Set(s);
                      next.has(i) ? next.delete(i) : next.add(i);
                      return next;
                    })
                  }
                >
                  {c}
                  {i === rightKey ? " (match key)" : ""}
                </button>
              );
            })}
          </div>
          {preview && (
            <p className="combine-preview">
              <b>{preview.matched.toLocaleString()}</b> of {dataset.rows.length.toLocaleString()} rows
              match{preview.unmatched > 0 ? ` (${preview.unmatched.toLocaleString()} get blanks)` : ""}.
            </p>
          )}
          <div className="actions" style={{ marginTop: 14 }}>
            <button
              className="btn primary"
              disabled={[...bring].filter((i) => i !== rightKey).length === 0}
              onClick={apply}
            >
              Add columns
            </button>
            <button className="btn" onClick={() => setRight(null)}>
              Change file
            </button>
          </div>
        </>
      )}
      {note && <p className="recipe-note">{note}</p>}
    </div>
  );
}

function AccountsPanel({ dataset, fileName }: { dataset: Dataset; fileName: string }) {
  const suggested = useMemo(() => suggestAccountColumns(dataset.columns), [dataset.columns]);
  const [keyIndex, setKeyIndex] = useState<number>(suggested.keyIndex);
  const [accountCols, setAccountCols] = useState<Set<number>>(new Set(suggested.accountCols));
  // Off by default: merging two company names is destructive, so it has to be
  // a deliberate choice, made with the merge groups visible below.
  const [fuzzy, setFuzzy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const result = useMemo(
    () =>
      keyIndex >= 0
        ? generateAccounts(dataset, { keyIndex, accountCols: [...accountCols], fuzzy })
        : null,
    [dataset, keyIndex, accountCols, fuzzy],
  );

  const mergeGroups = useMemo(
    () => (keyIndex >= 0 ? accountMergeGroups(dataset, keyIndex) : []),
    [dataset, keyIndex],
  );

  function toggleCol(i: number) {
    setAccountCols((s) => {
      const next = new Set(s);
      next.has(i) ? next.delete(i) : next.add(i);
      return next;
    });
    setNote(null);
  }

  const base = fileName.replace(/\.[^.]+$/, "");
  function download() {
    if (!result) return;
    downloadCsvNamed(result.accounts, `${base}-accounts.csv`);
    downloadCsvNamed(result.contacts, `${base}-contacts.csv`);
    track("accounts_generated", {
      accounts: result.accountCount,
      contacts: result.contactCount,
      fuzzy,
    });
    setNote(
      `Downloaded ${result.accountCount.toLocaleString()} accounts and ${result.contactCount.toLocaleString()} contacts. Import the accounts file first, then the contacts file.`,
    );
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Generate an accounts file (optional)</p>
      <p className="mapper-intro">
        For CRMs that need the company/account to exist before the contact (Dynamics, Salesforce).
        Sift builds a deduplicated accounts file from your contacts; you then import accounts first
        and contacts second, so the contact-to-account links resolve.
      </p>
      {suggested.keyIndex < 0 && (
        <p className="empty-note" style={{ marginBottom: 12 }}>
          No company / account column was detected in this file, so there's nothing to build an
          accounts table from. This step is for B2B contact lists that carry a company column. If
          yours does under a different name, pick it below.
        </p>
      )}
      <div className="combine-controls" style={{ marginBottom: 12 }}>
        <select
          className="map-select"
          value={String(keyIndex)}
          onChange={(e) => setKeyIndex(Number(e.target.value))}
          aria-label="Company / account column"
        >
          <option value="-1">Pick the company column…</option>
          {dataset.columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        <label className="toggle">
          <input type="checkbox" checked={fuzzy} onChange={() => setFuzzy((f) => !f)} />
          Merge similar company names
        </label>
      </div>

      {keyIndex >= 0 && fuzzy && (
        <div style={{ marginBottom: 12 }}>
          {mergeGroups.length === 0 ? (
            <p className="custom-dedupe-note">No similar company names to merge in this file.</p>
          ) : (
            <>
              <p className="combine-formula">
                {mergeGroups.length === 1
                  ? "This group merges into one account:"
                  : `These ${mergeGroups.length} groups each merge into one account:`}
              </p>
              <div className="change-examples">
                {mergeGroups.slice(0, 12).map((g, i) => (
                  <div className="change-ex" key={i}>
                    <span className="cell-before">{g.forms.join("  +  ")}</span>
                    <span className="change-arrow">→</span>
                    <span className="cell-after">{g.canonical}</span>
                  </div>
                ))}
                {mergeGroups.length > 12 && (
                  <div className="diff-more">+ {mergeGroups.length - 12} more groups</div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {keyIndex >= 0 && (
        <>
          <p className="combine-formula">Fields to keep on the account (click to include):</p>
          <div className="combine-cols">
            {dataset.columns.map((c, i) => {
              const on = i === keyIndex || accountCols.has(i);
              return (
                <button
                  key={i}
                  className={`combine-chip${on ? " on" : ""}`}
                  disabled={i === keyIndex}
                  aria-pressed={on}
                  onClick={() => toggleCol(i)}
                >
                  {c}
                  {i === keyIndex ? " (key)" : ""}
                </button>
              );
            })}
          </div>
          {result && (
            <p className="combine-preview">
              <b>{result.accountCount.toLocaleString()}</b> unique accounts from{" "}
              <b>{result.contactCount.toLocaleString()}</b> contacts.
            </p>
          )}
          <div className="actions" style={{ marginTop: 14 }}>
            <button className="btn primary" onClick={download}>
              Download accounts + contacts
            </button>
          </div>
        </>
      )}
      {note && <p className="recipe-note">{note}</p>}
    </div>
  );
}

function SplitColumn({
  columns,
  sampleRow,
  onSplit,
}: {
  columns: string[];
  sampleRow: string[];
  onSplit: (sourceIndex: number, delimiter: string, names: string[]) => void;
}) {
  const [col, setCol] = useState("");
  const [delim, setDelim] = useState(" ");
  const [names, setNames] = useState<string[]>(["", ""]);
  const [note, setNote] = useState<string | null>(null);

  const srcIdx = col === "" ? -1 : Number(col);
  const sampleVal = srcIdx >= 0 ? (sampleRow[srcIdx] ?? "").trim().replace(/\s+/g, " ") : "";
  const n = names.length;
  const previewParts: string[] = (() => {
    if (!sampleVal) return [];
    const parts = sampleVal.split(delim).map((p) => p.trim());
    const out: string[] = [];
    for (let k = 0; k < n; k++) {
      out.push(k < n - 1 ? (parts[k] ?? "") : parts.slice(n - 1).join(delim).trim());
    }
    return out;
  })();

  function setName(i: number, val: string) {
    setNames((ns) => ns.map((x, idx) => (idx === i ? val : x)));
    setNote(null);
  }

  function create() {
    if (srcIdx < 0) return;
    const finalNames = names.map((nm, i) => nm.trim() || `${columns[srcIdx]} ${i + 1}`);
    onSplit(srcIdx, delim, finalNames);
    setNote(`Split “${columns[srcIdx]}” into ${finalNames.join(", ")}.`);
    setNames(["", ""]);
    setCol("");
  }

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Split a column (optional)</p>
      <p className="mapper-intro">
        Break one column into several by a delimiter, for example Full Name into First Name and Last
        Name. The last new column keeps any leftover parts, so nothing is lost. New columns are added
        to your data so you can clean and map them.
      </p>
      <div className="combine-controls" style={{ marginBottom: 12 }}>
        <select
          className="map-select"
          value={col}
          onChange={(e) => setCol(e.target.value)}
          aria-label="Column to split"
        >
          <option value="">Pick a column to split…</option>
          {columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        <select
          className="map-select"
          value={delim}
          onChange={(e) => setDelim(e.target.value)}
          aria-label="Delimiter to split on"
        >
          <option value=" ">split on: space</option>
          <option value=",">split on: comma</option>
          <option value=";">split on: semicolon</option>
          <option value="-">split on: dash</option>
          <option value="|">split on: pipe</option>
        </select>
      </div>
      <div className="combine-controls">
        {names.map((nm, i) => (
          <input
            key={i}
            className="recipe-input"
            aria-label={`Name for part ${i + 1}`}
            placeholder={`Part ${i + 1} name`}
            value={nm}
            onChange={(e) => setName(i, e.target.value)}
          />
        ))}
        {names.length < 5 && (
          <button className="btn tiny" onClick={() => setNames((ns) => [...ns, ""])}>
            + part
          </button>
        )}
        {names.length > 2 && (
          <button className="btn tiny" onClick={() => setNames((ns) => ns.slice(0, -1))}>
            − part
          </button>
        )}
        <button className="btn" disabled={srcIdx < 0} onClick={create}>
          Split column
        </button>
      </div>
      {srcIdx >= 0 && sampleVal && (
        <p className="combine-preview">
          Preview: <b>{sampleVal}</b> → {previewParts.map((p) => `[${p || "·"}]`).join(" ")}
        </p>
      )}
      {note && <p className="recipe-note">{note}</p>}
    </div>
  );
}

function TemplateMapper({
  cleaned,
  sourceProfiles,
  fileName,
  targetColumns,
  setTargetColumns,
  setTargetData,
  setOverrides,
  autoMapped,
  sourceForTarget,
  readiness,
  onMapValues,
}: {
  cleaned: Dataset;
  sourceProfiles: ColumnProfile[];
  fileName: string;
  targetColumns: string[] | null;
  setTargetColumns: React.Dispatch<React.SetStateAction<string[] | null>>;
  setTargetData: React.Dispatch<React.SetStateAction<Dataset | null>>;
  setOverrides: React.Dispatch<React.SetStateAction<Map<number, number | null>>>;
  autoMapped: ColumnMapping[];
  sourceForTarget: (number | null)[];
  readiness: ReadinessResult | null;
  onMapValues: (colIndex: number, mapping: Record<string, string>) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [templates, setTemplates] = useState<SavedTemplate[]>(() => listTemplates());
  const [templateName, setTemplateName] = useState("");
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const sourceType = (i: number | null): InferredType | null =>
    i == null ? null : sourceProfiles[i]?.inferredType ?? null;

  async function loadTemplate(file: File) {
    setError(null);
    const outcome = await parseFile(file);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    if (outcome.dataset.columns.length === 0) {
      setError("Couldn't read any headers from that template.");
      return;
    }
    setTargetColumns(outcome.dataset.columns);
    setTargetData(outcome.dataset);
    setOverrides(new Map());
    setSavedNote(null);
  }

  function storeTemplate() {
    if (!targetColumns) return;
    const next = saveTemplate(templateName, targetColumns);
    setTemplates(next);
    track("asset_saved", { kind: "template", size: targetColumns.length });
    setSavedNote(`Saved “${next[0].name}”. Pick it next time without re-uploading.`);
    setTemplateName("");
  }

  function applyTemplate(t: SavedTemplate) {
    setTargetColumns(t.columns);
    setTargetData(null); // saved templates keep only headers
    setOverrides(new Map());
    setSavedNote(null);
  }

  function removeTemplate(id: string) {
    setTemplates(deleteTemplate(id));
  }

  const emptyTargets = sourceForTarget.filter((s) => s == null).length;
  const dropped = targetColumns ? unmappedSources(cleaned.columns, sourceForTarget) : [];

  function setMapping(targetIndex: number, sourceIndex: number | null) {
    setOverrides((prev) => {
      const next = new Map(prev);
      next.set(targetIndex, sourceIndex);
      return next;
    });
  }

  function confidenceFor(targetIndex: number): ColumnMapping {
    const base = autoMapped[targetIndex];
    const eff = sourceForTarget[targetIndex];
    if (eff === base.sourceIndex) return base;
    // User changed it; present as a manual mapping.
    return { ...base, sourceIndex: eff, confidence: eff == null ? null : "high", reason: eff == null ? "none" : "exact" };
  }

  return (
    <div className="panel" style={{ marginTop: 18 }}>
      <div className="panel-pad">
        <p className="section-title">Match your columns to the target (optional)</p>
        {!targetColumns ? (
          <>
            <p className="mapper-intro">
              Pick the CRM you're importing <em>into</em> and Sift lines your columns up against its
              standard contact import:
            </p>
            <div className="recipe-list" style={{ marginTop: 0, marginBottom: 18 }}>
              {CRM_PRESETS.map((p) => (
                <div className="recipe-chip" key={p.id}>
                  <button
                    className="recipe-apply"
                    onClick={() => {
                      setTargetColumns(p.columns);
                      setTargetData(null); // headers only, readiness falls back to name rules
                      setOverrides(new Map());
                      setSavedNote(null);
                      track("crm_preset_used", { preset: p.id });
                    }}
                    title={`Map to the standard ${p.label} import`}
                  >
                    ▶ {p.label}
                    <span className="recipe-steps">{p.columns.length}</span>
                  </button>
                </div>
              ))}
            </div>
            <p className="mapper-intro">
              Or drop a file from the destination itself (a blank export, a sample, or any export
              will do), which is better when you have custom fields. Include some sample rows and
              Sift will also check your data is ready to import.
            </p>
            <div
              className={`dropzone mini${dragging ? " drag" : ""}`}
              onClick={() => inputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) loadTemplate(f);
              }}
            >
              <strong>Drop a target template here</strong>
              <span>or click to browse · headers map your columns, sample rows enable readiness checks</span>
            </div>
            {error && <div className="error">{error}</div>}
            {templates.length > 0 && (
              <>
                <p className="section-title" style={{ margin: "22px 0 12px" }}>
                  Saved templates
                </p>
                <div className="recipe-list" style={{ marginTop: 0 }}>
                  {templates.map((t) => (
                    <div className="recipe-chip" key={t.id}>
                      <button className="recipe-apply" onClick={() => applyTemplate(t)} title="Use this template">
                        ▶ {t.name}
                        <span className="recipe-steps">{t.columns.length}</span>
                      </button>
                      <button
                        className="recipe-del"
                        onClick={() => removeTemplate(t.id)}
                        title="Delete template"
                        aria-label={`Delete template ${t.name}`}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.tsv,.xlsx,.xls"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) loadTemplate(f);
                e.target.value = "";
              }}
            />
          </>
        ) : (
          <>
            <div className="mapper-head">
              <div className="diff-summary">
                Mapping to <b>{targetColumns.length}</b> target columns
                {emptyTargets > 0 && <span className="chip warn-chip">{emptyTargets} will be empty</span>}
                {dropped.length > 0 && <span className="chip">{dropped.length} source columns dropped</span>}
              </div>
              <button
                className="btn"
                onClick={() => {
                  setTargetColumns(null);
                  setTargetData(null);
                }}
              >
                Change template
              </button>
            </div>

            <div className="map-table">
              {targetColumns.map((tName, t) => {
                const m = confidenceFor(t);
                const srcType = sourceType(m.sourceIndex);
                const wantType = impliedTypeFromName(tName);
                const typeMismatch = !!srcType && !!wantType && srcType !== wantType;
                return (
                  <div className="map-row" key={t}>
                    <div className="map-target">{tName}</div>
                    <div className="map-arrow">←</div>
                    <select
                      className="map-select"
                      aria-label={`Source column for target ${tName}`}
                      value={m.sourceIndex ?? ""}
                      onChange={(e) => setMapping(t, e.target.value === "" ? null : Number(e.target.value))}
                    >
                      <option value="">(leave empty)</option>
                      {cleaned.columns.map((sName, s) => (
                        <option value={s} key={s}>
                          {sName} · {sourceProfiles[s]?.inferredType ?? "text"}
                        </option>
                      ))}
                    </select>
                    <div className="map-meta">
                      {srcType && (
                        <span
                          className={`type-tag${typeMismatch ? " mismatch" : ""}`}
                          title={
                            typeMismatch
                              ? `Source is ${srcType}, but “${tName}” looks like it wants ${wantType}`
                              : `Source data type: ${srcType}`
                          }
                        >
                          {srcType}
                          {typeMismatch ? " ⚠" : ""}
                        </span>
                      )}
                      <MatchBadge m={m} />
                    </div>
                  </div>
                );
              })}
            </div>

            {dropped.length > 0 && (
              <p className="map-dropped">
                Not used by the template (dropped from the output):{" "}
                {dropped.map((d) => d.name).join(", ")}
              </p>
            )}

            {readiness && <ReadinessPanel readiness={readiness} onAutoFix={onMapValues} />}

            <div className="recipe-save" style={{ marginTop: 18 }}>
              <input
                className="recipe-input"
                aria-label="Where this template is from"
                placeholder="Where's this template from? e.g. Salesforce / Contacts"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && storeTemplate()}
              />
              <button className="btn" onClick={storeTemplate}>
                Save template
              </button>
            </div>
            {savedNote && <p className="recipe-note">{savedNote}</p>}

            {readiness && !readiness.ready && (
              <p className="error" style={{ marginTop: 16 }}>
                {readiness.blockers} {readiness.blockers === 1 ? "blocker is" : "blockers are"} still open, so this
                file won't import cleanly yet. You can still download the mapped file to look at it.
              </p>
            )}
            {readiness && readiness.ready && readiness.warnings > 0 && (
              <p className="recipe-note" style={{ marginTop: 16 }}>
                {readiness.warnings} {readiness.warnings === 1 ? "warning is" : "warnings are"} still open. The file
                may import, but some rows could fail, repeat or keep stray spaces. Look at{" "}
                {readiness.warnings === 1 ? "it" : "them"} above first.
              </p>
            )}
            <div className="actions" style={{ marginTop: 16 }}>
              <button
                className="btn"
                onClick={() => {
                  track("exported", { kind: "csv_for_import", cols: targetColumns.length });
                  downloadCsv(conform(cleaned, targetColumns, sourceForTarget), `${fileName}-for-import`);
                }}
              >
                {readiness && (!readiness.ready || readiness.warnings > 0) ? "Download mapped CSV" : "Download import-ready CSV"}
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  track("exported", { kind: "xlsx_for_import", cols: targetColumns.length });
                  downloadXlsx(conform(cleaned, targetColumns, sourceForTarget), `${fileName}-for-import`);
                }}
              >
                {readiness && (!readiness.ready || readiness.warnings > 0) ? "Download mapped .xlsx" : "Download import-ready .xlsx"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ReadinessPanel({
  readiness,
  onAutoFix,
}: {
  readiness: ReadinessResult;
  onAutoFix: (colIndex: number, mapping: Record<string, string>) => void;
}) {
  const status = readiness.ready
    ? readiness.warnings === 0
      ? "ready"
      : "warn"
    : "block";
  const statusText =
    status === "ready"
      ? "Ready to import"
      : status === "warn"
        ? `${readiness.warnings} warning${readiness.warnings === 1 ? "" : "s"}`
        : `${readiness.blockers} blocker${readiness.blockers === 1 ? "" : "s"}${
            readiness.warnings > 0 ? ` · ${readiness.warnings} warning${readiness.warnings === 1 ? "" : "s"}` : ""
          }`;

  return (
    <div className="readiness">
      <div className="readiness-head">
        <span className="readiness-title">Import readiness</span>
        <span className={`readiness-status ${status}`}>{statusText}</span>
      </div>
      {readiness.issues.length === 0 ? (
        <p className="readiness-ok">
          Every mapped column matches the target{readiness.fromData ? "" : " (checked against column names only; drop a target export with sample rows for type and allowed-value checks)"}.
        </p>
      ) : (
        <>
          <ul className="readiness-list">
            {readiness.issues.map((iss, i) => (
              <li key={i} className={iss.blocker ? "blocker" : "warn"}>
                <span className="readiness-tag">{iss.blocker ? "blocker" : "warn"}</span>
                <span>
                  <b>{iss.targetName}</b> {iss.detail}.
                  {iss.kind === "spacing" && " Clean > Trim whitespace fixes this."}
                  {iss.kind === "duplicate" && " Clean > Merge duplicate rows by this column fixes this."}
                  {iss.kind === "enum" &&
                    iss.sourceIndex != null &&
                    iss.allowed &&
                    iss.offending &&
                    (() => {
                      const mapping = buildEnumFixMapping(iss.offending, iss.allowed);
                      const n = Object.keys(mapping).length;
                      if (n === 0) return null;
                      const src = iss.sourceIndex;
                      return (
                        <button
                          className="btn tiny"
                          style={{ marginLeft: 8 }}
                          onClick={() => onAutoFix(src, mapping)}
                        >
                          Auto-map {n} {n === 1 ? "value" : "values"}:{" "}
                          {Object.entries(mapping)
                            .slice(0, 4)
                            .map(([from, to]) => `${from} → ${to}`)
                            .join(", ")}
                          {n > 4 ? ", ..." : ""}
                        </button>
                      );
                    })()}
                </span>
              </li>
            ))}
          </ul>
          {!readiness.fromData && (
            <p className="readiness-foot">
              Based on column names and the mapping. Drop a target export that includes sample rows to
              also check value types and allowed values.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function MatchBadge({ m }: { m: ColumnMapping }) {
  if (m.sourceIndex == null) return <span className="match-badge none">no match</span>;
  const label =
    m.reason === "exact" ? "exact" : m.reason === "synonym" ? "alias" : m.reason === "similar" ? "fuzzy" : "set";
  return <span className={`match-badge ${m.confidence ?? "low"}`}>{label}</span>;
}

// Animate a number from its previous displayed value to a new target with an
// ease-out, honouring prefers-reduced-motion. Used for the hygiene score so the
// numeral counts up when a file first loads and ticks as fixes are toggled.
function useCountUp(target: number, durationMs = 650): number {
  const [value, setValue] = useState(0);
  const displayRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  useEffect(() => {
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const from = displayRef.current;
    const to = target;
    // No point animating a hidden tab (rAF is paused there, which would leave
    // the numeral stuck): snap straight to the real value instead.
    if (reduce || from === to || (typeof document !== "undefined" && document.hidden)) {
      displayRef.current = to;
      setValue(to);
      return;
    }
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      const v = Math.round(from + (to - from) * eased);
      displayRef.current = v;
      setValue(v);
      if (t < 1) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [target, durationMs]);
  return value;
}

// Messy value -> clean value pairs shown looping on the empty state, so a
// first-time visitor sees what Sift does before dropping a file. Every pair is
// a transform Sift genuinely makes (trim, casing, country, phone, email).
const CLEAN_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["  Jane   DOE ", "Jane Doe"],
  ["USA", "United States"],
  ["(415) 555.0172", "+1 415 555 0172"],
  ["ACME, inc.", "Acme, Inc."],
  ["  HELLO@Acme.COM", "hello@acme.com"],
];

function CleanDemo() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return;
    const id = setInterval(() => setI((n) => (n + 1) % CLEAN_PAIRS.length), 2600);
    return () => clearInterval(id);
  }, []);
  const [before, after] = CLEAN_PAIRS[i];
  const revealEnds = (s: string) =>
    s.replace(/^ +/, (m) => "·".repeat(m.length)).replace(/ +$/, (m) => "·".repeat(m.length));
  return (
    <div className="clean-demo" aria-hidden="true">
      <span className="cd-label">watch it clean</span>
      <div className="cd-swap" key={i}>
        <span className="cd-before">{revealEnds(before)}</span>
        <span className="cd-arrow">→</span>
        <span className="cd-after">{after}</span>
      </div>
    </div>
  );
}

function Scorecard({
  before,
  liveScore,
  dirty,
  reviewCount = 0,
  fixedSoFar = 0,
  fixable = before.totalIssues,
}: {
  before: Scorecard;
  liveScore: number;
  dirty: boolean;
  reviewCount?: number;
  /** Cumulative cells + rows changed across every committed pass, so the
   * scorecard can lead with the win instead of only the scary remainder. */
  fixedSoFar?: number;
  /** Issues STILL fixable given what's already approved, recomputed each render
   * from the live suggestion set. Without this the "N more will be fixed" line
   * shows the original total next to a post-apply score. */
  fixable?: number;
}) {
  const shownScore = useCountUp(liveScore);
  // The remainder, split into two honestly-different buckets so a big leftover
  // number never reads as "the tool failed":
  //   fixable  = things a suggested fix would still change (approve to fix)
  //   unfixable = values no automatic fix can repair, because they are missing
  //               or garbled in the SOURCE (not something any tool can invent)
  const unfixable = reviewCount;
  return (
    <>
      <div className="scorecard">
        <div className="score-ring">
          <span className="num">{shownScore}</span>
          <span className="lbl">{dirty ? "after" : "/ 100"}</span>
        </div>
        <div className="stat-grid">
          <div className="stat">
            <div className="v">{fixable.toLocaleString()}</div>
            <div className="k">auto-fixable</div>
          </div>
          <div className="stat">
            <div className="v">{unfixable.toLocaleString()}</div>
            <div className="k">needs your review</div>
          </div>
          <div className="stat">
            <div className="v">{(before.emptyRows + before.duplicateRows).toLocaleString()}</div>
            <div className="k">empty / dupe rows</div>
          </div>
          <div className="stat">
            <div className="v">{dirty ? `${before.score} → ${liveScore}` : before.grade}</div>
            <div className="k">{dirty ? "score change" : "grade"}</div>
          </div>
        </div>
      </div>
      <p className="score-explainer">
        Hygiene is the share of cells that are present and have no detected issue.{" "}
        <b>{before.flaggedCells.toLocaleString()}</b> of {before.totalCells.toLocaleString()} cells are
        empty or flagged
        {dirty ? `, so the file is ${liveScore}% clean once these are applied` : ""}.
      </p>
      <div className="where-things-stand">
        {fixedSoFar > 0 && (
          <p>
            <span className="wts-win">✓ Cleaned {fixedSoFar.toLocaleString()} so far.</span>{" "}
            {fixable > 0
              ? `About ${fixable.toLocaleString()} more will be fixed if you approve the remaining suggestions.`
              : "No more automatic fixes remain."}
          </p>
        )}
        {fixedSoFar === 0 && fixable > 0 && (
          <p>
            <b>{fixable.toLocaleString()}</b> {fixable === 1 ? "issue is" : "issues are"} auto-fixable:
            approve the suggestions in Clean and Sift makes the change.
          </p>
        )}
        {unfixable > 0 && (
          <p className="wts-review">
            <b>{unfixable.toLocaleString()}</b> {unfixable === 1 ? "value" : "values"} can’t be
            auto-fixed because {unfixable === 1 ? "it is" : "they are"} missing or garbled in your
            source file. {unfixable === 1 ? "It is" : "They are"} listed in the outliers log for you
            to eyeball. That is not something Sift (or any tool) can invent, so it is left for you to
            judge, never guessed.
          </p>
        )}
      </div>
    </>
  );
}

function ColumnRow({ p }: { p: ColumnProfile }) {
  const issues = p.whitespaceCount + p.caseVariantCount + p.blankTokenCount;
  return (
    <div className="col-row">
      <span className={`type-tag ${p.inferredType}`}>{p.inferredType}</span>
      <span className="col-name" title={p.name}>
        {p.name}
      </span>
      <span className="col-meta">
        {p.missingPct}% missing · {p.distinct.toLocaleString()} distinct
        {issues > 0 && <span className="chip">{issues} to fix</span>}
        {p.dateFormatCount > 1 && <span className="chip">{p.dateFormatCount} date formats</span>}
      </span>
    </div>
  );
}

function FixCard({
  s,
  on,
  toggle,
}: {
  s: FixSuggestion;
  on: boolean;
  toggle: (id: string) => void;
}) {
  return (
    <div
      className={`fix${on ? " on" : ""}`}
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`${on ? "Approved" : "Not approved"}: ${s.title}`}
      onClick={() => toggle(s.op.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggle(s.op.id);
        }
      }}
    >
      <div className="check" aria-hidden="true">{on ? "✓" : ""}</div>
      <div className="fix-body">
        <div className="fix-title">
          {s.title}
          {s.optIn && <span className="chip">opt-in</span>}
          <span className="fix-count">
            {s.affected.toLocaleString()}{" "}
            {s.scope === "row"
              ? s.affected === 1
                ? "row"
                : "rows"
              : s.affected === 1
                ? "cell"
                : "cells"}
          </span>
        </div>
        <div className="fix-desc">{s.description}</div>
      </div>
    </div>
  );
}

function CustomDedupe({
  columns,
  onAdd,
}: {
  columns: string[];
  onAdd: (colIndex: number) => "added" | "none" | "exists";
}) {
  const [col, setCol] = useState("");
  const [note, setNote] = useState<string | null>(null);

  function add() {
    if (col === "") return;
    const i = Number(col);
    const r = onAdd(i);
    setNote(
      r === "added"
        ? `Added a merge fix for “${columns[i]}”. Approve it below.`
        : r === "exists"
          ? `There is already a merge fix for “${columns[i]}”.`
          : `No duplicate values found in “${columns[i]}”.`,
    );
    if (r === "added") setCol("");
  }

  return (
    <div className="custom-dedupe">
      <span className="custom-dedupe-label">Merge duplicate rows by a column you choose:</span>
      <div className="custom-dedupe-row">
        <select
          className="map-select"
          aria-label="Column to merge duplicates by"
          value={col}
          onChange={(e) => setCol(e.target.value)}
        >
          <option value="">Pick a column…</option>
          {columns.map((c, i) => (
            <option key={i} value={i}>
              {c}
            </option>
          ))}
        </select>
        <button className="btn tiny" disabled={col === ""} onClick={add}>
          Add fix
        </button>
      </div>
      {note && <p className="custom-dedupe-note">{note}</p>}
    </div>
  );
}

// Persistent record of every applied action with the hygiene score before and
// after, so the "before" is never lost once a pass lands. Human-in-the-loop.
function AuditTrail({ trail }: { trail: TrailEntry[] }) {
  if (trail.length === 0) return null;
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">Audit trail: every change, with the score before and after</p>
      <ol className="trail">
        {trail.map((e, i) => (
          <li className="trail-row" key={i}>
            <span className="trail-n">{i + 1}</span>
            <span className="trail-body">
              <span className="trail-label">{e.label}</span>
              <span className="trail-detail">{e.detail}</span>
            </span>
            <span className="trail-score">
              {e.scoreBefore}
              <span className="trail-arrow"> → </span>
              {e.scoreAfter}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// Per-key detail of a destructive row op: what each merge kept and dropped, so
// "2 rows removed" is never the whole story.
function MergeList({ merges }: { merges: NonNullable<ChangeGroup["merges"]> }) {
  return (
    <div className="change-examples">
      {merges.slice(0, 12).map((m, i) => (
        <div className="change-ex" key={i}>
          <span className="cell-before">{m.key}</span>
          <span className="change-arrow">→</span>
          <span className="cell-after">
            kept {m.kept} ({m.dropped} {m.dropped === 1 ? "duplicate" : "duplicates"} dropped)
          </span>
        </div>
      ))}
      {merges.length > 12 && <div className="diff-more">+ {merges.length - 12} more</div>}
    </div>
  );
}

// The change detail of the last committed pass, kept visible after the commit
// (the live review clears on commit) so you can still check the work.
function LastPassReview({ pass, groups }: { pass: number; groups: ChangeGroup[] }) {
  if (groups.length === 0) return null;
  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">What pass {pass} changed (already applied)</p>
      <p className="mapper-intro">
        A record of the last committed pass, so you can still check the work. Use Undo to revert it.
      </p>
      <div className="change-groups">
        {groups.map((g) => {
          const counts = [
            g.cells > 0 ? `${g.cells.toLocaleString()} ${g.cells === 1 ? "cell" : "cells"}` : "",
            g.rows > 0 ? `${g.rows.toLocaleString()} ${g.rows === 1 ? "row" : "rows"} removed` : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div className="change-group" key={g.id}>
              <div className="change-head">
                <span className="change-title">{g.title}</span>
                <span className="change-count">{counts}</span>
              </div>
              {g.merges && g.merges.length > 0 && <MergeList merges={g.merges} />}
              {g.examples.length > 0 && (
                <div className="change-examples">
                  {g.examples.slice(0, 3).map((e, i) => (
                    <div className="change-ex" key={i}>
                      <span className="cell-before">{revealWs(e.before) || "(empty)"}</span>
                      <span className="change-arrow">→</span>
                      {e.after === "" ? (
                        <span className="cell-empty">(empty)</span>
                      ) : (
                        <span className="cell-after">{e.after}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// "What changed" reworked: instead of a flat dump of individual cells, attribute
// changes to the fix that caused them and show a few DISTINCT before->after
// examples per fix (so you see the variety of transformations, not the same one
// repeated). Re-applies each op alone to capture its own changes.
function ChangeReview({ loaded, approved }: { loaded: Loaded; approved: FixSuggestion[] }) {
  const groups = useMemo(() => buildChangeGroups(loaded.dataset, approved), [loaded, approved]);

  const title = "What changed: review before you download";
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (groups.length === 0) return null;

  return (
    <div className="panel panel-pad" style={{ marginTop: 18 }}>
      <p className="section-title">{title}</p>
      <div className="change-groups">
        {groups.map((g) => {
          const isOpen = open.has(g.id);
          const show = isOpen ? g.examples : g.examples.slice(0, 3);
          const counts = [
            g.cells > 0 ? `${g.cells.toLocaleString()} ${g.cells === 1 ? "cell" : "cells"}` : "",
            g.rows > 0 ? `${g.rows.toLocaleString()} ${g.rows === 1 ? "row" : "rows"} removed` : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div className="change-group" key={g.id}>
              <div className="change-head">
                <span className="change-title">{g.title}</span>
                <span className="change-count">{counts}</span>
              </div>
              {g.merges && g.merges.length > 0 && <MergeList merges={g.merges} />}
              {g.examples.length > 0 && (
                <div className="change-examples">
                  {show.map((e, i) => (
                    <div className="change-ex" key={i}>
                      <span className="cell-before">{revealWs(e.before) || "(empty)"}</span>
                      <span className="change-arrow">→</span>
                      {e.after === "" ? (
                        <span className="cell-empty">(empty)</span>
                      ) : (
                        <span className="cell-after">{e.after}</span>
                      )}
                    </div>
                  ))}
                  {g.examples.length > 3 && (
                    <button
                      className="btn tiny"
                      onClick={() =>
                        setOpen((s) => {
                          const n = new Set(s);
                          n.has(g.id) ? n.delete(g.id) : n.add(g.id);
                          return n;
                        })
                      }
                    >
                      {isOpen ? "Show fewer" : `Show all ${g.examples.length} variations`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
