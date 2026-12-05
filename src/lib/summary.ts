import type { Scorecard } from "./profile";
import type { ColumnProfile, FixSuggestion } from "./types";

// A deterministic, plain-English read on the file: what shape it's in, what's
// worst, and what cleaning would do. No AI, no em dashes, just the numbers
// turned into sentences.

/** "1 row", "2 rows", "1,000 rows": a count with the right word after it. */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

export function buildAuditSummary(
  scorecard: Scorecard,
  profiles: ColumnProfile[],
  suggestions: FixSuggestion[],
  outliersCount: number,
): string {
  const sentences: string[] = [];

  const grades: Record<string, string> = {
    A: "in good shape",
    B: "mostly clean",
    C: "fairly messy",
    D: "quite messy",
  };
  sentences.push(
    `This file has ${count(scorecard.rows, "row")} across ${count(scorecard.columns, "column")} and is ${
      grades[scorecard.grade] ?? "messy"
    }, scoring ${scorecard.score} out of 100 for hygiene.`,
  );

  const top = [...suggestions].sort((a, b) => b.affected - a.affected).slice(0, 3);
  if (top.length > 0) {
    const phrases = top.map((s) => {
      const clean = s.title.replace(/[“”]/g, "");
      return `${clean.charAt(0).toLowerCase()}${clean.slice(1)} (${count(s.affected, s.scope === "row" ? "row" : "cell")})`;
    });
    sentences.push(`The main things to fix: ${phrases.join("; ")}.`);
  }

  const sparse = profiles
    .filter((p) => p.missingPct >= 20)
    .sort((a, b) => b.missingPct - a.missingPct);
  if (sparse.length > 0) {
    sentences.push(
      `Watch the sparse columns: ${sparse
        .map((p) => `${p.name} (${p.missingPct}% missing)`)
        .join(", ")}.`,
    );
  }

  if (outliersCount > 0) {
    const one = outliersCount === 1;
    sentences.push(
      `${outliersCount} value${one ? "" : "s"} ${one ? "looks" : "look"} out of place and ${
        one ? "is" : "are"
      } listed in the outliers log.`,
    );
  }

  const cellWork = suggestions
    .filter((s) => s.scope === "cell")
    .reduce((n, s) => n + s.affected, 0);
  const rowWork = suggestions
    .filter((s) => s.scope === "row")
    .reduce((n, s) => Math.max(n, s.affected), 0);
  if (cellWork > 0 || rowWork > 0) {
    const bits: string[] = [];
    if (cellWork > 0) bits.push(`tidy up to ${count(cellWork, "cell")}`);
    if (rowWork > 0) bits.push(`drop around ${count(rowWork, "row")}`);
    sentences.push(`Approving every suggested fix would ${bits.join(" and ")}.`);
  } else if (outliersCount > 0) {
    // Never say "tidy" while the outliers log lists known-bad values: an
    // invalid email or an impossible date will still bounce on import even
    // though no automatic fix can repair it.
    sentences.push(
      outliersCount === 1
        ? "Nothing left for automatic fixes, but the value in the outliers log still needs a manual look before you import."
        : `Nothing left for automatic fixes, but the ${outliersCount} values in the outliers log still need a manual look before you import.`,
    );
  } else {
    sentences.push("There is nothing to fix. This file is already tidy.");
  }

  return sentences.join(" ");
}
