import { applyOps, suggestFixes } from "./fixes";
import { profileDataset } from "./profile";
import type { ColumnProfile, Dataset, FixSuggestion } from "./types";

// Some problems only become visible once the first round of fixes has run:
// repairing broken emails re-types the column, which unlocks lowercase and
// dedupe-by-email; casing unifies values, which changes what clusters. Instead
// of making the user run a second pass to discover that (and watch the tool
// argue with itself), we run the second audit internally: apply the first-round
// fixes to a virtual copy, re-profile, and append whatever NEW fixes emerge.
// Appended after round one, so at apply time they see the already-fixed values,
// exactly as they were computed.
//
// Opt-in fixes (nicknames, +1 unification) are excluded from the virtual pass:
// the user may not approve them, so nothing may be derived from their effects.
export function suggestFixesDeep(ds: Dataset, profiles: ColumnProfile[]): FixSuggestion[] {
  const first = suggestFixes(ds, profiles);
  if (first.length === 0) return first;

  const virtual = applyOps(ds, first.filter((s) => !s.optIn).map((s) => s.op));
  const secondProfiles = profileDataset(virtual.dataset);
  const second = suggestFixes(virtual.dataset, secondProfiles);

  const key = (s: FixSuggestion) => `${s.op.type}:${s.op.columnIndex}`;
  const have = new Set(first.map(key));
  const extra = second.filter((s) => s.affected > 0 && !have.has(key(s)));
  return [...first, ...extra];
}
