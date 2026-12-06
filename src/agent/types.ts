// Sift for agents: shared types.
//
// Everything Sift hands back to an agent is short and structured: counts, what
// was flagged and why, the path of any file written, a receipt ID. Never rows.

import type { Condition } from "./conditions";
import type { Definition } from "./definitions";

/** A rule every row must meet, written once as plain data (the sift_count
 * where grammar, fields as plain column names). sift_check counts the rows
 * that break it. */
export type RowRule = {
  /** Short and unique. Shown in results as rule.<name>. */
  name: string;
  /** What a good row looks like. A row breaks the rule when this is not true. */
  must: Condition;
  /** Optional plain-English note for the person reading the rules file. */
  note?: string;
};

/** The rules file an agent points Sift at (see rules.companies.json). */
export type Rules = {
  record_type?: string;
  /** Words the company name fix keeps in capitals, such as "UK". */
  keep_capitals?: string[];
  /** "Today" for every date check, ISO date. */
  as_of?: string;
  row_id_field?: string;
  customer_id_field?: string;
  /** Fields that must not be blank. */
  key_fields?: string[];
  allowed_stages?: string[];
  duplicates?: {
    match_on: string[];
    normalise?: Array<"trim" | "lowercase">;
    action?: string;
  };
  /** Column name to the standard form its values should take. The value is a
   * plain-English description; the checker is picked from a fixed list, see
   * formats.ts. */
  formats?: Record<string, string>;
  /** Fields Sift must never edit. */
  hands_off?: string[];
  /** Named lookup tables for the map_values fix: {name: {from: to}}. */
  value_maps?: Record<string, Record<string, string>>;
  /** How this file writes numeric dates like 03/04/2025, for the date_format
   * fix. Without it, a date that could be either way round is flagged. */
  date_order?: "day_first" | "month_first";
  /** Saved layouts for sift_reshape: {name: {columns, mapping}}. */
  mappings?: Record<string, { columns: string[]; mapping: Record<string, string | null | { value: string }>; template?: string }>;
  lifecycle?: { active_needs_order_within_days?: number };
  /** What the team's own words mean ("paying", "cancelled"), each a name and a
   * condition on one file's columns. A condition asks for one by name with
   * {"definition": "paying"}, so every count uses the same meaning. */
  definitions?: Record<string, Definition>;
  /** The team's own rules every row must meet, checked by sift_check. */
  row_rules?: RowRule[];
  /** Limits for sift_check, each the largest share of rows allowed (0 to 1).
   * Over a limit fails; exactly on it passes. */
  limits?: {
    /** Duplicate rows, on rules.duplicates (normalised when it says so). */
    duplicates?: number;
    /** Blank cells, per field. */
    missing?: Record<string, number>;
    /** Values outside the allowed list, per field (stage or status uses allowed_stages). */
    invalid?: Record<string, number>;
    /** Values not in standard form, per column in rules.formats. */
    not_standard?: Record<string, number>;
    /** Rows breaking each row rule, by rule name. A rule left out here
     * allows none: any break fails. */
    row_rules?: Record<string, number>;
  };
  guardrails?: {
    never_delete_rows?: boolean;
    never_edit_hands_off_fields?: boolean;
    /** 0 to 1. A fix that would change more than this share of rows stops. */
    stop_if_share_of_rows_changed_over?: number;
    report_only_on_first_run?: boolean;
  };
};

/** One column's values judged against a standard form. */
export type FormatCount = {
  /** Which checker ran, so the agent can say what "standard" meant. */
  standardForm: string;
  /** Values already in standard form. Blanks are not counted either way. */
  standard: number;
  /** Values not in standard form (fixable + flagOnly). */
  notStandard: number;
  /** Not standard, and a deterministic fix exists. */
  fixable: number;
  /** Not standard, and no safe fix exists: report only. */
  flagOnly: number;
  /** Blank cells, skipped by the check. */
  blank: number;
};

export type ProfileResult = {
  file: string;
  rows: number;
  columns: number;
  columnNames: string[];
  /** Blank cells per column. Blank means empty after trimming. */
  blanks: Record<string, number>;
  /** Cells holding a blank-like token such as N/A or "-", per column. */
  blankTokens: Record<string, number>;
  /** Cells with stray leading, trailing or doubled spaces, per column. */
  untrimmed: Record<string, number>;
  /** Standard-form checks, one per column named in rules.formats. */
  formats: Record<string, FormatCount>;
  /** Columns named in rules.formats or key_fields that the file does not have. */
  missingColumns: string[];
  /** The most common values per column, only when asked for (topValues). */
  values?: Record<string, ColumnValues>;
  /** How the file was read, when it matters: other Excel sheets not read, a
   * Windows-1252 file, two columns with the same name. Tell the person. */
  notes?: string[];
  /** The definitions the rules file holds, so the agent asks for them by name. */
  definitions?: Array<{ name: string; means: string }>;
};

/** Ask the profile for the most common values in some columns. */
export type ValuesRequest = {
  /** How many values to show per column, 1 to 20. */
  topValues: number;
  /** Which columns. Default: every column. */
  columns?: string[];
  /** Show personal fields (email, phone, names, addresses) too. Only when the person agreed. */
  allowPersonalFields?: boolean;
};

export type ColumnValues = {
  /** Distinct non-blank values. */
  distinct: number;
  /** Distinct values on one row only. Never shown, so no single record's value leaves the file. */
  onlyOnce: number;
  /** The most common values on two or more rows, most first, then in byte order. Long values cut at 60 characters. */
  top: Array<{ value: string; rows: number }>;
  /** Why values were not shown, for a personal field. */
  withheld?: string;
};
