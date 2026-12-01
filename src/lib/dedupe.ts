import type { Dataset } from "./types";
import { fingerprint, isBlank, isEmail, normalizePhone, parseDate } from "./normalize";

// Fuzzy / golden-record dedupe: the part of list-cleaning you genuinely can't do
// by hand. Group rows by a FUZZY key (a fingerprint, a normalised email or
// phone, not just an exact string), then decide which record survives and which
// fields it keeps. Blank keys are never merged (unknowns stay distinct).

export type DedupeKeyMode = "exact" | "fuzzy" | "email" | "phone";
export type DedupeSurvivor = "most_complete" | "most_recent" | "first";

export function dedupeKey(v: string, mode: DedupeKeyMode): string {
  const t = (v ?? "").trim();
  if (t === "") return "";
  // A cut-off value ("james...", "conno…") can't identify anyone: never a key.
  if (/\.\.\.|…/.test(t)) return "";
  switch (mode) {
    case "exact":
      return t.toLowerCase();
    case "fuzzy":
      return fingerprint(t);
    case "email": {
      const e = t.toLowerCase().replace(/\s+/g, "");
      return isEmail(e) ? e : ""; // not a real address: never merges two people
    }
    case "phone":
      return normalizePhone(t); // "" if it isn't a phone -> treated as blank key
  }
}

const completeness = (r: string[]) => r.reduce((n, c) => n + (isBlank(c) ? 0 : 1), 0);

export type DedupeOptions = {
  keyIndex: number;
  mode: DedupeKeyMode;
  survivor: DedupeSurvivor;
  recencyIndex?: number;
  mergeFields: boolean;
  /** Per-group, per-column value picks from the merge review (group key ->
   * column index -> value). Applied to the surviving row last, so a human
   * choice always beats the automatic rule. */
  overrides?: Map<string, Map<number, string>>;
};

type GroupInfo = { key: string; idxs: number[]; survivor: number };

// Group rows by key and pick each group's survivor. Shared by the apply path
// and the review path so what you review is exactly what a merge would do.
function buildGroups(ds: Dataset, opts: DedupeOptions): GroupInfo[] {
  const groups = new Map<string, number[]>();
  ds.rows.forEach((r, i) => {
    const k = dedupeKey(r[opts.keyIndex] ?? "", opts.mode);
    if (k === "") return; // blank/unparseable key -> never merge
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(i);
  });

  const dateOf = (i: number): string => {
    if (opts.recencyIndex == null) return "";
    const p = parseDate(ds.rows[i][opts.recencyIndex] ?? "", true);
    return p ? p.iso : "";
  };

  const out: GroupInfo[] = [];
  for (const [key, idxs] of groups) {
    if (idxs.length < 2) continue;
    let best = idxs[0];
    if (opts.survivor === "most_complete") {
      for (const i of idxs) if (completeness(ds.rows[i]) > completeness(ds.rows[best])) best = i;
    } else if (opts.survivor === "most_recent" && opts.recencyIndex != null) {
      for (const i of idxs) if (dateOf(i) > dateOf(best)) best = i;
    }
    out.push({ key, idxs, survivor: best });
  }
  return out;
}

// The row a group would produce: survivor, plus golden-record blank-fill, plus
// any human per-field overrides.
function mergedRow(ds: Dataset, g: GroupInfo, opts: DedupeOptions): string[] {
  const row = ds.rows[g.survivor].slice();
  if (opts.mergeFields) {
    for (let c = 0; c < row.length; c++) {
      if (isBlank(row[c] ?? "")) {
        for (const i of g.idxs) {
          const v = ds.rows[i][c] ?? "";
          if (!isBlank(v)) {
            row[c] = v;
            break;
          }
        }
      }
    }
  }
  const picks = opts.overrides?.get(g.key);
  if (picks) for (const [c, v] of picks) row[c] = v;
  return row;
}

export function fuzzyDedupe(
  ds: Dataset,
  opts: DedupeOptions,
): { dataset: Dataset; removed: number; groups: number } {
  const groupList = buildGroups(ds, opts);
  const drop = new Set<number>();
  const merged = new Map<number, string[]>();
  for (const g of groupList) {
    merged.set(g.survivor, mergedRow(ds, g, opts));
    for (const i of g.idxs) if (i !== g.survivor) drop.add(i);
  }
  const rows = ds.rows.map((r, i) => merged.get(i) ?? r).filter((_, i) => !drop.has(i));
  return { dataset: { columns: ds.columns, rows }, removed: drop.size, groups: groupList.length };
}

// --- Merge review (golden-record picker) ------------------------------------
// For each group, the fields where the duplicate rows genuinely DISAGREE
// (more than one distinct non-blank value), with what the automatic rule would
// keep. The UI shows these so a human can pick per field before merging;
// their picks come back through DedupeOptions.overrides.
export type MergeConflict = {
  key: string;
  /** The key column's surviving value, for display. */
  keyDisplay: string;
  rowCount: number;
  fields: { col: number; values: string[]; chosen: string }[];
};

export function reviewDedupe(ds: Dataset, opts: DedupeOptions, maxGroups = 40): MergeConflict[] {
  const out: MergeConflict[] = [];
  for (const g of buildGroups(ds, opts)) {
    const auto = mergedRow(ds, g, { ...opts, overrides: undefined });
    const fields: MergeConflict["fields"] = [];
    for (let c = 0; c < ds.columns.length; c++) {
      const distinct = new Set(
        g.idxs.map((i) => (ds.rows[i][c] ?? "").trim()).filter((v) => v !== ""),
      );
      if (distinct.size > 1) {
        fields.push({ col: c, values: [...distinct], chosen: auto[c] ?? "" });
      }
    }
    if (fields.length > 0) {
      out.push({
        key: g.key,
        keyDisplay: ds.rows[g.survivor][opts.keyIndex] ?? g.key,
        rowCount: g.idxs.length,
        fields,
      });
      if (out.length >= maxGroups) break;
    }
  }
  return out;
}
