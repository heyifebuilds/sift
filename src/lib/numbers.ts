// How Sift reads a number cell, everywhere: sums, number conditions and both
// engines. One reading, so a value that counts in a sum also counts in "over
// 100", and a value that can't be read is skipped and said, never guessed.

const NUMBER_CELL = /^(-)?[£$€]?(-)?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?(?:[eE]([+-]?\d{1,4}))?$/;

/** A number cell as its digits and a power of ten: "£1,200.50" is 120050
 * x 10^-2, "1e21" is 1 x 10^21. null when it isn't a number Sift reads
 * (text, "1.234,56" with a decimal comma, "£ 5" with a space). */
export function numberParts(raw: string): { digits: bigint; exp: number } | null {
  const m = raw.trim().match(NUMBER_CELL);
  if (!m || (m[3] === undefined && m[4] === undefined) || (m[1] && m[2])) return null;
  // An exponent is only read on a plain number, never on a currency amount.
  if (m[5] !== undefined && /[£$€,]/.test(raw)) return null;
  const frac = m[4] ?? "";
  let digits = BigInt(((m[3] ?? "0").replace(/,/g, "")) + frac);
  if (m[1] || m[2]) digits = -digits;
  return { digits, exp: Number(m[5] ?? 0) - frac.length };
}

/** A number cell as a JS number for comparing, or null. */
export function cellNumber(raw: string): number | null {
  const p = numberParts(raw);
  return p === null ? null : Number(`${p.digits}e${p.exp}`);
}
