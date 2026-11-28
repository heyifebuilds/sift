import type { Dataset } from "./types";

// Lookup / left join: enrich the working file by matching one of its columns
// against a second file and pulling in columns from it. The VLOOKUP people drop
// into Excel for, but as a guided, no-formula step. Every left row is kept;
// unmatched rows get blank values in the new columns (a left join).

export type JoinResult = {
  dataset: Dataset;
  matched: number;
  unmatched: number;
};

export function joinDatasets(
  left: Dataset,
  right: Dataset,
  leftKey: number,
  rightKey: number,
  bringCols: number[],
  opts: { caseInsensitive: boolean },
): JoinResult {
  const norm = (v: string) => {
    const t = (v ?? "").trim();
    return opts.caseInsensitive ? t.toLowerCase() : t;
  };

  // Build the lookup table from the right file (first match wins on duplicates).
  const lookup = new Map<string, string[]>();
  for (const r of right.rows) {
    const k = norm(r[rightKey] ?? "");
    if (k !== "" && !lookup.has(k)) lookup.set(k, r);
  }

  // New column names, suffixed if they'd clash with an existing left column.
  const finalNames = bringCols.map((ci) => {
    const name = right.columns[ci] ?? `Column ${ci + 1}`;
    return left.columns.includes(name) ? `${name} (lookup)` : name;
  });

  let matched = 0;
  const rows = left.rows.map((r) => {
    const k = norm(r[leftKey] ?? "");
    const hit = k !== "" ? lookup.get(k) : undefined;
    if (hit) matched++;
    const extra = bringCols.map((ci) => (hit ? (hit[ci] ?? "") : ""));
    return [...r, ...extra];
  });

  return {
    dataset: { columns: [...left.columns, ...finalNames], rows },
    matched,
    unmatched: left.rows.length - matched,
  };
}
