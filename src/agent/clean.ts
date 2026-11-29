// siftdata clean: list, then delete, the files Sift wrote in one folder.
// Only names Sift gives its own files match, only in that folder (never in
// folders inside it), and nothing is deleted without --yes.
import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";

/** <name>.sift-<kind>-<8 hex tag>[.receipt.json|.changes.csv|.flagged.csv|.<ext>] */
export const SIFT_FILE = /\.sift-[a-z_]+-[0-9a-f]{8}(\.receipt\.json|\.changes\.csv|\.flagged\.csv|\.[A-Za-z0-9]+)?$/;

export type CleanResult = {
  folder: string;
  files: Array<{ name: string; bytes: number; ageDays: number }>;
  totalBytes: number;
  deleted: boolean;
  /** Files Sift wrote that were left because they are newer than olderThanDays. */
  keptNewer: number;
};

export function cleanFolder(folder: string, options: { yes?: boolean; olderThanDays?: number; now?: number } = {}): CleanResult {
  const dir = resolve(folder);
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    throw new Error(`No folder at ${dir}.`);
  }
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder.`);
  const now = options.now ?? Date.now();
  const files: CleanResult["files"] = [];
  let keptNewer = 0;
  for (const name of readdirSync(dir).sort()) {
    if (!SIFT_FILE.test(name)) continue;
    const f = lstatSync(join(dir, name));
    if (!f.isFile()) continue; // never a link or a folder
    const ageDays = Math.floor((now - f.mtimeMs) / 86_400_000);
    if (options.olderThanDays !== undefined && ageDays < options.olderThanDays) {
      keptNewer++;
      continue;
    }
    files.push({ name, bytes: f.size, ageDays });
  }
  if (options.yes) for (const f of files) unlinkSync(join(dir, f.name));
  return { folder: dir, files, totalBytes: files.reduce((n, f) => n + f.bytes, 0), deleted: options.yes === true, keptNewer };
}

export function renderClean(r: CleanResult): string {
  const kb = (b: number) => `${Math.max(1, Math.round(b / 1024))} KB`;
  const lines = [`Sift files in ${r.folder}: ${r.files.length}`];
  for (const f of r.files) lines.push(`  ${f.name}  ${kb(f.bytes)}  ${f.ageDays} day${f.ageDays === 1 ? "" : "s"} old`);
  if (r.keptNewer) lines.push(`Left ${r.keptNewer} newer file${r.keptNewer === 1 ? "" : "s"}.`);
  if (r.files.length === 0) lines.push("Nothing to delete.");
  else if (r.deleted) lines.push(`Deleted ${r.files.length} file${r.files.length === 1 ? "" : "s"} (${kb(r.totalBytes)}).`);
  else lines.push("Nothing deleted yet. Run again with --yes to delete these files. Undo needs a receipt, so only clean a job you are done with.");
  return lines.join("\n") + "\n";
}
