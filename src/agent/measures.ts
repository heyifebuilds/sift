import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { isBlank, parseDate } from "../lib/normalize";
import { toPence } from "./match";
import { readCsvFile, requireColumn } from "./read";
import { byteOrder } from "./profile";
import { keyList, type KeyList } from "./keys";

// Health measures. The same definitions give the same numbers every time, for
// every complete month the order history covers. Read-only, counts only, never
// rows. Definitions: docs/measures.md.

export type Definitions = {
  as_of: string;
  accounts: {
    file: string; id: string; signup_date: string;
    /** Optional summary columns the accounts file keeps about its own
     * orders. Named ones are checked against the orders file. */
    order_count?: string; total_value?: string; first_order_date?: string; last_order_date?: string;
  };
  orders: { file: string; account_id: string; date: string; value: string };
  activation_window_days: number;
  dormant_after_days: number;
};

export type MonthMeasures = {
  /** "YYYY-MM". */
  month: string;
  /** Accounts that signed up in the month. */
  newCustomers: number;
  /** Accounts signed up by the month's end. */
  onboarded: number;
  /** Accounts with at least one order in the month. */
  active: number;
  /** active / onboarded, 0 to 1, four decimals. null when nobody had signed up. */
  activeShare: number | null;
  /** The same as a percentage with one decimal, e.g. "33.0%". */
  activeSharePct: string | null;
  /** Sum of order value in the month, added in whole pence. Two decimals. */
  revenue: number;
  orders: number;
  /** orders / active, two decimals. null when nobody ordered. */
  ordersPerActive: number | null;
  /** Of the month's sign-ups, how many placed a first order 0 to window days
   * after signing up. null until every sign-up in the month has had the full
   * window, and when nobody signed up. */
  activated: number | null;
  activationRate: number | null;
  activationRatePct: string | null;
  /** Median days from sign-up to first order, for those activated. One decimal. */
  timeToActivation: number | null;
  /** Of the accounts active this month, how many ordered again next month.
   * null until next month is complete. */
  repeated: number | null;
  /** repeated / active. null when nobody was active, or next month isn't complete. */
  repeatRate: number | null;
  repeatRatePct: string | null;
  /** Accounts that had ordered before the month, but not in the dormant_after_days before it. */
  dormant: number;
  /** Of those, how many ordered in the month. */
  wonBack: number;
  /** wonBack / dormant. null when nobody was dormant. */
  winBackRate: number | null;
  winBackRatePct: string | null;
};

export type Skipped = {
  accountsRepeated: number;
  accountsNoSignup: number;
  ordersUnknownAccount: number;
  /** What those orders were worth, so the gap can be quoted. */
  ordersUnknownAccountValue: number;
  ordersBadDate: number;
  ordersBadValue: number;
  ordersOnOrAfterAsOf: number;
  /** Accounts whose first order is dated before their sign-up. Not activated, and flagged. */
  firstOrderBeforeSignup: number;
};

/** Across every complete month and the rest of the orders before as_of. */
export type Totals = {
  /** Orders kept: a known account, a readable date before as_of and a readable value. */
  orders: number;
  /** Accounts with at least one kept order. */
  accountsWithOrders: number;
  /** Sum of the kept orders' values, added in whole pence. Two decimals. */
  revenue: number;
};

/** The accounts file's own summary of each account's orders, checked against
 * the orders file. A summary that has drifted from the order records is an
 * audit finding: the measures use the orders, so they are right, but anything
 * else built on the summary is not. */
export type SummaryCheck = {
  /** Accounts in both files that the check compared. */
  accountsCompared: number;
  /** Per summary column named in the definitions: accounts that disagree. */
  disagree: Partial<Record<"order_count" | "total_value" | "first_order_date" | "last_order_date", number>>;
  /** The accounts that disagree on any column, the first 20 IDs. */
  accounts: KeyList;
};

export type MeasuresResult = {
  asOf: string;
  definitions: Definitions;
  months: MonthMeasures[];
  totals: Totals;
  /** Only when the definitions name summary columns in the accounts file. */
  summaryCheck?: SummaryCheck;
  skipped: Skipped;
  warnings: string[];
};

const SUMMARY_COLUMNS = ["order_count", "total_value", "first_order_date", "last_order_date"] as const;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Read a definitions file. Relative file paths are read from its own folder. */
export function loadDefinitions(path: string): Definitions {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(e instanceof SyntaxError
      ? `The definitions file at ${path} is not valid JSON.`
      : `Could not read the definitions file at ${path}.`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`The definitions file at ${path} must hold a JSON object.`);
  }
  const d = raw as Record<string, any>;
  if (typeof d.as_of !== "string" || !ISO.test(d.as_of)) {
    throw new Error(`as_of is required, as an ISO date like 2026-11-01. Sift never uses the clock, so the numbers stay repeatable.`);
  }
  const need = (part: string, fields: string[]) => {
    const o = d[part];
    if (typeof o !== "object" || o === null) throw new Error(`${part} is required, with ${fields.join(", ")}.`);
    for (const f of fields) {
      if (typeof o[f] !== "string" || o[f].trim() === "") throw new Error(`${part}.${f} is required.`);
    }
    return o;
  };
  const accounts = need("accounts", ["file", "id", "signup_date"]);
  for (const f of SUMMARY_COLUMNS) {
    if (accounts[f] !== undefined && (typeof accounts[f] !== "string" || accounts[f].trim() === "")) {
      throw new Error(`accounts.${f} is optional, but when given it must name a column.`);
    }
  }
  const summary = Object.fromEntries(SUMMARY_COLUMNS.filter((f) => accounts[f] !== undefined).map((f) => [f, accounts[f] as string]));
  const orders = need("orders", ["file", "account_id", "date", "value"]);
  const days = (name: string, fallback: number) => {
    const v = d[name] ?? fallback;
    if (!Number.isInteger(v) || v < 1) throw new Error(`${name} must be a whole number of days, 1 or more.`);
    return v as number;
  };
  const here = dirname(path);
  const at = (f: string) => (isAbsolute(f) ? f : resolve(here, f));
  return {
    as_of: d.as_of,
    accounts: { file: at(accounts.file), id: accounts.id, signup_date: accounts.signup_date, ...summary },
    orders: { file: at(orders.file), account_id: orders.account_id, date: orders.date, value: orders.value },
    activation_window_days: days("activation_window_days", 30),
    dormant_after_days: days("dormant_after_days", 60),
  };
}

const roundHalfUp = (x: number) => Math.sign(x) * Math.round(Math.abs(x));
const monthOf = (iso: string) => iso.slice(0, 7);

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

function readDay(v: string): string | null {
  if (isBlank(v)) return null;
  const p = parseDate(v, true);
  return p ? p.iso : null;
}

export function measure(defs: Definitions): MeasuresResult {
  const asOf = defs.as_of;
  const accountsDs = readCsvFile(defs.accounts.file);
  const ordersDs = readCsvFile(defs.orders.file);
  const aId = requireColumn(accountsDs, defs.accounts.id, "The accounts file");
  const aSignup = requireColumn(accountsDs, defs.accounts.signup_date, "The accounts file");
  const oAcct = requireColumn(ordersDs, defs.orders.account_id, "The orders file");
  const oDate = requireColumn(ordersDs, defs.orders.date, "The orders file");
  const oValue = requireColumn(ordersDs, defs.orders.value, "The orders file");

  const skipped: Skipped = {
    accountsRepeated: 0, accountsNoSignup: 0,
    ordersUnknownAccount: 0, ordersUnknownAccountValue: 0,
    ordersBadDate: 0, ordersBadValue: 0, ordersOnOrAfterAsOf: 0,
    firstOrderBeforeSignup: 0,
  };

  // Accounts: one sign-up date each. A repeated ID counts once, at its earliest date.
  const signup = new Map<string, string>();
  const seen = new Set<string>();
  const noSignup = new Set<string>();
  for (const row of accountsDs.rows) {
    const id = (row[aId] ?? "").trim();
    if (id === "") continue;
    if (seen.has(id)) skipped.accountsRepeated++;
    seen.add(id);
    const day = readDay(row[aSignup] ?? "");
    if (day === null) {
      noSignup.add(id);
      continue;
    }
    const had = signup.get(id);
    if (had === undefined || day < had) signup.set(id, day);
  }
  for (const id of signup.keys()) noSignup.delete(id);
  skipped.accountsNoSignup = noSignup.size;

  // Orders: kept only when the account, the date and the value are all readable.
  type Order = { acct: string; month: string; day: number; pence: number };
  const kept: Order[] = [];
  // First order date per account. An order whose value can't be read still
  // happened, so its date counts here even though it adds nothing to revenue.
  const firstOrder = new Map<string, string>();
  let unknownPence = 0;
  for (const row of ordersDs.rows) {
    const acct = (row[oAcct] ?? "").trim();
    if (!signup.has(acct)) {
      if (noSignup.has(acct)) continue; // counted with its account
      skipped.ordersUnknownAccount++;
      unknownPence += toPence(row[oValue] ?? "") ?? 0;
      continue;
    }
    const day = readDay(row[oDate] ?? "");
    if (day === null) {
      skipped.ordersBadDate++;
      continue;
    }
    if (day >= asOf) {
      skipped.ordersOnOrAfterAsOf++;
      continue;
    }
    const had = firstOrder.get(acct);
    if (had === undefined || day < had) firstOrder.set(acct, day);
    const pence = toPence(row[oValue] ?? "");
    if (pence === null) {
      skipped.ordersBadValue++;
      continue;
    }
    kept.push({ acct, month: monthOf(day), day: dayNumber(day), pence });
  }
  skipped.ordersUnknownAccountValue = unknownPence / 100;

  // Complete months only: from the first sign-up or order to the month before as_of.
  const lastMonth = (() => {
    const [y, m] = asOf.split("-").map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  })();
  const starts = [...[...signup.values()].map(monthOf), ...kept.map((o) => o.month)].sort();
  const window = defs.activation_window_days;
  const dayNo = (iso: string) => {
    const [y, mo, d] = iso.split("-").map(Number);
    return Date.UTC(y, mo - 1, d) / 86_400_000;
  };
  const gapOf = (id: string) => {
    const f = firstOrder.get(id);
    return f === undefined ? null : dayNo(f) - dayNo(signup.get(id)!);
  };
  for (const id of signup.keys()) {
    const g = gapOf(id);
    if (g !== null && g < 0) skipped.firstOrderBeforeSignup++;
  }
  const lastDayOf = (month: string) => dayNo(`${nextMonth(month)}-01`) - 1;
  const startOf = (month: string) => dayNo(`${month}-01`);
  // Orders sorted into months once, and each account's order days in order.
  const byMonth = new Map<string, Order[]>();
  const daysByAcct = new Map<string, number[]>();
  for (const o of kept) {
    const list = byMonth.get(o.month);
    if (list) list.push(o);
    else byMonth.set(o.month, [o]);
    const ds = daysByAcct.get(o.acct);
    if (ds) ds.push(o.day);
    else daysByAcct.set(o.acct, [o.day]);
  }
  for (const ds of daysByAcct.values()) ds.sort((a, b) => a - b);
  const activeIn = (month: string) => new Set((byMonth.get(month) ?? []).map((o) => o.acct));
  const pct = (part: number, whole: number) => `${(roundHalfUp((part * 1000) / whole) / 10).toFixed(1)}%`;
  const share = (part: number, whole: number) => Math.round((part / whole) * 10000) / 10000;
  const months: MonthMeasures[] = [];
  if (starts.length > 0) {
    const signupMonths = [...signup.values()].map(monthOf);
    for (let month = starts[0]; month <= lastMonth; month = nextMonth(month)) {
      const inMonth = byMonth.get(month) ?? [];
      const activeSet = activeIn(month);
      const active = activeSet.size;
      const onboarded = signupMonths.filter((s) => s <= month).length;
      const pence = inMonth.reduce((a, o) => a + o.pence, 0);
      const share10 = onboarded === 0 ? null : roundHalfUp((active * 1000) / onboarded);
      // Activation, once every sign-up in the month has had the whole window.
      const cohort = [...signup.entries()].filter(([, d]) => monthOf(d) === month).map(([id]) => id);
      const windowClosed = dayNo(asOf) - lastDayOf(month) >= window;
      let activated: number | null = null;
      let rate10: number | null = null;
      let timeToActivation: number | null = null;
      // Repeat, once next month is complete too.
      const repeatReady = startOf(nextMonth(nextMonth(month))) <= dayNo(asOf);
      let repeated: number | null = null;
      if (repeatReady) {
        const next = activeIn(nextMonth(month));
        repeated = [...activeSet].filter((id) => next.has(id)).length;
      }
      // Win-back: ordered before the month, but not in the dormant days before it.
      const start = startOf(month);
      const cutoff = start - defs.dormant_after_days;
      let dormant = 0;
      let wonBack = 0;
      for (const [id, ds] of daysByAcct) {
        let latest = -Infinity;
        for (const d of ds) {
          if (d >= start) break;
          latest = d;
        }
        if (latest !== -Infinity && latest < cutoff) {
          dormant++;
          if (activeSet.has(id)) wonBack++;
        }
      }
      if (windowClosed && cohort.length > 0) {
        const gaps = cohort.map(gapOf).filter((g): g is number => g !== null && g >= 0 && g <= window).sort((a, b) => a - b);
        activated = gaps.length;
        rate10 = roundHalfUp((activated * 1000) / cohort.length);
        if (gaps.length > 0) {
          const n = gaps.length;
          const med = n % 2 ? gaps[(n - 1) / 2] : (gaps[n / 2 - 1] + gaps[n / 2]) / 2;
          timeToActivation = roundHalfUp(med * 10) / 10;
        }
      }
      months.push({
        month,
        newCustomers: signupMonths.filter((s) => s === month).length,
        onboarded,
        active,
        activeShare: onboarded === 0 ? null : Math.round((active / onboarded) * 10000) / 10000,
        activeSharePct: share10 === null ? null : `${(share10 / 10).toFixed(1)}%`,
        revenue: pence / 100,
        orders: inMonth.length,
        ordersPerActive: active === 0 ? null : roundHalfUp((inMonth.length * 100) / active) / 100,
        activated,
        activationRate: activated === null ? null : Math.round((activated / cohort.length) * 10000) / 10000,
        activationRatePct: rate10 === null ? null : `${(rate10 / 10).toFixed(1)}%`,
        timeToActivation,
        repeated,
        repeatRate: repeated === null || active === 0 ? null : share(repeated, active),
        repeatRatePct: repeated === null || active === 0 ? null : pct(repeated, active),
        dormant,
        wonBack,
        winBackRate: dormant === 0 ? null : share(wonBack, dormant),
        winBackRatePct: dormant === 0 ? null : pct(wonBack, dormant),
      });
    }
  }

  const totals: Totals = {
    orders: kept.length,
    accountsWithOrders: new Set(kept.map((o) => o.acct)).size,
    revenue: kept.reduce((a, o) => a + o.pence, 0) / 100,
  };
  const summaryCheck = checkSummary(defs, accountsDs, ordersDs, aId, oAcct, oDate, oValue);

  const warnings: string[] = [];
  if (summaryCheck) {
    for (const [col, n] of Object.entries(summaryCheck.disagree)) {
      if (n! > 0) warnings.push(`${n} account(s): ${defs.accounts[col as keyof Definitions["accounts"]]} in the accounts file disagrees with the orders file. The measures use the orders, so they stand; anything built on that column is off. The IDs are in summaryCheck.accounts.`);
    }
  }
  if (skipped.ordersUnknownAccount > 0) {
    warnings.push(`${skipped.ordersUnknownAccount} order(s) worth ${skipped.ordersUnknownAccountValue.toFixed(2)} belong to accounts not in the accounts file, so they were left out.`);
  }
  if (skipped.accountsRepeated > 0) {
    warnings.push(`${skipped.accountsRepeated} account(s) appear more than once in the accounts file; each is counted once, at its earliest sign-up date.`);
  }
  if (skipped.accountsNoSignup > 0) {
    warnings.push(`${skipped.accountsNoSignup} account(s) have no readable sign-up date, so they and their orders are left out of every measure.`);
  }
  if (skipped.firstOrderBeforeSignup > 0) {
    warnings.push(`${skipped.firstOrderBeforeSignup} account(s) have a first order before their sign-up date. They count as not activated. Worth checking which date is wrong.`);
  }
  if (skipped.ordersBadDate > 0) warnings.push(`${skipped.ordersBadDate} order(s) have no readable date and were left out.`);
  if (skipped.ordersBadValue > 0) warnings.push(`${skipped.ordersBadValue} order(s) have a value that isn't a number and were left out.`);
  if (skipped.ordersOnOrAfterAsOf > 0) {
    warnings.push(`${skipped.ordersOnOrAfterAsOf} order(s) are dated on or after as_of (${asOf}) and were left out.`);
  }

  return { asOf, definitions: defs, months, totals, ...(summaryCheck ? { summaryCheck } : {}), skipped, warnings };
}

/** Compare the accounts file's summary columns with the orders themselves:
 * every order row for the account, whatever its date, since a summary counts
 * them all. Values are compared as numbers, in pence, and as days. */
function checkSummary(
  defs: Definitions,
  accountsDs: ReturnType<typeof readCsvFile>,
  ordersDs: ReturnType<typeof readCsvFile>,
  aId: number, oAcct: number, oDate: number, oValue: number,
): SummaryCheck | undefined {
  const named = SUMMARY_COLUMNS.filter((f) => defs.accounts[f] !== undefined);
  if (named.length === 0) return undefined;
  const cols = Object.fromEntries(named.map((f) => [f, requireColumn(accountsDs, defs.accounts[f]!, "The accounts file")]));
  type Agg = { count: number; pence: number; first: string | null; last: string | null };
  const agg = new Map<string, Agg>();
  for (const row of ordersDs.rows) {
    const acct = (row[oAcct] ?? "").trim();
    if (acct === "") continue;
    const a = agg.get(acct) ?? { count: 0, pence: 0, first: null, last: null };
    a.count++;
    a.pence += toPence(row[oValue] ?? "") ?? 0;
    const day = readDay(row[oDate] ?? "");
    if (day !== null) {
      if (a.first === null || day < a.first) a.first = day;
      if (a.last === null || day > a.last) a.last = day;
    }
    agg.set(acct, a);
  }
  const disagree: SummaryCheck["disagree"] = Object.fromEntries(named.map((f) => [f, 0]));
  const off = new Set<string>();
  const compared = new Set<string>();
  for (const row of accountsDs.rows) {
    const id = (row[aId] ?? "").trim();
    if (id === "" || compared.has(id)) continue;
    compared.add(id);
    const a = agg.get(id) ?? { count: 0, pence: 0, first: null, last: null };
    const cell = (f: string) => row[cols[f]] ?? "";
    const differs: Record<string, boolean> = {
      order_count: (toPence(cell("order_count")) ?? 0) !== a.count * 100,
      total_value: (toPence(cell("total_value")) ?? 0) !== a.pence,
      first_order_date: readDay(cell("first_order_date")) !== a.first,
      last_order_date: readDay(cell("last_order_date")) !== a.last,
    };
    for (const f of named) {
      if (differs[f]) {
        disagree[f]!++;
        off.add(id);
      }
    }
  }
  const sorted = [...off].sort(byteOrder);
  return { accountsCompared: compared.size, disagree, accounts: keyList(defs.accounts.id, sorted.slice(0, 20), off.size) };
}
