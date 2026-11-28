import type { Dataset, FixOp } from "./types";
import { applyOps } from "./fixes";
import { addConstantColumn, applyValueMap, filterNumericRange, filterRows, tidyHeaders, type FilterOp } from "./reshape";
import { fuzzyDedupe, type DedupeKeyMode, type DedupeSurvivor } from "./dedupe";
import { applyScoring, type ScoreRule } from "./scoring";
import { isPrivateMode } from "./settings";

// A pipeline is the full sequence of actions taken on a file (clean + reshape +
// score), serialised by COLUMN NAME so it survives reordering, saved to
// localStorage and replayed on the next file. This is what turns Sift from a
// one-off tool into a monthly habit: clean this month's list, save the steps,
// re-run them next month. Steps that need a second file (join/append) can't be
// replayed standalone, so they're recorded as "unsupported" and skipped.

export type PipelineStep =
  | { kind: "clean"; ops: { type: FixOp["type"]; column: string | null; params?: Record<string, unknown> }[] }
  | { kind: "combine"; columns: string[]; sep: string; name: string }
  | { kind: "split"; column: string; delimiter: string; names: string[] }
  | { kind: "value_map"; column: string; mapping: Record<string, string> }
  | { kind: "filter"; column: string; op: FilterOp; value: string; ci: boolean; mode: "keep" | "drop" }
  | { kind: "constant"; name: string; value: string }
  | { kind: "tidy_headers" }
  | {
      kind: "dedupe";
      column: string;
      mode: DedupeKeyMode;
      survivor: DedupeSurvivor;
      recencyColumn?: string;
      mergeFields: boolean;
    }
  | { kind: "score"; rules: ScoreRule[] }
  | { kind: "extract"; column: string; min: number | null; max: number | null }
  | { kind: "unsupported"; label: string };

const idx = (ds: Dataset, name: string) => ds.columns.indexOf(name);

export type ReplayResult = { dataset: Dataset; applied: number; skipped: string[] };

export function replayPipeline(ds: Dataset, steps: PipelineStep[]): ReplayResult {
  let cur = ds;
  let applied = 0;
  const skipped: string[] = [];
  for (const step of steps) {
    try {
      switch (step.kind) {
        case "clean": {
          const ops: FixOp[] = step.ops
            .map((o, i) => ({
              id: `p${i}`,
              type: o.type,
              columnIndex: o.column == null ? null : idx(cur, o.column),
              params: o.params,
            }))
            .filter((o) => o.columnIndex !== -1);
          cur = applyOps(cur, ops).dataset;
          applied++;
          break;
        }
        case "combine": {
          const idxs = step.columns.map((c) => idx(cur, c));
          if (idxs.some((i) => i < 0)) {
            skipped.push(`combine → ${step.name}`);
            break;
          }
          cur = {
            columns: [...cur.columns, step.name],
            rows: cur.rows.map((r) => [
              ...r,
              idxs
                .map((i) => (r[i] ?? "").trim())
                .filter((v) => v !== "")
                .join(step.sep),
            ]),
          };
          applied++;
          break;
        }
        case "split": {
          const si = idx(cur, step.column);
          if (si < 0) {
            skipped.push(`split ${step.column}`);
            break;
          }
          const n = step.names.length;
          cur = {
            columns: [...cur.columns, ...step.names],
            rows: cur.rows.map((r) => {
              const v = (r[si] ?? "").trim().replace(/\s+/g, " ");
              const parts = v === "" ? [] : v.split(step.delimiter).map((p) => p.trim());
              const out: string[] = [];
              for (let k = 0; k < n; k++)
                out.push(k < n - 1 ? (parts[k] ?? "") : parts.slice(n - 1).join(step.delimiter).trim());
              return [...r, ...out];
            }),
          };
          applied++;
          break;
        }
        case "value_map": {
          const ci = idx(cur, step.column);
          if (ci < 0) {
            skipped.push(`value map ${step.column}`);
            break;
          }
          cur = applyValueMap(cur, ci, step.mapping).dataset;
          applied++;
          break;
        }
        case "filter": {
          const ci = idx(cur, step.column);
          if (ci < 0) {
            skipped.push(`filter ${step.column}`);
            break;
          }
          cur = filterRows(cur, ci, step.op, step.value, { caseInsensitive: step.ci }, step.mode).dataset;
          applied++;
          break;
        }
        case "constant": {
          cur = addConstantColumn(cur, step.name, step.value).dataset;
          applied++;
          break;
        }
        case "tidy_headers": {
          cur = tidyHeaders(cur).dataset;
          applied++;
          break;
        }
        case "dedupe": {
          const ci = idx(cur, step.column);
          if (ci < 0) {
            skipped.push(`dedupe ${step.column}`);
            break;
          }
          const ri = step.recencyColumn ? idx(cur, step.recencyColumn) : -1;
          cur = fuzzyDedupe(cur, {
            keyIndex: ci,
            mode: step.mode,
            survivor: step.survivor,
            recencyIndex: ri >= 0 ? ri : undefined,
            mergeFields: step.mergeFields,
          }).dataset;
          applied++;
          break;
        }
        case "score": {
          cur = applyScoring(cur, step.rules, undefined, undefined, Date.now()).dataset;
          applied++;
          break;
        }
        case "extract": {
          const ci = idx(cur, step.column);
          if (ci < 0) {
            skipped.push(`extract ${step.column}`);
            break;
          }
          cur = filterNumericRange(cur, ci, step.min, step.max).dataset;
          applied++;
          break;
        }
        case "unsupported":
          skipped.push(step.label);
          break;
      }
    } catch {
      skipped.push(step.kind);
    }
  }
  return { dataset: cur, applied, skipped };
}

// --- Saved pipeline store (localStorage; in-memory in private mode) ---------
export type SavedPipeline = { name: string; steps: PipelineStep[] };
const KEY = "sift.pipelines.v1";
let mem: SavedPipeline[] = [];

export function listPipelines(): SavedPipeline[] {
  if (isPrivateMode()) return mem;
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}
export function savePipeline(p: SavedPipeline): void {
  const next = [...listPipelines().filter((x) => x.name !== p.name), p];
  if (isPrivateMode()) mem = next;
  else localStorage.setItem(KEY, JSON.stringify(next));
}
export function deletePipeline(name: string): void {
  const next = listPipelines().filter((x) => x.name !== name);
  if (isPrivateMode()) mem = next;
  else localStorage.setItem(KEY, JSON.stringify(next));
}
