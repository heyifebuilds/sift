import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import { isBlank, parseDate } from "../lib/normalize";
import type { Dataset } from "../lib/types";
import { writeNew } from "./fix";
import { toPence } from "./match";
import { outputDir } from "./output";
import { readTableSync, requireColumn } from "./read";

// The hold-out, and lift against it.
//
// A hold-out is a small random group of customers who get no lifecycle
// messages for a while. Comparing them with everyone else shows what the
// messages added, rather than what would have happened anyway.
//
// Picking: a customer is held out when the SHA-256 of "<seed>:<id>", its
// first 13 hex digits read as a fraction, is below the share. The same seed
// always gives the same group, in any row order, and a customer who signs up
// later is placed by the same rule, so topping up never moves anyone.
//
// Reading: for a window, the outcome for each group, the difference and a 95%
// range (Newcombe's for two rates, Welch's normal range for averages), the
// same just before the start, and held-out customers who were messaged
// anyway. Read as assigned: a leak stays in the hold-out. Counts only, never
// rows or IDs. No clock, no randomness.

const Z = 1.959963984540054;
const MIN_GROUP = 30;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const HOLDOUT_COLUMN = "customer_id";

const fraction = (seed: string, id: string) =>
  parseInt(createHash("sha256").update(`${seed}:${id}`, "utf8").digest("hex").slice(0, 13), 16) / 16 ** 13;

export const fingerprintIds = (ids: Iterable<string>) =>
  createHash("sha256").update([...ids].sort().join("\n"), "utf8").digest("hex");

function distinctIds(ds: Dataset, col: number, counts?: { blank: number; repeated: number }): string[] {
  const seen = new Set<string>();
  for (const row of ds.rows) {
    const v = (row[col] ?? "").trim();
    if (v === "") {
      if (counts) counts.blank++;
    } else if (seen.has(v)) {
      if (counts) counts.repeated++;
    } else seen.add(v);
  }
  return [...seen];
}

function readHoldoutIds(path: string, key = HOLDOUT_COLUMN): string[] {
  const ds = readTableSync(path);
  return distinctIds(ds, requireColumn(ds, key, "The hold-out file"));
}

// ---------------------------------------------------------------- picking

export type HoldoutRequest = {
  /** The customers file: everyone who could be messaged. */
  file: string;
  /** Its customer ID column. */
  key: string;
  /** The share to hold out, more than 0 and at most 0.5. Often 0.05 to 0.2. */
  share: number;
  /** Any text. Required, and recorded with the audit, so the group can be re-made. */
  seed: string;
  /** An earlier hold-out list to top up. Everyone in it stays held out. */
  existing?: string;
  outputDir?: string;
};

export type HoldoutResult = {
  seed: string;
  share: number;
  /** Customers in the file. */
  eligible: number;
  heldOut: number;
  messaged: number;
  /** heldOut / (heldOut + messaged), four decimals. */
  actualShare: number;
  /** On a top-up: how many came from the existing list, and how many are new. */
  kept: number | null;
  added: number | null;
  /** On a top-up: held-out customers no longer in the export. Kept held out. */
  noLongerInExport: number | null;
  /** SHA-256 of the sorted IDs. The same list always has the same fingerprint. */
  fingerprint: string;
  holdoutPath: string;
  filesWritten: string[];
  warnings: string[];
};

export function pickHoldout(request: HoldoutRequest): HoldoutResult {
  const { file, key, share, seed } = request;
  if (typeof seed !== "string" || seed.trim() === "") {
    throw new Error("seed is required: any text, such as holdout-2026-07. Record it with the audit so the hold-out can be re-made.");
  }
  if (typeof share !== "number" || !(share > 0 && share <= 0.5)) {
    throw new Error(`share must be more than 0 and at most 0.5, such as 0.1 for 10%. Got ${share}.`);
  }
  const ds = readTableSync(file);
  const counts = { blank: 0, repeated: 0 };
  const ids = distinctIds(ds, requireColumn(ds, key, "The customers file"), counts);
  const rule = ids.filter((id) => fraction(seed, id) < share);
  const warnings: string[] = [];
  if (counts.blank > 0) warnings.push(`${counts.blank} row(s) have no customer ID, so they can't be placed in either group.`);
  if (counts.repeated > 0) warnings.push(`${counts.repeated} row(s) repeat a customer ID already in the file. Each customer is placed once.`);

  let held: string[];
  let kept: number | null = null;
  let added: number | null = null;
  let gone: number | null = null;
  if (request.existing !== undefined) {
    const before = readHoldoutIds(request.existing);
    const off = before.filter((id) => fraction(seed, id) >= share);
    if (off.length > 0) {
      throw new Error(
        `${off.length} of the ${before.length} customers in the existing hold-out don't fit seed ${seed} at share ${share}, ` +
        "so it was made with a different seed or share. Use the ones it was made with. Nothing was written.",
      );
    }
    const inFile = new Set(ids);
    const known = new Set(before);
    const fresh = rule.filter((id) => !known.has(id));
    held = [...before, ...fresh];
    kept = before.length;
    added = fresh.length;
    gone = before.filter((id) => !inFile.has(id)).length;
    if (gone > 0) warnings.push(`${gone} held-out customer(s) are no longer in this export. They stay in the hold-out, so the group never changes behind the results.`);
  } else {
    held = rule;
  }

  const sorted = [...held].sort();
  const fingerprint = fingerprintIds(sorted);
  const inFileHeld = request.existing === undefined ? sorted.length : held.length - (gone ?? 0);
  const messaged = ids.length - inFileHeld;
  const path = join(outputDir(file, request.outputDir), `${basename(file, extname(file))}.sift-holdout-${fingerprint.slice(0, 8)}.csv`);
  writeNew(path, `${HOLDOUT_COLUMN}\n${sorted.map((id) => `${id}\n`).join("")}`, [resolve(file)]);
  if (sorted.length < MIN_GROUP) warnings.push(`Only ${sorted.length} customers are held out. A lift needs at least ${MIN_GROUP} in each group to read.`);
  return {
    seed, share, eligible: ids.length, heldOut: sorted.length, messaged,
    actualShare: Math.round((inFileHeld / Math.max(ids.length, 1)) * 10_000) / 10_000,
    kept, added, noLongerInExport: gone, fingerprint, holdoutPath: path, filesWritten: [path], warnings,
  };
}

// ---------------------------------------------------------------- reading

export type Outcome = "ordered" | "revenue" | "orders";

export type LiftRequest = {
  holdout: { file: string; key?: string };
  customers: { file: string; key: string; signupDate?: string };
  orders: { file: string; key: string; date: string; value: string };
  /** The email tool's send log, to count held-out customers messaged anyway. */
  sends?: { file: string; key: string; date: string };
  /** The window: start <= day < end. ISO dates. */
  start: string;
  end: string;
  outcome: Outcome;
  /** A name for the hold-out, such as the register's T-001. Kept in the history. */
  label?: string;
  /** A JSON Lines file each read is added to, once. */
  history?: string;
};

export type Comparison = {
  messaged: number;
  holdout: number;
  /** For ordered: how many in each group ordered. */
  messagedCount?: number;
  holdoutCount?: number;
  /** messaged minus hold-out. A share for ordered, money or orders per customer otherwise. */
  lift: number;
  /** The 95% range. null when a group is too small to read. */
  low: number | null;
  high: number | null;
};

export type LiftResult = {
  label: string | null;
  outcome: Outcome;
  start: string;
  end: string;
  /** The window of the same length just before the start. */
  beforeStart: string;
  holdoutFingerprint: string;
  groups: { messaged: number; holdout: number };
  in: Comparison;
  before: Comparison;
  verdict: "higher" | "lower" | "no clear difference" | "too few";
  /** One plain sentence. */
  words: string;
  /** True when the groups looked alike before the start (its range includes zero). */
  beforeAlike: boolean | null;
  /** The lift times the messaged group: extra customers who ordered, revenue, or orders. */
  extra: { value: number; low: number; high: number } | null;
  leaks: { holdoutMessaged: number; messagedReached: number } | null;
  skipped: {
    customersNoSignup: number;
    signedUpOnOrAfterStart: number;
    /** Held-out customers who signed up on or after the start: not in this window. Expected after a top-up. */
    holdoutSignedUpOnOrAfterStart: number;
    holdoutNotInCustomers: number;
    ordersUnknownCustomer: number;
    ordersBadDate: number;
    ordersBadValue: number;
  };
  warnings: string[];
  history: { path: string; recorded: boolean; reason?: string } | null;
};

const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
const day = (v: string) => (isBlank(v) ? null : parseDate(v, true)?.iso ?? null);

function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const daysBetween = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

function wilson(x: number, n: number): [number, number] {
  const p = x / n;
  const d = 1 + (Z * Z) / n;
  const c = (p + (Z * Z) / (2 * n)) / d;
  const h = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / d;
  return [c - h, c + h];
}

function compareRates(x1: number, n1: number, x2: number, n2: number): Comparison {
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const d = p1 - p2;
  const base = { messaged: r4(p1), holdout: r4(p2), messagedCount: x1, holdoutCount: x2, lift: r4(d) };
  if (n1 < MIN_GROUP || n2 < MIN_GROUP) return { ...base, low: null, high: null };
  const [l1, u1] = wilson(x1, n1);
  const [l2, u2] = wilson(x2, n2);
  return { ...base, low: r4(d - Math.hypot(p1 - l1, u2 - p2)), high: r4(d + Math.hypot(u1 - p1, p2 - l2)) };
}

function meanVar(xs: number[]): [number, number] {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return [m, xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1)];
}

function compareMeans(a: number[], b: number[]): Comparison {
  const [m1, v1] = meanVar(a);
  const [m2, v2] = meanVar(b);
  const d = m1 - m2;
  const base = { messaged: r4(m1), holdout: r4(m2), lift: r4(d) };
  if (a.length < MIN_GROUP || b.length < MIN_GROUP) return { ...base, low: null, high: null };
  const se = Math.sqrt(v1 / a.length + v2 / b.length);
  return { ...base, low: r4(d - Z * se), high: r4(d + Z * se) };
}

const pct1 = (x: number) => `${(Math.round(x * 1000) / 10).toFixed(1)}%`;
const pts1 = (x: number) => (Math.round(x * 1000) / 10).toFixed(1);
const money2 = (x: number) => (Math.round(x * 100) / 100).toFixed(2);

function describe(outcome: Outcome, c: Comparison, verdict: LiftResult["verdict"]): string {
  const size = outcome === "ordered" ? pts1 : money2;
  const unit = outcome === "ordered" ? " points" : "";
  const lead =
    outcome === "ordered" ? `Messaged customers ordered at ${pct1(c.messaged)}, the hold-out at ${pct1(c.holdout)}`
    : outcome === "revenue" ? `Revenue per customer was ${money2(c.messaged)} messaged and ${money2(c.holdout)} held out`
    : `Orders per customer were ${money2(c.messaged)} messaged and ${money2(c.holdout)} held out`;
  if (verdict === "too few") return `${lead}, but there are too few customers in a group to tell what that means.`;
  const dir = c.lift > 0 ? "higher" : c.lift < 0 ? "lower" : "the same";
  const amount = c.lift === 0 ? "the same" : `${size(Math.abs(c.lift))}${unit} ${dir}`;
  const range = `(range ${size(c.low!)} to ${size(c.high!)})`;
  const end = verdict === "no clear difference" ? "so it can't be told apart from no lift." : "clear of zero.";
  return `${lead}: ${amount} ${range}, ${end}`;
}

export function measureLift(request: LiftRequest): LiftResult {
  const { start, end, outcome } = request;
  for (const [name, v] of [["start", start], ["end", end]] as const) {
    if (typeof v !== "string" || !ISO.test(v) || day(v) !== v) throw new Error(`${name} must be an ISO date like 2026-07-01, got ${v}.`);
  }
  if (!(start < end)) throw new Error(`start (${start}) must be before end (${end}). The window is start <= day < end.`);
  if (!["ordered", "revenue", "orders"].includes(outcome)) throw new Error(`outcome must be ordered, revenue or orders, got ${outcome}.`);
  const beforeStart = addDays(start, -daysBetween(start, end));

  const heldIds = readHoldoutIds(request.holdout.file, request.holdout.key);
  const held = new Set(heldIds);

  // The customers: everyone signed up before the start, when a sign-up column is named.
  const cds = readTableSync(request.customers.file);
  const cId = requireColumn(cds, request.customers.key, "The customers file");
  const cSign = request.customers.signupDate === undefined ? -1 : requireColumn(cds, request.customers.signupDate, "The customers file");
  const signup = new Map<string, string | null>();
  const noSignup = new Set<string>();
  for (const row of cds.rows) {
    const id = (row[cId] ?? "").trim();
    if (id === "") continue;
    if (cSign === -1) {
      signup.set(id, null);
      continue;
    }
    const d = day(row[cSign] ?? "");
    if (d === null) {
      if (!signup.has(id)) noSignup.add(id);
      continue;
    }
    const had = signup.get(id);
    if (had === undefined || had === null || d < had) signup.set(id, d);
    noSignup.delete(id);
  }
  const population = new Set<string>();
  let after = 0;
  for (const [id, d] of signup) {
    if (d !== null && d >= start) after++;
    else population.add(id);
  }
  const groupOf = (id: string) => (held.has(id) ? "holdout" : "messaged");
  const sizes = { messaged: 0, holdout: 0 };
  for (const id of population) sizes[groupOf(id)]++;

  // Orders, per customer, in the window and before it.
  const ods = readTableSync(request.orders.file);
  const oId = requireColumn(ods, request.orders.key, "The orders file");
  const oDate = requireColumn(ods, request.orders.date, "The orders file");
  const oValue = requireColumn(ods, request.orders.value, "The orders file");
  const skipped = {
    customersNoSignup: noSignup.size, signedUpOnOrAfterStart: after, holdoutSignedUpOnOrAfterStart: 0,
    holdoutNotInCustomers: 0, ordersUnknownCustomer: 0, ordersBadDate: 0, ordersBadValue: 0,
  };
  for (const id of heldIds) {
    if (population.has(id)) continue;
    if (signup.has(id)) skipped.holdoutSignedUpOnOrAfterStart++;
    else skipped.holdoutNotInCustomers++;
  }
  const per = { in: new Map<string, [number, number]>(), before: new Map<string, [number, number]>() };
  for (const row of ods.rows) {
    const id = (row[oId] ?? "").trim();
    if (!population.has(id)) {
      if (!signup.has(id) && !noSignup.has(id)) skipped.ordersUnknownCustomer++;
      continue;
    }
    const d = day(row[oDate] ?? "");
    if (d === null) {
      skipped.ordersBadDate++;
      continue;
    }
    const p = toPence(row[oValue] ?? "");
    if (p === null) {
      skipped.ordersBadValue++;
      continue;
    }
    const w = d >= start && d < end ? per.in : d >= beforeStart && d < start ? per.before : null;
    if (!w) continue;
    const o = w.get(id) ?? [0, 0];
    o[0]++;
    o[1] += p;
    w.set(id, o);
  }

  const compare = (w: Map<string, [number, number]>): Comparison => {
    const by = { messaged: [] as Array<[number, number]>, holdout: [] as Array<[number, number]> };
    for (const id of population) by[groupOf(id)].push(w.get(id) ?? [0, 0]);
    if (outcome === "ordered") {
      const n = (xs: Array<[number, number]>) => xs.filter((o) => o[0] > 0).length;
      return compareRates(n(by.messaged), by.messaged.length, n(by.holdout), by.holdout.length);
    }
    const pick = outcome === "orders" ? (o: [number, number]) => o[0] : (o: [number, number]) => o[1] / 100;
    return compareMeans(by.messaged.map(pick), by.holdout.map(pick));
  };
  const warnings: string[] = [];
  if (sizes.messaged === 0 || sizes.holdout === 0) {
    throw new Error(`No customers are in the ${sizes.holdout === 0 ? "hold-out" : "messaged group"} for this window. Check the hold-out file and the customers file use the same IDs.`);
  }
  const cin = compare(per.in);
  const cbefore = compare(per.before);

  const verdict: LiftResult["verdict"] =
    cin.low === null ? "too few" : cin.low > 0 ? "higher" : cin.high! < 0 ? "lower" : "no clear difference";
  const beforeAlike = cbefore.low === null ? null : cbefore.low <= 0 && cbefore.high! >= 0;
  const scale = (x: number) => (outcome === "ordered" ? Math.round(x * sizes.messaged) : Math.round(x * sizes.messaged * 100) / 100);
  const extra = cin.low === null ? null : { value: scale(cin.lift), low: scale(cin.low), high: scale(cin.high!) };

  let leaks: LiftResult["leaks"] = null;
  if (request.sends) {
    const sds = readTableSync(request.sends.file);
    const sId = requireColumn(sds, request.sends.key, "The sends file");
    const sDate = requireColumn(sds, request.sends.date, "The sends file");
    const leaked = new Set<string>();
    const reached = new Set<string>();
    for (const row of sds.rows) {
      const id = (row[sId] ?? "").trim();
      if (!population.has(id)) continue;
      const d = day(row[sDate] ?? "");
      if (d === null || d < start || d >= end) continue;
      (held.has(id) ? leaked : reached).add(id);
    }
    leaks = { holdoutMessaged: leaked.size, messagedReached: reached.size };
    if (leaked.size > 0) {
      warnings.push(
        `${leaked.size} held-out customers got a message in the window (${pct1(leaked.size / sizes.holdout)} of the hold-out). ` +
        "They stay in the hold-out, read as assigned, which makes the lift look smaller than it is. Check the email tool's suppression.",
      );
    }
    if (reached.size < sizes.messaged) warnings.push(`${sizes.messaged - reached.size} customers in the messaged group got no message in the window.`);
  }
  if (beforeAlike === false) {
    warnings.push("The two groups already differed before the start, so this hold-out may not be a fair comparison. Check how it was chosen.");
  }
  if (skipped.holdoutNotInCustomers > 0) warnings.push(`${skipped.holdoutNotInCustomers} held-out customer(s) aren't in the customers file at all, so they aren't counted. Check the export is the latest.`);
  if (skipped.ordersBadDate + skipped.ordersBadValue > 0) warnings.push(`${skipped.ordersBadDate} order(s) with an unreadable date and ${skipped.ordersBadValue} with an unreadable value were left out.`);
  if (skipped.ordersUnknownCustomer > 0) warnings.push(`${skipped.ordersUnknownCustomer} order(s) belong to customers not in the customers file, and were left out. Many of them usually means the customers export is older than the orders export.`);

  const result: LiftResult = {
    label: request.label ?? null, outcome, start, end, beforeStart,
    holdoutFingerprint: fingerprintIds(heldIds), groups: sizes, in: cin, before: cbefore,
    verdict, words: describe(outcome, cin, verdict), beforeAlike, extra, leaks, skipped, warnings, history: null,
  };
  if (request.history) result.history = recordLift(result, resolve(request.history));
  return result;
}

/** Add a read to the lift history, once. Counts only. */
function recordLift(r: LiftResult, path: string): NonNullable<LiftResult["history"]> {
  const entry = {
    label: r.label, outcome: r.outcome, start: r.start, end: r.end, before_start: r.beforeStart,
    holdout_fingerprint: r.holdoutFingerprint, groups: r.groups, in: r.in, before: r.before,
    verdict: r.verdict, words: r.words, before_alike: r.beforeAlike, extra: r.extra, leaks: r.leaks, skipped: r.skipped,
    warnings: r.warnings,
  };
  const line = JSON.stringify(entry);
  if (existsSync(path)) {
    const lines = readFileSync(path, "utf8").split("\n").filter((l) => l.trim() !== "");
    if (lines.includes(line)) return { path, recorded: false, reason: "This read is already in the history." };
  }
  appendFileSync(path, `${line}\n`);
  return { path, recorded: true };
}
