import { normaliseQuery, validateDefinitions, type Definition } from "./definitions";
import { describeCondition, describeSetting, SETTING_KEYS } from "./describe";
import { validateRowRules } from "./rulescheck";
import type { RowRule, Rules } from "./types";

// No imports that need Node: the rules page in the browser uses this file as
// it is, so the page and `siftdata approve` can never disagree.
//
// Proposed rules. An agent may draft rules and definitions into a proposals
// file. Sift never enforces that file. A person reads each one and approves
// it, and only then does it move into the rules file.
//
//   {
//     "kind": "sift-proposals",
//     "definitions": { "active": { "where": {...}, "note": "...", "source": "..." } },
//     "row_rules": [ { "name": "...", "must": {...} } ],
//     "settings": { "key_fields": ["email"], "hands_off": ["owner"] }
//   }

export type Proposals = {
  kind: "sift-proposals";
  definitions?: Record<string, Definition>;
  row_rules?: RowRule[];
  /** Other top-level settings of a rules file, each approved as one item. */
  settings?: Record<string, unknown>;
};

export type ProposalItem = {
  kind: "definition" | "row_rule" | "setting";
  name: string;
  /** How to name it on the command line: definition:active, rule:..., setting:key_fields. */
  ref: string;
  /** Plain English. */
  text: string;
  note?: string;
  source?: string;
  /** new: not in the rules file. changes: replaces what is there. same: already approved as written. */
  status: "new" | "changes" | "same";
  /** For a change: what the rules file says now, in plain English. */
  was?: string;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Check a parsed proposals file. `approved` names the definitions the
 * rules file already has, which a proposal may build on. */
export function checkProposals(raw: unknown, path: string, approved: string[] = []): Proposals {
  if (!isObject(raw) || raw.kind !== "sift-proposals") {
    throw new Error(`${path} is not a Sift proposals file. It must be a JSON object with "kind": "sift-proposals".`);
  }
  for (const k of Object.keys(raw)) {
    if (!["kind", "definitions", "row_rules", "settings"].includes(k)) {
      throw new Error(`The proposals file has an unknown key ${k}. It takes definitions, row_rules and settings.`);
    }
  }
  validateDefinitions(raw.definitions, "proposals.definitions", approved);
  try {
    validateRowRules({ row_rules: raw.row_rules as RowRule[] | undefined });
  } catch (e) {
    throw new Error((e instanceof Error ? e.message : String(e)).replace(/^rules\./, "proposals."));
  }
  if (raw.settings !== undefined) {
    if (!isObject(raw.settings)) throw new Error("proposals.settings must be an object of rules-file settings.");
    for (const k of Object.keys(raw.settings)) {
      if (!SETTING_KEYS.includes(k)) {
        throw new Error(`proposals.settings has ${k}, which is not a setting a proposal can carry. It takes: ${SETTING_KEYS.join(", ")}.`);
      }
    }
  }
  return raw as Proposals;
}

/** A definition in plain English: its condition, its query, or both. */
export function describeDefinition(name: string, d: Definition): string {
  const parts: string[] = [];
  if (d.where !== undefined) parts.push(`means: ${describeCondition(d.where)}`);
  if (d.query !== undefined) parts.push(`is computed by this query: ${d.query.replace(/\s+/g, " ").trim()}`);
  return `"${name}" ${parts.join(", and ")}.`;
}

/** What a definition means, without the notes around it. */
const meaning = (d: Definition) => ({ where: d.where ?? null, query: d.query === undefined ? null : normaliseQuery(d.query) });

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
  return v;
}

/** Every proposal as one item a person can read, with how it compares to the rules file. */
export function listProposals(p: Proposals, rules: Rules): ProposalItem[] {
  const items: ProposalItem[] = [];
  for (const [name, d] of Object.entries(p.definitions ?? {})) {
    const now = rules.definitions?.[name];
    items.push({
      kind: "definition", name, ref: `definition:${name}`,
      text: describeDefinition(name, d),
      ...(d.note ? { note: d.note } : {}), ...(d.source ? { source: d.source } : {}),
      status: !now ? "new" : same(meaning(now), meaning(d)) ? "same" : "changes",
      ...(now && !same(meaning(now), meaning(d)) ? { was: describeDefinition(name, now) } : {}),
    });
  }
  for (const r of p.row_rules ?? []) {
    const now = (rules.row_rules ?? []).find((x) => x.name === r.name);
    items.push({
      kind: "row_rule", name: r.name, ref: `rule:${r.name}`,
      text: `Every row must have: ${describeCondition(r.must)}.`,
      ...(r.note ? { note: r.note } : {}),
      status: !now ? "new" : same(now.must, r.must) ? "same" : "changes",
      ...(now && !same(now.must, r.must) ? { was: `Every row must have: ${describeCondition(now.must)}.` } : {}),
    });
  }
  for (const [key, value] of Object.entries(p.settings ?? {})) {
    const now = (rules as Record<string, unknown>)[key];
    items.push({
      kind: "setting", name: key, ref: `setting:${key}`,
      text: describeSetting(key, value),
      status: now === undefined ? "new" : same(now, value) ? "same" : "changes",
      ...(now !== undefined && !same(now, value) ? { was: describeSetting(key, now) } : {}),
    });
  }
  return items;
}

/**
 * Move the named proposals into the rules. Returns new objects and changes
 * neither argument. The merged rules are checked before they are returned, so
 * a caller never writes a rules file that would not load.
 *
 * `today` dates each approved definition. It never changes a count.
 */
export function mergeApproved(rulesIn: Rules, proposalsIn: Proposals, refs: string[], today: string): { rules: Rules; proposals: Proposals } {
  const rules = structuredClone(rulesIn) as Rules & Record<string, unknown>;
  const p = structuredClone(proposalsIn);
  const known = listProposals(p, rules).map((i) => i.ref);
  const unknown = refs.filter((r) => !known.includes(r));
  if (unknown.length) throw new Error(`The proposals file has no ${unknown.join(", ")}. It has: ${known.join(", ") || "nothing"}.`);

  for (const ref of refs) {
    const [kind, ...rest] = ref.split(":");
    const name = rest.join(":");
    if (kind === "definition") {
      const { ...d } = p.definitions![name];
      rules.definitions = { ...(rules.definitions ?? {}), [name]: { ...d, approved: today } };
      delete p.definitions![name];
    } else if (kind === "rule") {
      const rule = p.row_rules!.find((r) => r.name === name)!;
      const list = (rules.row_rules ?? []).filter((r) => r.name !== name);
      rules.row_rules = [...list, rule];
      p.row_rules = p.row_rules!.filter((r) => r.name !== name);
    } else {
      rules[name] = p.settings![name];
      delete p.settings![name];
    }
  }
  // The merged rules must stand up on their own before they replace anything.
  validateDefinitions(rules.definitions);
  validateRowRules(rules);
  return { rules, proposals: tidy(p) };
}

/** Drop the proposals named, e.g. the ones a person said no to. */
export function dropProposals(proposalsIn: Proposals, refs: string[]): Proposals {
  const p = structuredClone(proposalsIn);
  for (const ref of refs) {
    const [kind, ...rest] = ref.split(":");
    const name = rest.join(":");
    if (kind === "definition") delete p.definitions?.[name];
    else if (kind === "rule") p.row_rules = p.row_rules?.filter((r) => r.name !== name);
    else delete p.settings?.[name];
  }
  return tidy(p);
}

function tidy(p: Proposals): Proposals {
  for (const key of ["definitions", "settings"] as const) {
    if (p[key] && Object.keys(p[key]!).length === 0) delete p[key];
  }
  if (p.row_rules && p.row_rules.length === 0) delete p.row_rules;
  return p;
}
