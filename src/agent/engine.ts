import { statSync } from "node:fs";
import { resolve } from "node:path";
import type { Source } from "./duck";
import { tableKind } from "./read";

// Which engine counts, and what one input is. Shared by the MCP tools, the
// check and the command line, so they all pick the same way.

export type Engine = "memory" | "duckdb";
export type EngineChoice = Engine | "auto";
export type Input = { file?: string; source?: Source };

const BIG_FILE_BYTES = 100 * 1024 * 1024;

/** Databases need DuckDB; CSV and Parquet files over 100 MB use it on "auto";
 * everything else reads into memory. */
export function pickEngine(asked: unknown, inputs: Input[]): Engine {
  const choice = asked ?? "auto";
  if (choice !== "auto" && choice !== "memory" && choice !== "duckdb") throw new Error("engine must be auto, memory or duckdb.");
  const hasDatabase = inputs.some((i) => i.source);
  if (choice === "memory" && hasDatabase) throw new Error("Database sources need the duckdb engine.");
  if (choice !== "auto") return choice;
  if (hasDatabase) return "duckdb";
  const big = inputs.some((i) => {
    if (!i.file) return false;
    const kind = tableKind(i.file);
    if (kind !== "csv" && kind !== "parquet") return false;
    try {
      return statSync(i.file).size > BIG_FILE_BYTES;
    } catch {
      return false;
    }
  });
  return big ? "duckdb" : "memory";
}

/** One input: a file path or a database source, exactly one. Paths made absolute. */
export function readInput(obj: Record<string, unknown>, label: string): Input {
  const file = obj.file;
  const source = obj.source;
  if ((file === undefined || file === "") === (source === undefined)) {
    throw new Error(`${label} needs a file or a source, one of the two.`);
  }
  if (source !== undefined) {
    if (typeof source !== "object" || source === null) throw new Error(`${label}.source must be an object.`);
    const src = { ...(source as Record<string, unknown>) } as Source & { path?: string };
    if (typeof src.path === "string") src.path = resolve(src.path);
    return { source: src };
  }
  if (typeof file !== "string") throw new Error(`${label}.file must be a string.`);
  return { file: resolve(file) };
}

export const toSource = (i: Input): Source => i.source ?? { type: "file", path: i.file! };
