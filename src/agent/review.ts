import { existsSync, readFileSync } from "node:fs";
import { countTable, type CountRequest } from "./count";
import { expandCondition } from "./definitions";
import { clean } from "./describe";
import { pickEngine, toSource } from "./engine";
import { listProposals, parseProposals, textPrint, type ProposalItem, type Seen } from "./proposals";
import { parseRules } from "./rules";
import type { Rules } from "./types";

// What a person sees before approving: each proposal in plain English, how it
// compares with the rules file, and its count on a real file.

export type ReviewItem = ProposalItem & {
  /** On the data file: rows a definition counts, or rows that break a rule. */
  count?: { count: number; of: number; sharePct: string; what: string; warnings: string[] };
  /** Why there is no count. */
  countNote?: string;
};

export type Review = {
  proposalsFile: string;
  rulesFile: string;
  rulesFileExists: boolean;
  dataFile: string | null;
  items: ReviewItem[];
  /** Fingerprints of the two files as read here, so approve can tell if
   * either changes before it writes. */
  seen: Seen;
};

export async function review(proposalsFile: string, rulesFile: string, dataFile?: string, asOf?: string): Promise<Review> {
  // Each file is read once. What is shown and what is fingerprinted are the same text.
  const read = (path: string, what: string) => {
    try { return readFileSync(path, "utf8"); } catch { throw new Error(`Could not read the ${what} at ${path}.`); }
  };
  const rulesFileExists = existsSync(rulesFile);
  const rulesText = rulesFileExists ? read(rulesFile, "rules file") : null;
  const rules: Rules = rulesText === null ? {} : parseRules(rulesText, rulesFile);
  const proposalsText = read(proposalsFile, "proposals file");
  const proposals = parseProposals(proposalsText, proposalsFile, Object.keys(rules.definitions ?? {}));
  const seen: Seen = { proposals: textPrint(proposalsText), rules: rulesText === null ? null : textPrint(rulesText) };
  const items: ReviewItem[] = listProposals(proposals, rules);
  if (dataFile) {
    // To count a proposal, read it as if it were approved. Nothing is saved.
    const merged: Rules = { ...rules, definitions: { ...(rules.definitions ?? {}), ...(proposals.definitions ?? {}) } };
    const run = async (where: unknown): Promise<NonNullable<ReviewItem["count"]>> => {
      const request: CountRequest = {
        where: expandCondition(where, merged, "single").condition,
        missing: [], invalid: [], duplicates: { fields: [] },
        ...(asOf ? { asOf } : {}),
      };
      const r = pickEngine("auto", [{ file: dataFile }]) === "duckdb"
        ? await (await import("./duck")).duckCount(toSource({ file: dataFile }), rules, request)
        : await countTable(dataFile, rules, request);
      const w = r.where!;
      return { count: w.count, of: w.of, sharePct: w.sharePct, what: "", warnings: w.warnings };
    };
    for (const item of items) {
      if (item.kind === "setting") continue;
      try {
        if (item.kind === "definition" && proposals.definitions![item.name].where === undefined) {
          item.countNote = "It is computed by a query, which Sift never runs. Run the query with your own tool and check the saved result.";
        } else if (item.kind === "definition") {
          item.count = { ...(await run({ definition: item.name })), what: "rows meet it" };
        } else {
          const rule = proposals.row_rules!.find((r) => r.name === item.name)!;
          item.count = { ...(await run({ not: rule.must })), what: "rows break it" };
        }
      } catch (e) {
        item.countNote = e instanceof Error ? e.message.replace(/^where[\w.[\]]*: /, "") : String(e);
      }
    }
  }
  return { proposalsFile, rulesFile, rulesFileExists, dataFile: dataFile ?? null, items, seen };
}

const num = (n: number) => n.toLocaleString("en-GB");

/** One proposal for the terminal. Every piece that came from a file is
 * cleaned, so a proposal can't draw over the screen or fake a line. */
export function renderItem(i: ReviewItem, index: number): string {
  const lines = [`${index + 1}. ${clean(i.ref)}  [${i.status === "new" ? "new" : i.status === "changes" ? "changes what is there" : "already approved"}]`, `   ${clean(i.text)}`];
  if (i.was) lines.push(`   Now: ${clean(i.was)}`);
  if (i.count) {
    lines.push(`   On your file: ${num(i.count.count)} of ${num(i.count.of)} ${i.count.what} (${clean(i.count.sharePct)})`);
    for (const w of i.count.warnings) lines.push(`   Note: ${clean(w)}`);
  } else if (i.countNote) lines.push(`   No count: ${clean(i.countNote)}`);
  if (i.note) lines.push(`   Why: ${clean(i.note)}`);
  if (i.source) lines.push(`   From: ${clean(i.source)}`);
  return lines.join("\n");
}

export function renderReview(r: Review): string {
  const head = `Sift review: ${r.items.length} proposal${r.items.length === 1 ? "" : "s"} for ${r.rulesFile}${r.rulesFileExists ? "" : " (not made yet)"}${r.dataFile ? `, counted on ${r.dataFile}` : ""}`;
  if (r.items.length === 0) return `${head}\nNothing is waiting for approval.\n`;
  return [head, "", ...r.items.map((i, n) => renderItem(i, n) + "\n")].join("\n");
}
