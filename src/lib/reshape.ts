import type { Dataset } from "./types";

// SQL-like reshaping scoped to import prep: remap values to a target's allowed
// set (CASE / find-replace), filter rows (WHERE), and append a second file
// (UNION). Each is pure and returns counts so the UI can preview before commit.

// --- Add a constant column -------------------------------------------------
// Stamp every row with the same value, e.g. tag a whole event list with
// "Lead Source = SaaStr 2026 booth" or "Event Date = 2026-06-15" before import.
// Bread-and-butter for field-marketing list prep.
export function addConstantColumn(
  ds: Dataset,
  name: string,
  value: string,
): { dataset: Dataset; added: number } {
  const columns = [...ds.columns, name];
  const rows = ds.rows.map((r) => [...r, value]);
  return { dataset: { columns, rows }, added: rows.length };
}

// --- Value mapping (CASE) --------------------------------------------------
// Map source values in one column to the values a target system expects, e.g.
// "active" -> "Active", "cust" -> "Customer". Turns the readiness check from
// "this value isn't allowed" into an actual fix.
export function applyValueMap(
  ds: Dataset,
  colIndex: number,
  mapping: Record<string, string>,
): { dataset: Dataset; changed: number } {
  let changed = 0;
  const rows = ds.rows.map((r) => {
    const v = r[colIndex] ?? "";
    if (Object.prototype.hasOwnProperty.call(mapping, v) && mapping[v] !== v) {
      changed++;
      const nr = [...r];
      nr[colIndex] = mapping[v];
      return nr;
    }
    return r;
  });
  return { dataset: { ...ds, rows }, changed };
}

// --- Filter rows (WHERE) ---------------------------------------------------
export type FilterOp =
  | "is"
  | "is_not"
  | "contains"
  | "not_contains"
  | "is_empty"
  | "is_not_empty";

export function filterRows(
  ds: Dataset,
  colIndex: number,
  op: FilterOp,
  value: string,
  opts: { caseInsensitive: boolean },
  mode: "keep" | "drop",
): { dataset: Dataset; kept: number; removed: number } {
  const norm = (s: string) => {
    const t = (s ?? "").trim();
    return opts.caseInsensitive ? t.toLowerCase() : t;
  };
  const target = norm(value);
  const test = (cell: string): boolean => {
    const c = norm(cell);
    switch (op) {
      case "is":
        return c === target;
      case "is_not":
        return c !== target;
      case "contains":
        return target !== "" && c.includes(target);
      case "not_contains":
        return target === "" ? true : !c.includes(target);
      case "is_empty":
        return c === "";
      case "is_not_empty":
        return c !== "";
    }
  };
  const rows = ds.rows.filter((r) => {
    const matches = test(r[colIndex] ?? "");
    return mode === "keep" ? matches : !matches;
  });
  return { dataset: { ...ds, rows }, kept: rows.length, removed: ds.rows.length - rows.length };
}

// --- Numeric range filter (extract by score) -------------------------------
// Keep rows whose numeric value in a column falls within [min, max]. Either
// bound can be null (open-ended). Non-numeric cells are dropped.
export function filterNumericRange(
  ds: Dataset,
  colIndex: number,
  min: number | null,
  max: number | null,
): { dataset: Dataset; kept: number; removed: number } {
  const rows = ds.rows.filter((r) => {
    const n = parseFloat((r[colIndex] ?? "").replace(/[^0-9.\-]/g, ""));
    if (Number.isNaN(n)) return false;
    if (min != null && n < min) return false;
    if (max != null && n > max) return false;
    return true;
  });
  return { dataset: { ...ds, rows }, kept: rows.length, removed: ds.rows.length - rows.length };
}

// --- Append / union --------------------------------------------------------
// Stack a second file underneath, aligning its columns to this file by name
// (case-insensitive). Columns this file doesn't have are dropped; columns the
// extra file lacks come through blank. Keeps a single, consistent shape.
export function appendDataset(
  base: Dataset,
  extra: Dataset,
): { dataset: Dataset; added: number } {
  const idx = base.columns.map((bc) =>
    extra.columns.findIndex((ec) => ec.toLowerCase().trim() === bc.toLowerCase().trim()),
  );
  const mapped = extra.rows.map((r) => idx.map((i) => (i >= 0 ? (r[i] ?? "") : "")));
  return {
    dataset: { columns: base.columns, rows: [...base.rows, ...mapped] },
    added: mapped.length,
  };
}

// --- Header cleanup ---------------------------------------------------------
// Headers are the first thing a CRM import validates, and exports routinely
// carry padded, blank, or duplicated ones. Trim/collapse whitespace, name blank
// headers, and suffix duplicates so every column is addressable.
export type HeaderChange = { index: number; before: string; after: string };

export function tidyHeaders(ds: Dataset): { dataset: Dataset; changes: HeaderChange[] } {
  const seen = new Map<string, number>();
  const changes: HeaderChange[] = [];
  const columns = ds.columns.map((c, i) => {
    let name = (c ?? "").replace(/\s+/g, " ").trim();
    if (name === "") name = `Column ${i + 1}`;
    const key = name.toLowerCase();
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    if (n > 0) name = `${name} (${n + 1})`;
    if (name !== c) changes.push({ index: i, before: c, after: name });
    return name;
  });
  return { dataset: { columns, rows: ds.rows }, changes };
}
