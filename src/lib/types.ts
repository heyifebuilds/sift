// Core data model for Sift.
//
// Everything is kept as strings while cleaning. Spreadsheets are inherently
// untyped text, and treating every cell as a string keeps the transforms
// deterministic and lossless — we never silently coerce "007" into 7.

export type Dataset = {
  columns: string[];
  rows: string[][];
  /** Things about how the file was read that the person should know: other
   * sheets not read, a non-UTF-8 encoding. */
  notes?: string[];
};

export type InferredType =
  | "empty"
  | "number"
  | "date"
  | "email"
  | "phone"
  | "country"
  | "postcode"
  | "boolean"
  | "text";

export type ColumnProfile = {
  index: number;
  name: string;
  inferredType: InferredType;
  total: number; // number of data rows
  missing: number; // blank / blank-like cells
  missingPct: number;
  distinct: number;
  /** Cells with leading/trailing or doubled internal whitespace. */
  whitespaceCount: number;
  /** A value that appears under more than one casing (e.g. "London" / "LONDON"). */
  caseVariantCount: number;
  /** Cells holding a blank-like token such as N/A, NULL, "-". */
  blankTokenCount: number;
  /** For date columns: how many distinct surface formats were seen. */
  dateFormatCount: number;
  /** A few example raw values, for display. */
  samples: string[];
};

// A fix is a serializable operation. The set of approved operations IS the
// "recipe" we will later save and replay — so the shape is deliberately plain
// data, no closures.
export type FixType =
  | "trim_whitespace"
  | "standardize_case"
  | "standardize_country"
  | "canonicalize_names"
  | "fix_emails"
  | "fix_mojibake"
  | "normalize_phone"
  | "unify_us_phones"
  | "normalize_postcode"
  | "standardize_numbers"
  | "expand_scientific"
  | "strip_currency"
  | "strip_citations"
  | "cluster_values"
  | "map_values"
  | "normalize_url"
  | "normalize_blanks"
  | "normalize_dates"
  | "remove_empty_rows"
  | "dedupe_rows"
  | "dedupe_by_key";

export type FixOp = {
  id: string;
  type: FixType;
  /** Column the op targets, or null for whole-table ops. */
  columnIndex: number | null;
  params?: Record<string, unknown>;
};

export type FixSuggestion = {
  op: FixOp;
  title: string;
  description: string;
  /** Cells changed (cell ops) or rows removed (row ops) if applied. */
  affected: number;
  scope: "cell" | "row";
  /** Needs an explicit individual opt-in (e.g. nickname canonicalisation):
   * excluded from "Approve all" and from any derived/virtual pass. */
  optIn?: boolean;
};

export type CellChange = {
  rowIndex: number;
  colIndex: number;
  before: string;
  after: string;
  fixId: string;
};

export type RemovedRow = {
  rowIndex: number;
  values: string[];
  reason: string;
  fixId: string;
};

export type ApplyResult = {
  dataset: Dataset;
  cellChanges: CellChange[];
  removedRows: RemovedRow[];
};
