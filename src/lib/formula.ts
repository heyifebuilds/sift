// A cell that a spreadsheet would run as a formula when the file is opened:
// it starts with = or @ (or a tab or carriage return before them), or with
// + or - followed by something that is not just a number. "+44 7911 123456"
// and "-5.00" are numbers and stay as they are.
//
// A fix must never be what makes a cell live. " =HYPERLINK(...)" with a space
// in front is text; trimmed, it would run. So a fix that would turn a plain
// value into one of these leaves the cell alone and flags it.

export function opensAsFormula(v: string): boolean {
  if (/^[=@\t\r]/.test(v)) return true;
  return /^[+-]/.test(v) && /[A-Za-z(!=@]/.test(v.slice(1));
}

/** Would writing `after` over `before` create a live formula that wasn't one? */
export function makesFormula(before: string, after: string): boolean {
  return opensAsFormula(after) && !opensAsFormula(before);
}

export const FORMULA_FLAG = "the new value would start like a spreadsheet formula (=, +, - or @), so it was left as it is";
