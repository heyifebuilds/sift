// Where Sift writes its files.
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
