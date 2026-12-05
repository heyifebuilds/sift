import { looksPersonal, PERSONAL, showValue, WITHHELD } from "./profile";

// Listing IDs. Counts say how many; a person acting on them needs to know
// which. When asked (listKeys), match, count and the fix dry run give back up
// to 100 of the IDs behind a count, in byte order so both engines agree. A
// key that is personal (an email, a phone, a name), by its column name or by
// its values, is withheld unless the person agreed.

export const MAX_LIST_KEYS = 100;

export type KeyList =
  | { total: number; values: string[]; more: number }
  | { total: number; withheld: string };

/** listKeys as asked: undefined, or a whole number from 1 to 100. */
export function checkListKeys(n: unknown, what = "listKeys"): number | undefined {
  if (n === undefined) return undefined;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_LIST_KEYS) {
    throw new Error(`${what} must be a whole number from 1 to ${MAX_LIST_KEYS}: how many IDs to list.`);
  }
  return n;
}

/** The list to give back: the first n of the sorted values, or a note that
 * they were withheld. `shown` holds at most n values, already in byte order. */
export function keyList(column: string, shown: string[], total: number, allowPersonal = false): KeyList {
  if (!allowPersonal && (PERSONAL.test(column) || looksPersonal(shown))) return { total, withheld: WITHHELD };
  return { total, values: shown.map(showValue), more: Math.max(0, total - shown.length) };
}
