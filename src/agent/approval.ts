import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256Hex } from "../lib/sha256";
import { listProposals, parseProposals, textPrint, type Seen } from "./proposals";
import type { Rules } from "./types";

// Approving in the chat. Only a person may approve a definition, so the
// approval can't be a plain tool call: the agent would be approving its own
// proposal. It goes through Claude Code's permission prompt instead.
//
//   1. The agent calls sift_terms with approve.
//   2. Sift's hook sees the call first. It makes Claude Code show the person
//      the exact definitions, with allow and deny, and leaves a ticket for
//      those exact files and items.
//   3. If the person allows it, the tool runs, finds the ticket, and writes.
//
// With no hook there is no ticket, and in a mode where Claude Code doesn't
// stop to ask, the hook refuses. Either way the tool writes nothing and says
// to approve in a terminal. Like `siftdata approve`, this is a speed bump,
// not a lock: an agent that can write any file could forge a ticket.

export const TICKET_MINUTES = 10;
export const MAX_ITEMS = 5;
/** The Claude Code modes in which a hook's "ask" is put to a person. */
export const ASKING_MODES = ["default", "acceptEdits", "plan"];

export type ApproveArgs = { rules: string; proposals: string; items: string[] };

export function readApproveArgs(raw: unknown): ApproveArgs {
  const a = raw as Record<string, unknown>;
  if (typeof a !== "object" || a === null || typeof a.rules !== "string" || typeof a.proposals !== "string" || !Array.isArray(a.items) || a.items.length === 0 || !a.items.every((x) => typeof x === "string")) {
    throw new Error('approve needs rules and proposals (absolute paths) and items, e.g. {"rules": "/abs/rules.json", "proposals": "/abs/sift.proposals.json", "items": ["definition:paying"]}.');
  }
  if (a.items.length > MAX_ITEMS) throw new Error(`approve takes up to ${MAX_ITEMS} items at a time, so the person can read each one.`);
  if (!a.rules.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(a.rules)) throw new Error("approve.rules must be an absolute path.");
  if (!a.proposals.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(a.proposals)) throw new Error("approve.proposals must be an absolute path.");
  return { rules: a.rules, proposals: a.proposals, items: [...new Set(a.items as string[])] };
}

function read(a: ApproveArgs): { seen: Seen; rules: Rules; proposalsText: string } {
  let proposalsText: string;
  try { proposalsText = readFileSync(a.proposals, "utf8"); } catch { throw new Error(`Could not read the proposals file at ${a.proposals}.`); }
  const rulesText = existsSync(a.rules) ? readFileSync(a.rules, "utf8") : null;
  let rules: Rules = {};
  if (rulesText !== null) { try { rules = JSON.parse(rulesText) as Rules; } catch { throw new Error(`The rules file at ${a.rules} is not valid JSON.`); } }
  return { seen: { proposals: textPrint(proposalsText), rules: rulesText === null ? null : textPrint(rulesText) }, rules, proposalsText };
}

const ticketDir = (rulesFile: string) => join(dirname(rulesFile), ".sift", "approvals");
/** One ticket per exact ask: these items, in these files as they are now. */
const ticketId = (a: ApproveArgs, seen: Seen) => sha256Hex(JSON.stringify([a.rules, a.proposals, [...a.items].sort(), seen.proposals, seen.rules])).slice(0, 24);

/** What the person is shown, and the ticket their yes will be matched to. */
export function approvalPrompt(a: ApproveArgs): { text: string; id: string } {
  const { seen, rules, proposalsText } = read(a);
  const p = parseProposals(proposalsText, a.proposals, Object.keys(rules.definitions ?? {}));
  const items = listProposals(p, rules);
  const lines: string[] = [];
  for (const ref of a.items) {
    const item = items.find((i) => i.ref === ref);
    if (!item) throw new Error(`The proposals file has no ${ref}. It has: ${items.map((i) => i.ref).join(", ") || "nothing"}.`);
    if (item.status === "same") throw new Error(`${ref} is already approved as written.`);
    lines.push(`${item.status === "new" ? "NEW" : "CHANGE"}: ${item.text}`);
    if (item.was) lines.push(`  Now: ${item.was}`);
    if (item.note) lines.push(`  Note: ${item.note}`);
    if (item.source) lines.push(`  Source: ${item.source}`);
  }
  return {
    id: ticketId(a, seen),
    text: [`Sift: approve ${a.items.length === 1 ? "this" : `these ${a.items.length}`} for ${a.rules}?`, ...lines, "Allow writes it to the rules file as approved by you today. Deny leaves everything as it is."].join("\n"),
  };
}

export function issueTicket(a: ApproveArgs, id: string, now: number): void {
  const dir = ticketDir(a.rules);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    try { if (now - statSync(p).mtimeMs > TICKET_MINUTES * 60_000) unlinkSync(p); } catch { /* gone already */ }
  }
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ at: new Date(now).toISOString(), items: a.items }) + "\n", { mode: 0o600 });
}

/** The tool's side: is there a ticket for exactly this ask, still fresh?
 * It is used up here, so one yes approves once. */
export function redeemTicket(a: ApproveArgs, now: number): Seen {
  const { seen } = read(a);
  const path = join(ticketDir(a.rules), `${ticketId(a, seen)}.json`);
  let fresh = false;
  try { fresh = now - statSync(path).mtimeMs <= TICKET_MINUTES * 60_000; } catch { fresh = false; }
  try { unlinkSync(path); } catch { /* none */ }
  if (!fresh) {
    throw new Error(
      "Nothing was approved. Approving in the chat needs Sift's hook, which makes Claude Code ask the person first, and no such ask was allowed for these items as the files stand now. " +
      `The person can approve in their own terminal instead: npx @heyife/siftdata approve ${a.proposals} --rules ${a.rules}. Do not run that for them.`,
    );
  }
  return seen;
}
