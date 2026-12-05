// Where Sift writes its files, and how a receipt can leave the values out.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

/**
 * The folder for a job's files: the outputDir passed to the tool, else the
 * SIFT_OUTPUT_DIR environment variable, else next to the input.
 */
export function outputDir(inputPath: string, override?: string): string {
  const chosen = override ?? process.env.SIFT_OUTPUT_DIR ?? "";
  if (chosen.trim() === "") return dirname(resolve(inputPath));
  const name = override !== undefined ? "outputDir" : "SIFT_OUTPUT_DIR";
  if (chosen.split(/[\\/]/).includes("..")) throw new Error(`${name} can't use .. to climb out of a folder. Give the folder's full path. Nothing was written.`);
  if (!isAbsolute(chosen)) throw new Error(`${name} must be an absolute path, e.g. /Users/you/sift-output. Nothing was written.`);
  mkdirSync(chosen, { recursive: true });
  if (!statSync(chosen).isDirectory()) throw new Error(`${name} (${chosen}) is not a folder. Nothing was written.`);
  return chosen;
}

/** Masked receipts: the maskReceipt option, else SIFT_MASK_RECEIPTS=1. */
export function maskReceipts(option?: boolean): boolean {
  return option ?? process.env.SIFT_MASK_RECEIPTS === "1";
}

export const newSalt = (): string => randomBytes(16).toString("hex");

/**
 * A masked value: SHA-256 of the receipt's own salt and the trimmed value.
 * It hides the value from anyone reading the receipt, but someone who already
 * knows a value can test whether it is there, so it is not encryption.
 */
export function maskValue(salt: string, value: string): string {
  return createHash("sha256").update(`${salt}\n${value.trim()}`, "utf8").digest("hex");
}
