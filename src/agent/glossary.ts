import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Definition } from "./definitions";
import { dueForRecheck, listDefinitions } from "./held";
import { loadRules } from "./rules";
import { listTerms, readTerms, type TermStore } from "./seen";
import type { Rules } from "./types";

// The glossary a person reads. The rules file is what Sift enforces; this is
// the same definitions as a plain page, written again whenever one changes,
// so it can be opened anywhere, pasted into a wiki, and read in a diff.

export const GLOSSARY_MARK = "<!-- Written by Sift. Edit the rules file, not this page: it is written again on every approval. -->";

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const day = (iso: string) => iso.slice(0, 10);

/** The glossary as Markdown. `today` only dates the page and the re-checks. */
export function renderGlossary(rules: Rules, rulesFile: string, today: string, store?: TermStore, recheckDays = 90): string {
  const all = (rules.definitions ?? {}) as Record<string, Definition>;
  const lines = listDefinitions(rules);
  const approved = lines.filter((d) => !d.unapproved);
  const due = dueForRecheck(rules, Date.parse(`${today}T00:00:00Z`), recheckDays, store);
  const seen = store ? listTerms(store, rules).filter((t) => t.status !== "not a term" && t.status !== "approved") : [];
  const out: string[] = [GLOSSARY_MARK, "", "# Glossary", ""];
  out.push(`${approved.length} approved term${approved.length === 1 ? "" : "s"}, from \`${basename(rulesFile)}\`. Written ${today}.`, "");

  const waiting: string[] = [];
  for (const n of due.changed) waiting.push(`- **${n}** needs re-approval: its source no longer says what was approved.`);
  for (const t of seen.filter((x) => x.status === "two versions")) {
    waiting.push(`- **${t.name}** has been computed ${t.versions.length} ways and nobody has said which is meant:`);
    for (const v of t.versions) waiting.push(`  - \`${oneLine(v.calc)}\`${v.over ? ` over \`${oneLine(v.over).slice(0, 200)}\`` : ""} (${v.uses} use${v.uses === 1 ? "" : "s"}, last ${v.last})`);
  }
  for (const t of seen.filter((x) => x.status === "needs a query")) waiting.push(`- **${t.name}** is approved with no query, so Sift can't check your agent's queries against it. It has been computed ${t.versions.length} way${t.versions.length === 1 ? "" : "s"}.`);
  for (const d of lines.filter((x) => x.unapproved)) waiting.push(`- **${d.name}** is in the rules file with no approval date.`);
  for (const n of due.old) waiting.push(`- **${n}** is due a re-check: nobody has looked at it in ${recheckDays} days or more.`);
  if (waiting.length) out.push("## Needs a decision", "", ...waiting, "");

  out.push("## Approved", "");
  if (approved.length === 0) out.push("None yet.", "");
  for (const d of approved.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = all[d.name];
    out.push(`### ${oneLine(d.name)}`, "");
    if (full.note) out.push(oneLine(full.note), "");
    if (full.where !== undefined) out.push(`- **Means:** ${d.meaning}`);
    if (full.query !== undefined) out.push("- **Computed by this query, word for word:**", "", "  ```sql", ...full.query.trim().split("\n").map((l) => `  ${l}`), "  ```");
    if (full.wording) out.push(`- **The source says:** ${oneLine(full.wording)}`);
    if (full.source) out.push(`- **Source:** ${oneLine(full.source)}${full.source_read ? `, read ${full.source_read}` : ""}`);
    out.push(`- **Approved:** ${d.approved}`);
    const run = store?.runs?.[d.name];
    if (run) out.push(`- **Last run:** ${day(run.at)}${run.rows !== undefined ? `, ${run.rows.toLocaleString("en-GB")} row${run.rows === 1 ? "" : "s"} came back` : ""}`);
    out.push("");
  }

  const inUse = seen.filter((t) => t.status !== "two versions" && t.status !== "needs a query");
  if (inUse.length) {
    out.push("## Seen in use, not approved", "", "Names your agent's queries have given a calculation. Nobody has approved these.", "");
    for (const t of inUse.sort((a, b) => a.name.localeCompare(b.name))) {
      const v = t.versions.find((x) => x.settled) ?? t.versions[0];
      out.push(`- **${oneLine(t.name)}**${t.status === "settled" ? " (settled)" : ""}: \`${oneLine(v.calc)}\`${v.over ? ` over \`${oneLine(v.over).slice(0, 200)}\`` : ""}. ${v.uses} use${v.uses === 1 ? "" : "s"}, last ${v.last}.`);
    }
    out.push("");
  }
  return out.join("\n");
}

/** Where Sift keeps seen terms when nothing says otherwise: beside the rules file. */
export const defaultTermsFile = (rulesFile: string) => join(dirname(rulesFile), ".sift", "terms.json");

/**
 * Write GLOSSARY.md beside the rules file. A file of that name Sift did not
 * write is left alone. Returns the path written, or why nothing was.
 */
export function writeGlossary(rulesFile: string, today: string, termsFile?: string, recheckDays?: number): { written?: string; skipped?: string } {
  const path = join(dirname(rulesFile), "GLOSSARY.md");
  if (existsSync(path) && !readFileSync(path, "utf8").startsWith(GLOSSARY_MARK)) return { skipped: `${path} was not written by Sift, so it was left alone.` };
  const rules = loadRules(rulesFile);
  const terms = termsFile ?? defaultTermsFile(rulesFile);
  let store: TermStore | undefined;
  try { store = existsSync(terms) ? readTerms(terms) : undefined; } catch { store = undefined; }
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, renderGlossary(rules, rulesFile, today, store, recheckDays));
  renameSync(tmp, path);
  return { written: path };
}
