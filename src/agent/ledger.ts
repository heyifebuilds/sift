import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { conditionId, type Basis } from "./definitions";

// The ledger: a record of every number Sift gave. Off unless the person sets
// SIFT_LEDGER to the full path of a JSON Lines file. Each result then carries
// a resultId, and a line is added with the figures, the files they came from
// and the definitions they used. A later check can then say whether a figure
// in a report is one Sift gave, and whether the file has changed since.
//
// The ledger holds numbers, file paths and names of definitions and checks.
// It never holds a value from a cell.

export type LedgerInput = {
  path: string;
  size: number;
  /** A fingerprint of the bytes. Left out over 100 MB, where size and
   * modified time stand in. */
  sha256?: string;
  modified: string;
};

export type LedgerEntry = {
  kind: "sift-result";
  id: string;
  /** When Sift gave the result. Dates the line only; no number depends on it. */
  at: string;
  tool: string;
  version: string;
  inputs: LedgerInput[];
  /** Sources that are not files (a database), by label. */
  sources: string[];
  rules?: { path: string; sha256: string };
  /** unapproved: a proposed definition, tried before anyone approved it. */
  definitions: Array<{ name: string; id: string; unapproved?: true }>;
  /** True when any condition was written for the call, not taken from a definition. */
  writtenForThisCall?: boolean;
  figures: Record<string, number>;
};

/** Hash whole files up to this size. Bigger ones would slow every call. */
const HASH_UP_TO = 100 * 1024 * 1024;
const MAX_FIGURES = 2000;

/** The ledger file, or undefined when the ledger is off. */
export function ledgerPath(): string | undefined {
  const p = (process.env.SIFT_LEDGER ?? "").trim();
  if (p === "") return undefined;
  if (!isAbsolute(p)) throw new Error("SIFT_LEDGER must be the full path of a file, e.g. /Users/you/sift/ledger.jsonl.");
  return resolve(p);
}

const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

export function fingerprint(path: string): LedgerInput | null {
  try {
    const st = statSync(path);
    if (!st.isFile()) return null;
    return {
      path,
      size: st.size,
      ...(st.size <= HASH_UP_TO ? { sha256: sha(readFileSync(path)) } : {}),
      modified: st.mtime.toISOString(),
    };
  } catch {
    return null;
  }
}

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every file a call read, and every database source, found by the argument
 * names Sift uses: file, or source, at the top or one level down. */
function inputsOf(args: Raw): { files: string[]; sources: string[] } {
  const files = new Set<string>();
  const sources = new Set<string>();
  const look = (o: unknown, depth: number) => {
    if (Array.isArray(o)) return o.forEach((x) => look(x, depth));
    if (!isObject(o) || depth > 2) return;
    if (typeof o.file === "string" && o.file !== "") files.add(resolve(o.file));
    if (isObject(o.source)) {
      const s = o.source;
      sources.add(`${String(s.type)}:${String(s.path ?? s.connection ?? "")}${s.table ? `#${String(s.table)}` : " (query)"}`);
    }
    for (const [k, v] of Object.entries(o)) if (k !== "source" && typeof v === "object") look(v, depth + 1);
  };
  look(args, 0);
  return { files: [...files].sort(), sources: [...sources].sort() };
}

/** Every number in a result, by a dotted path. A list of named things (checks,
 * limits) is keyed by name, so "checks.active stale.count" stays readable.
 * Text is never kept, so no cell value can reach the ledger. */
export function figuresOf(result: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  let n = 0;
  const walk = (v: unknown, path: string) => {
    if (n >= MAX_FIGURES) return;
    if (typeof v === "number" && Number.isFinite(v)) {
      if (path !== "") { out[path] = v; n++; }
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        const name = isObject(x) && typeof x.name === "string" && x.name !== "" ? x.name : String(i);
        walk(x, path ? `${path}.${name}` : name);
      });
      return;
    }
    if (isObject(v)) {
      for (const [k, x] of Object.entries(v)) {
        // The condition and the list of IDs are what was asked and which rows:
        // neither is a figure anyone quotes.
        if (k === "condition" || k === "basis" || k === "keys" || (k === "values" && typeof x === "object")) continue;
        walk(x, path ? `${path}.${k}` : k);
      }
    }
  };
  walk(result, "");
  return out;
}

function basesOf(result: unknown): Basis[] {
  const out: Basis[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!isObject(v)) return;
    if (isObject(v.basis) && Array.isArray((v.basis as Raw).definitions)) out.push(v.basis as unknown as Basis);
    for (const [k, x] of Object.entries(v)) if (k !== "basis" && typeof x === "object") walk(x, depth + 1);
  };
  walk(result, 0);
  return out;
}

/** A line counts only when it has the shape Sift writes. Anything else, a
 * half-written line included, is skipped. */
function parseLedger(text: string): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line);
      if (e?.kind !== "sift-result" || typeof e.id !== "string" || !isObject(e.figures)) continue;
      out.push({
        ...e,
        figures: Object.fromEntries(Object.entries(e.figures).filter(([, v]) => typeof v === "number" && Number.isFinite(v))),
        inputs: Array.isArray(e.inputs) ? e.inputs.filter((i: unknown) => isObject(i) && typeof i.path === "string") : [],
        sources: Array.isArray(e.sources) ? e.sources.filter((x: unknown) => typeof x === "string") : [],
        definitions: Array.isArray(e.definitions) ? e.definitions.filter((d: unknown) => isObject(d) && typeof d.name === "string") : [],
        rules: isObject(e.rules) && typeof e.rules.path === "string" ? e.rules : undefined,
      } as LedgerEntry);
    } catch { /* a line Sift didn't write: skip it */ }
  }
  return out;
}

export function readLedger(path: string): LedgerEntry[] {
  return existsSync(path) ? parseLedger(readFileSync(path, "utf8")) : [];
}

/**
 * Record one result. Returns its ID, or undefined when the ledger is off or
 * the result holds no figures. The ID follows from the call, the files' bytes
 * and the figures, so the same question of the same file gives the same ID
 * and is recorded once.
 */
export function record(tool: string, version: string, args: Raw, result: unknown): string | undefined {
  const path = ledgerPath();
  if (!path || !isObject(result)) return undefined;
  const figures = figuresOf(result);
  if (Object.keys(figures).length === 0) return undefined;

  const { files, sources } = inputsOf(args);
  if (files.includes(path)) return undefined; // never record a read of the ledger itself
  const inputs = files.map(fingerprint).filter((x): x is LedgerInput => x !== null);
  const bases = basesOf(result);
  // A proposed definition and an approved one may share a name. Both are
  // kept, so an approved one can never hide that a proposed one was used.
  const definitions = [...new Map(bases.flatMap((b) => b.definitions).map((d) => [`${d.unapproved ? "proposed" : "approved"}:${d.name}`, { name: d.name, id: d.id, ...(d.unapproved ? { unapproved: true as const } : {}) }])).values()];
  const rulesPath = typeof args.rules === "string" ? resolve(args.rules) : undefined;
  const rulesPrint = rulesPath ? fingerprint(rulesPath) : null;

  const id = "r_" + sha(JSON.stringify({
    tool,
    args: conditionId(args),
    inputs: inputs.map((i) => i.sha256 ?? `${i.size}:${i.modified}`),
    sources,
    figures,
  })).slice(0, 10);

  // One read. The first line says whether this is a Sift ledger; a line cut
  // short by a crash is skipped, and never stops the next result being kept.
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  const first = text.split("\n").find((l) => l.trim() !== "");
  if (first !== undefined) {
    let own = false;
    try { own = JSON.parse(first)?.kind === "sift-result"; } catch { own = false; }
    if (!own) throw new Error(`${path} (SIFT_LEDGER) is not a Sift ledger, so Sift won't add to it. Point SIFT_LEDGER at a new file.`);
  }
  if (!parseLedger(text).some((e) => e.id === id)) {
    const entry: LedgerEntry = {
      kind: "sift-result",
      id,
      at: new Date().toISOString(),
      tool,
      version,
      inputs,
      sources,
      ...(rulesPath && rulesPrint?.sha256 ? { rules: { path: rulesPath, sha256: rulesPrint.sha256 } } : {}),
      definitions,
      ...(bases.length ? { writtenForThisCall: bases.some((b) => b.writtenForThisCall) } : {}),
      figures,
    };
    appendFileSync(path, (text === "" || text.endsWith("\n") ? "" : "\n") + JSON.stringify(entry) + "\n");
  }
  return id;
}
