import Papa from "papaparse";
import { safeCell } from "./formula";
import { triggerDownload } from "./export";
import type { Outlier } from "./outliers";
import type { Scorecard } from "./profile";
import type { ColumnProfile, FixSuggestion } from "./types";

// Exports: the column profile and outliers as plain CSV (so they drop into a
// spreadsheet), plus a single self-contained HTML "data hygiene report" that
// bundles the scorecard, summary, profile, outliers and suggested fixes into one
// shareable, printable document.

function base(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

export function profileToCsv(profiles: ColumnProfile[]): string {
  const rows = profiles.map((p) => ({
    Column: safeCell(p.name),
    Type: p.inferredType,
    "Missing %": p.missingPct,
    Distinct: p.distinct,
    "Whitespace issues": p.whitespaceCount,
    "Case variants": p.caseVariantCount,
    "Blank tokens": p.blankTokenCount,
    "Date formats": p.dateFormatCount,
  }));
  return Papa.unparse(rows);
}

export function outliersToCsv(outliers: Outlier[]): string {
  const rows = outliers.map((o) => ({
    Row: o.rowIndex + 2,
    Column: safeCell(o.colName),
    Value: safeCell(o.value),
    Reason: o.reason,
  }));
  return Papa.unparse(rows);
}

export function downloadProfileCsv(profiles: ColumnProfile[], fileName: string) {
  triggerDownload(
    new Blob([profileToCsv(profiles)], { type: "text/csv;charset=utf-8" }),
    `${base(fileName)}-column-profile.csv`,
  );
}

export function downloadOutliersCsv(outliers: Outlier[], fileName: string) {
  triggerDownload(
    new Blob([outliersToCsv(outliers)], { type: "text/csv;charset=utf-8" }),
    `${base(fileName)}-outliers.csv`,
  );
}

function esc(s: string | number): string {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export type ReportInput = {
  fileName: string;
  generatedAt: string;
  scorecard: Scorecard;
  summary: string;
  profiles: ColumnProfile[];
  outliers: Outlier[];
  suggestions: FixSuggestion[];
};

// Black-on-white editorial document: practical to print or save as PDF, while
// keeping the same Swiss type treatment as the app.
export function buildHygieneReportHtml(input: ReportInput): string {
  const { fileName, generatedAt, scorecard, summary, profiles, outliers, suggestions } = input;

  const profileRows = profiles
    .map(
      (p) => `<tr>
        <td>${esc(p.name)}</td>
        <td class="dim">${esc(p.inferredType)}</td>
        <td class="num">${esc(p.missingPct)}%</td>
        <td class="num">${esc(p.distinct)}</td>
        <td class="num">${esc(p.whitespaceCount + p.caseVariantCount + p.blankTokenCount)}</td>
      </tr>`,
    )
    .join("");

  // Cap the embedded outlier table: a messy file can carry 100k+ outliers, and
  // dumping all of them turns this printable report into a multi-megabyte,
  // unusable document. Show the first N and point to the full CSV export.
  const OUTLIER_REPORT_CAP = 500;
  const shownOutliers = outliers.slice(0, OUTLIER_REPORT_CAP);
  const outlierRows =
    outliers.length === 0
      ? `<tr><td colspan="4" class="dim">No outliers detected.</td></tr>`
      : shownOutliers
          .map(
            (o) => `<tr>
        <td class="num">${esc(o.rowIndex + 2)}</td>
        <td>${esc(o.colName)}</td>
        <td>${esc(o.value)}</td>
        <td class="dim">${esc(o.reason)}</td>
      </tr>`,
          )
          .join("") +
        (outliers.length > OUTLIER_REPORT_CAP
          ? `<tr><td colspan="4" class="dim">Showing the first ${OUTLIER_REPORT_CAP.toLocaleString()} of ${outliers.length.toLocaleString()}. Use "Export CSV" in the outliers log for the full list.</td></tr>`
          : "");

  const fixRows = suggestions
    .map(
      (s) => `<tr>
        <td>${esc(s.title.replace(/[“”]/g, '"'))}</td>
        <td class="num">${esc(s.affected)}</td>
        <td class="dim">${s.scope === "row" ? "rows" : "cells"}</td>
      </tr>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<title>Data hygiene report — ${esc(fileName)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; color: #111; background: #fff; margin: 0; padding: 56px 48px; max-width: 900px; -webkit-print-color-adjust: exact; }
  .lbl { font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: #888; margin: 0 0 14px; }
  h1 { font-size: 26px; font-weight: 400; letter-spacing: -0.02em; margin: 0 0 4px; }
  .meta { color: #888; font-size: 13px; margin: 0 0 28px; }
  hr { border: none; border-top: 1px solid #e3e3e3; margin: 30px 0; }
  .score { display: flex; align-items: baseline; gap: 16px; margin: 0 0 22px; }
  .score .n { font-size: 64px; font-weight: 400; letter-spacing: -0.04em; line-height: 0.8; }
  .stats { display: flex; gap: 36px; margin: 0 0 6px; }
  .stat .v { font-size: 22px; } .stat .k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #888; margin-top: 4px; }
  p.summary { font-size: 15px; line-height: 1.7; color: #333; max-width: 720px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 6px; }
  th { text-align: left; font-weight: 400; font-size: 10px; text-transform: uppercase; letter-spacing: 0.1em; color: #999; border-bottom: 1px solid #111; padding: 8px 10px; }
  td { padding: 8px 10px; border-bottom: 1px solid #ededed; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.dim { color: #999; }
  .foot { color: #aaa; font-size: 11px; text-transform: uppercase; letter-spacing: 0.12em; margin-top: 40px; }
  @media print { body { padding: 24px; } }
</style></head>
<body>
  <p class="lbl">Data hygiene report</p>
  <h1>${esc(fileName)}</h1>
  <p class="meta">${esc(scorecard.rows.toLocaleString())} rows × ${esc(scorecard.columns)} columns · generated ${esc(generatedAt)}</p>

  <div class="score">
    <span class="n">${esc(scorecard.score)}</span>
    <div><div class="stat"><span class="v">Grade ${esc(scorecard.grade)}</span></div><div class="k" style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#888;margin-top:4px;">Hygiene score</div></div>
  </div>
  <div class="stats">
    <div class="stat"><div class="v">${esc(scorecard.totalIssues.toLocaleString())}</div><div class="k">issues</div></div>
    <div class="stat"><div class="v">${esc(scorecard.duplicateRows)}</div><div class="k">duplicate rows</div></div>
    <div class="stat"><div class="v">${esc(scorecard.emptyRows)}</div><div class="k">empty rows</div></div>
    <div class="stat"><div class="v">${esc(outliers.length)}</div><div class="k">outliers</div></div>
  </div>

  <hr/>
  <p class="lbl">Summary</p>
  <p class="summary">${esc(summary)}</p>

  <hr/>
  <p class="lbl">Column profile</p>
  <table><thead><tr><th>Column</th><th>Type</th><th>Missing</th><th>Distinct</th><th>Issues</th></tr></thead><tbody>${profileRows}</tbody></table>

  <hr/>
  <p class="lbl">Suggested fixes</p>
  <table><thead><tr><th>Fix</th><th>Affected</th><th></th></tr></thead><tbody>${fixRows}</tbody></table>

  <hr/>
  <p class="lbl">Outliers log</p>
  <table><thead><tr><th>Row</th><th>Column</th><th>Value</th><th>Reason</th></tr></thead><tbody>${outlierRows}</tbody></table>

  <p class="foot">Generated with <a href="https://siftdata.app/" style="color:inherit">Sift (siftdata.app)</a> · deterministic · your data never left your device</p>
</body></html>`;
}

export function downloadHygieneReport(input: ReportInput) {
  triggerDownload(
    new Blob([buildHygieneReportHtml(input)], { type: "text/html;charset=utf-8" }),
    `${base(input.fileName)}-hygiene-report.html`,
  );
}
