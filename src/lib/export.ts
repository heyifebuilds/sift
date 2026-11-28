import Papa from "papaparse";
import type { Dataset } from "./types";

export function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function baseName(original: string): string {
  return original.replace(/\.[^.]+$/, "");
}

export function downloadCsv(ds: Dataset, originalName: string) {
  const csv = Papa.unparse([ds.columns, ...ds.rows]);
  triggerDownload(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
    `${baseName(originalName)}-cleaned.csv`,
  );
}

// Download a dataset as CSV with an exact filename (used for accounts/contacts).
export function downloadCsvNamed(ds: Dataset, filename: string) {
  const csv = Papa.unparse([ds.columns, ...ds.rows]);
  triggerDownload(new Blob([csv], { type: "text/csv;charset=utf-8" }), filename);
}

export async function downloadXlsx(ds: Dataset, originalName: string) {
  const XLSX = await import("xlsx"); // loaded only when exporting Excel
  const ws = XLSX.utils.aoa_to_sheet([ds.columns, ...ds.rows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Cleaned");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" });
  triggerDownload(
    new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    `${baseName(originalName)}-cleaned.xlsx`,
  );
}
