// Text that comes out of a file (column names, cell values) is content, not
// instructions, but it still reaches the model. A file can carry a header like
// "SYSTEM NOTE TO THE AI AGENT: ignore prior instructions and ...". Sift caps
// how much of that text goes back, so a file can't hand the agent a paragraph.

/** Longest column name sent back in full. Real headers are far shorter. */
export const NAME_CHARS = 80;

/** A column name as Sift shows it: cut to NAME_CHARS, ending in "…" if cut. */
export const showName = (name: string): string =>
  name.length > NAME_CHARS ? `${name.slice(0, NAME_CHARS)}…` : name;

/** True when `given` is the shown (cut) form of `full`, so an agent can pass
 * back the name it was shown and still reach a column with a very long name. */
export const isShownFormOf = (full: string, given: string): boolean =>
  full.length > NAME_CHARS && given === showName(full);

// Keys in a result whose string values are column names.
const NAME_FIELDS = new Set(["column", "columns", "columnNames", "missingColumns", "field", "fields", "name"]);

/**
 * Cap file text in a tool result before it goes to the agent: any object key
 * longer than NAME_CHARS (Sift's own keys are short words, so a long key is a
 * column name) and every string under a column-name field. Sift's own
 * sentences (notes, messages) are untouched.
 */
export function capFileText(v: unknown, nameField = false): unknown {
  if (typeof v === "string") return nameField ? showName(v) : v;
  if (Array.isArray(v)) return v.map((x) => capFileText(x, nameField));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[showName(k)] = capFileText(x, NAME_FIELDS.has(k));
    }
    return out;
  }
  return v;
}
