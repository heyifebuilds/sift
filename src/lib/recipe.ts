import { isPrivateMode } from "./settings";
import type { FixSuggestion, FixType } from "./types";

// A recipe is a saved, replayable cleaning routine. The whole point of Sift for
// recurring work: clean the same shape of export once, then replay it on next
// week's file in one click.
//
// Crucially, recipes reference columns by NAME, not index — next month's export
// might reorder or add columns, and the recipe should still find the right ones.

export type RecipeFix = {
  type: FixType;
  /** Target column name, or null for whole-table ops. */
  column: string | null;
  params?: Record<string, unknown>;
};

// The column mapping captured in a recipe, also stored by NAME so it replays on
// a reordered file. targetColumns is the destination schema; sources[i] is the
// source column name feeding target i (or null for "leave empty").
export type RecipeMapping = {
  targetColumns: string[];
  sources: (string | null)[];
};

export type Recipe = {
  id: string;
  name: string;
  createdAt: string;
  fixes: RecipeFix[];
  mapping?: RecipeMapping;
};

const STORAGE_KEY = "sift.recipes.v1";

// Build a recipe from the fixes the user approved on the current file.
export function buildRecipe(
  name: string,
  approved: FixSuggestion[],
  columns: string[],
  mapping?: RecipeMapping,
): Recipe {
  return {
    id: `r_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    name: name.trim() || "Untitled recipe",
    createdAt: new Date().toISOString(),
    fixes: approved.map((s) => ({
      type: s.op.type,
      column: s.op.columnIndex == null ? null : (columns[s.op.columnIndex] ?? null),
      params: s.op.params,
    })),
    ...(mapping ? { mapping } : {}),
  };
}

// Resolve a recipe's saved mapping against the current file's columns: returns
// the target schema plus a target-index to source-index override map (null when
// the named source column isn't present this time).
export function resolveRecipeMapping(
  mapping: RecipeMapping,
  currentColumns: string[],
): { targetColumns: string[]; overrides: Map<number, number | null> } {
  const overrides = new Map<number, number | null>();
  mapping.sources.forEach((sourceName, targetIndex) => {
    if (sourceName == null) {
      overrides.set(targetIndex, null);
      return;
    }
    const idx = currentColumns.indexOf(sourceName);
    overrides.set(targetIndex, idx === -1 ? null : idx);
  });
  return { targetColumns: mapping.targetColumns.slice(), overrides };
}

// In private mode, recipes live only in memory for the session and are never
// written to disk.
let memRecipes: Recipe[] = [];

export function listRecipes(): Recipe[] {
  if (isPrivateMode()) return memRecipes;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Recipe[]) : [];
  } catch {
    return [];
  }
}

export function saveRecipe(recipe: Recipe): Recipe[] {
  const all = listRecipes().filter((r) => r.id !== recipe.id);
  all.unshift(recipe);
  if (isPrivateMode()) {
    memRecipes = all;
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  }
  return all;
}

export function deleteRecipe(id: string): Recipe[] {
  const all = listRecipes().filter((r) => r.id !== id);
  if (isPrivateMode()) {
    memRecipes = all;
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  }
  return all;
}

export type ResolvedRecipe = {
  /** Suggestion op-ids on the current file that the recipe matched. */
  matchedIds: string[];
  /** Recipe fixes that found nothing to do on this file. */
  unmatched: RecipeFix[];
};

// Map a saved recipe onto the current file's suggestions by column name + type.
// A fix that doesn't match (column absent, or no such issue this time) is
// reported, not silently dropped.
export function resolveRecipe(
  recipe: Recipe,
  suggestions: FixSuggestion[],
  columns: string[],
): ResolvedRecipe {
  const matchedIds: string[] = [];
  const unmatched: RecipeFix[] = [];

  for (const fix of recipe.fixes) {
    const match = suggestions.find((s) => {
      if (s.op.type !== fix.type) return false;
      const sCol = s.op.columnIndex == null ? null : (columns[s.op.columnIndex] ?? null);
      return sCol === fix.column;
    });
    if (match) matchedIds.push(match.op.id);
    else unmatched.push(fix);
  }

  return { matchedIds, unmatched };
}

export function describeFix(fix: RecipeFix): string {
  const where = fix.column ? `“${fix.column}”` : "whole table";
  const labels: Record<FixType, string> = {
    trim_whitespace: "Trim whitespace",
    standardize_case: "Standardise casing",
    standardize_country: "Standardise country names",
    canonicalize_names: "Standardise first names",
    fix_emails: "Fix broken emails",
    fix_mojibake: "Repair broken accents",
    normalize_phone: "Normalise phone numbers",
    unify_us_phones: "Unify US phone format",
    normalize_postcode: "Normalise postcodes",
    standardize_numbers: "Standardise number format",
    expand_scientific: "Re-expand Excel scientific notation",
    strip_currency: "Convert money to numbers",
    strip_citations: "Remove citation marks",
    cluster_values: "Merge near-duplicate values",
    map_values: "Fix likely typos",
    normalize_url: "Canonicalise links",
    normalize_blanks: "Standardise blanks",
    normalize_dates: "Normalise dates",
    remove_empty_rows: "Remove empty rows",
    dedupe_rows: "Remove duplicate rows",
    dedupe_by_key: "Merge duplicates by identity",
  };
  return `${labels[fix.type]} · ${where}`;
}
