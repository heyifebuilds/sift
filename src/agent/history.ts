import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { lstatOrNull } from "./fix";
import type { Definitions, MeasuresResult, MonthMeasures, Skipped } from "./measures";

// The health measures history: one line per run, only ever added to. A run is
// labelled by its as_of date, never the clock. A past month whose number
// changes is recorded and shown, never hidden, and new definitions are refused
// unless asked for, so the trend can be trusted over years.

/** What a run's definitions say, without where the files happen to be. */
type DefinitionsRecord = {
  accounts: { file: string; id: string; signup_date: string };
  orders: { file: string; account_id: string; date: string; value: string };
  activation_window_days: number;
  dormant_after_days: number;
};

export type HistoryRun = {
  as_of: string;
  definitions_id: string;
  definitions_changed_from?: string;
  definitions: DefinitionsRecord;
  months: MonthMeasures[];
  skipped: Skipped;
  warnings: string[];
};

export type Change = {
  month: string;
  measure: string;
  was: number;
  now: number;
  /** The first run that recorded this month, under these definitions. */
  firstRecordedAsOf: string;
};

export type RecordResult = {
  recorded: boolean;
  /** Why nothing was added, when it wasn't. */
  reason?: string;
  definitionsId: string;
  /** Set when this run's definitions replace earlier ones. */
  definitionsChangedFrom: string | null;
  /** Numbers already recorded for a month that this run gives differently. */
  changes: Change[];
  /** Values that were "not yet" and now have a number. Not a change. */
  filledIn: number;
  warnings: string[];
};

/** The measures compared between runs. Percentages follow from these. */
const COMPARED: Array<keyof MonthMeasures> = [
  "newCustomers", "onboarded", "active", "activeShare", "revenue", "orders", "ordersPerActive",
  "activated", "activationRate", "timeToActivation", "repeated", "repeatRate",
  "dormant", "wonBack", "winBackRate",
];

const VERSION = 1; // bump if a measure's working ever changes

/** A fingerprint of what the measures mean: columns and windows, not file locations. */
export function definitionsId(d: Definitions): string {
  const meaning = {
    version: VERSION,
    accounts: { id: d.accounts.id, signup_date: d.accounts.signup_date },
    orders: { account_id: d.orders.account_id, date: d.orders.date, value: d.orders.value },
    activation_window_days: d.activation_window_days,
    dormant_after_days: d.dormant_after_days,
  };
  return createHash("sha256").update(JSON.stringify(meaning)).digest("hex").slice(0, 12);
}

/** Every run in the history file, oldest first. Throws on a broken line. */
export function readHistory(path: string): HistoryRun[] {
  if (!existsSync(path)) return [];
  const runs: HistoryRun[] = [];
  readFileSync(path, "utf8").split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    try {
      runs.push(JSON.parse(line));
    } catch {
      throw new Error(`The history file at ${path} has a broken entry on line ${i + 1}. Fix it before adding to it: nothing was written.`);
    }
  });
  return runs;
}

export function recordHistory(
  result: MeasuresResult,
  path: string,
  options: { allowNewDefinitions?: boolean } = {},
): RecordResult {
  const d = result.definitions;
  if ([d.accounts.file, d.orders.file].some((f) => resolve(f) === resolve(path))) {
    throw new Error(`The history file can't be one of the exports (${path}). Sift never writes over an export.`);
  }
  const runs = readHistory(path);
  const id = definitionsId(d);
  const last = runs[runs.length - 1];
  const definitionsChangedFrom = last && last.definitions_id !== id ? last.definitions_id : null;
  if (definitionsChangedFrom && !options.allowNewDefinitions) {
    throw new Error(
      `This run uses different definitions (${id}) from the history so far (${last.definitions_id}), so its numbers wouldn't be comparable. ` +
      "Nothing was written. Pass allowNewDefinitions to start a new run of history under the new definitions.",
    );
  }

  const base: Omit<RecordResult, "recorded"> = {
    definitionsId: id, definitionsChangedFrom, changes: [], filledIn: 0, warnings: [],
  };
  const same = runs.filter((r) => r.definitions_id === id);
  const monthsText = JSON.stringify(result.months);
  if (same.some((r) => r.as_of === result.asOf && JSON.stringify(r.months) === monthsText)) {
    return { ...base, recorded: false, reason: `This run is already recorded for ${result.asOf} with the same definitions and numbers. Nothing was added.` };
  }

  // Compare with the latest run under the same definitions.
  const previous = same[same.length - 1];
  if (previous) {
    const firstSeen = new Map<string, string>();
    for (const r of same) for (const m of r.months) if (!firstSeen.has(m.month)) firstSeen.set(m.month, r.as_of);
    const before = new Map(previous.months.map((m) => [m.month, m]));
    for (const now of result.months) {
      const was = before.get(now.month);
      if (!was) continue;
      for (const k of COMPARED) {
        const a = was[k] as number | null;
        const b = now[k] as number | null;
        if (a === null && b !== null) base.filledIn++;
        else if (a !== null && b !== null && a !== b) {
          base.changes.push({ month: now.month, measure: k, was: a, now: b, firstRecordedAsOf: firstSeen.get(now.month)! });
        }
      }
    }
  }
  if (base.changes.length > 0) {
    const months = [...new Set(base.changes.map((c) => c.month))];
    const detail = months.map((m) => `${m} (${base.changes.filter((c) => c.month === m).map((c) => c.measure).join(", ")})`).join("; ");
    base.warnings.push(`${months.length} past month(s) changed since they were last recorded: ${detail}. Usually late or corrected records; worth knowing before quoting a trend.`);
  }
  if (definitionsChangedFrom) {
    base.warnings.push(`New definitions (${id}) replace ${definitionsChangedFrom}. Months before and after this line aren't comparable.`);
  }

  const run: HistoryRun = {
    as_of: result.asOf,
    definitions_id: id,
    ...(definitionsChangedFrom ? { definitions_changed_from: definitionsChangedFrom } : {}),
    definitions: {
      accounts: { file: basename(d.accounts.file), id: d.accounts.id, signup_date: d.accounts.signup_date },
      orders: { file: basename(d.orders.file), account_id: d.orders.account_id, date: d.orders.date, value: d.orders.value },
      activation_window_days: d.activation_window_days,
      dormant_after_days: d.dormant_after_days,
    },
    months: result.months,
    skipped: result.skipped,
    warnings: result.warnings,
  };
  // Never append through a symbolic link: it could point anywhere.
  if (lstatOrNull(path)?.isSymbolicLink()) {
    throw new Error(`The history file at ${path} is a symbolic link. Sift writes only to a real file, so nothing was written.`);
  }
  const existing = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lead = existing === "" || existing.endsWith("\n") ? "" : "\n";
  appendFileSync(path, lead + JSON.stringify(run) + "\n");
  return { ...base, recorded: true };
}
