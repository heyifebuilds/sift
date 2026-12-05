// How Sift reads a number cell, everywhere: sums, number conditions and both
// engines. One reading, so a value that counts in a sum also counts in "over
// 100", and a value that can't be read is skipped and said, never guessed.

const NUMBER_CELL = /^(\()?([-+])?[£$€]?([-+])?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d*))?(?:[eE]([+-]?\d{1,4}))?(\))?$/;

/** A number cell as its digits and a power of ten: "£1,200.50" is 120050
 * x 10^-2, "1e21" is 1 x 10^21. A leading + is read ("+4" is 4), so is a
 * trailing point ("1." is 1), and brackets mean negative as in accounts
 * ("(5.00)" is -5). null when it isn't a number Sift reads (text, "1.234,56"
 * with a decimal comma, "£ 5" with a space). */
export function numberParts(raw: string): { digits: bigint; exp: number } | null {
  const m = raw.trim().match(NUMBER_CELL);
  if (!m) return null;
  const [, open, sign1, sign2, whole, fracRaw, exp, close] = m;
  const frac = fracRaw ?? "";
  if ((whole === undefined && frac === "") || (sign1 && sign2)) return null;
  // Brackets come as a pair, and never with a sign of their own.
  if ((open === undefined) !== (close === undefined) || (open && (sign1 || sign2))) return null;
  // An exponent is only read on a plain number, never on a currency amount.
  if (exp !== undefined && /[£$€,()]/.test(raw)) return null;
  let digits = BigInt(((whole ?? "0").replace(/,/g, "")) + frac);
  if (open || sign1 === "-" || sign2 === "-") digits = -digits;
  return { digits, exp: Number(exp ?? 0) - frac.length };
}

/** A number cell as a JS number for comparing, or null. */
export function cellNumber(raw: string): number | null {
  const p = numberParts(raw);
  return p === null ? null : Number(`${p.digits}e${p.exp}`);
}
