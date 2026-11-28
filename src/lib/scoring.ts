import type { Dataset } from "./types";
import { fingerprint, parseDate } from "./normalize";
import { isPrivateMode } from "./settings";

// Deterministic, transparent lead scoring. A Persona is a set of weighted rules;
// a lead's score is the sum of the rules it matches, and every contribution is
// recorded as a human-readable reason. No black box, no AI guessing: you set the
// rules, you can see and defend every number, and you extract the range you want.

export type SeniorityTier = "c_suite" | "vp" | "director" | "manager" | "ic" | "unknown";

export const SENIORITY_TIERS: SeniorityTier[] = [
  "c_suite",
  "vp",
  "director",
  "manager",
  "ic",
];

export const SENIORITY_LABEL: Record<SeniorityTier, string> = {
  c_suite: "C-suite",
  vp: "VP",
  director: "Director",
  manager: "Manager / Lead",
  ic: "Individual contributor",
  unknown: "Unknown",
};

export type ScoreRule =
  | { id: string; kind: "keyword"; label: string; column: string; terms: string[]; points: number }
  | {
      id: string;
      kind: "seniority";
      label: string;
      column: string;
      points: Partial<Record<SeniorityTier, number>>;
    }
  | { id: string; kind: "value_in_set"; label: string; column: string; values: string[]; points: number }
  | {
      id: string;
      kind: "list_membership";
      label: string;
      column: string;
      list: string[];
      points: number;
      fuzzy: boolean;
    }
  | {
      id: string;
      kind: "numeric_range";
      label: string;
      column: string;
      min: number | null;
      max: number | null;
      points: number;
    }
  | {
      id: string;
      kind: "date_window";
      label: string;
      column: string;
      withinDays: number | null;
      after: string | null;
      before: string | null;
      points: number;
    };

export type Persona = { name: string; rules: ScoreRule[] };

// Classify a job title into a seniority tier. Order matters: the most senior
// pattern that matches wins ("Managing Director" is C-suite, not Director).
const C_SUITE =
  /\b(chief|ceo|cfo|cto|cmo|coo|ciso|cio|cpo|cro|founder|co-?founder|owner|president|partner|managing director)\b/i;
const VP = /\b(vp|svp|evp|vice[-\s]?president|head of|head)\b/i;
const DIRECTOR = /\b(director)\b/i;
const MANAGER = /\b(manager|mgr|lead|principal|supervisor)\b/i;

export function classifySeniority(title: string): SeniorityTier {
  const t = (title ?? "").trim();
  if (t === "") return "unknown";
  if (C_SUITE.test(t)) return "c_suite";
  if (VP.test(t)) return "vp";
  if (DIRECTOR.test(t)) return "director";
  if (MANAGER.test(t)) return "manager";
  return "ic";
}

const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

export type ScoredRow = { score: number; reasons: string[] };

export function scoreRow(
  row: string[],
  colIndex: Record<string, number>,
  rules: ScoreRule[],
  refMs?: number,
): ScoredRow {
  let score = 0;
  const reasons: string[] = [];
  for (const rule of rules) {
    const ci = colIndex[rule.column];
    const cell = ci != null ? (row[ci] ?? "") : "";
    switch (rule.kind) {
      case "keyword": {
        const hay = cell.toLowerCase();
        const hit = rule.terms.find((t) => t.trim() !== "" && hay.includes(t.trim().toLowerCase()));
        if (hit) {
          score += rule.points;
          reasons.push(`${rule.label || rule.column}: “${hit}” (${sign(rule.points)})`);
        }
        break;
      }
      case "seniority": {
        const tier = classifySeniority(cell);
        const pts = rule.points[tier] ?? 0;
        if (pts !== 0) {
          score += pts;
          reasons.push(`Seniority: ${SENIORITY_LABEL[tier]} (${sign(pts)})`);
        }
        break;
      }
      case "value_in_set": {
        const v = cell.trim().toLowerCase();
        const hit = v !== "" && rule.values.some((x) => x.trim().toLowerCase() === v);
        if (hit) {
          score += rule.points;
          reasons.push(`${rule.label || rule.column}: ${cell.trim()} (${sign(rule.points)})`);
        }
        break;
      }
      case "list_membership": {
        const norm = rule.fuzzy ? fingerprint(cell) : cell.trim().toLowerCase();
        const set = new Set(
          rule.list.map((x) => (rule.fuzzy ? fingerprint(x) : x.trim().toLowerCase())).filter((x) => x !== ""),
        );
        if (norm !== "" && set.has(norm)) {
          score += rule.points;
          reasons.push(`${rule.label || "Priority account"} (${sign(rule.points)})`);
        }
        break;
      }
      case "numeric_range": {
        const n = parseFloat((cell || "").replace(/[^0-9.\-]/g, ""));
        if (
          !Number.isNaN(n) &&
          (rule.min == null || n >= rule.min) &&
          (rule.max == null || n <= rule.max)
        ) {
          score += rule.points;
          reasons.push(`${rule.label || rule.column}: ${cell.trim()} (${sign(rule.points)})`);
        }
        break;
      }
      case "date_window": {
        const p = parseDate(cell, true);
        if (p) {
          const ms = Date.parse(`${p.iso}T00:00:00Z`);
          let ok = true;
          if (rule.withinDays != null && refMs != null) {
            ok = ok && ms <= refMs && refMs - ms <= rule.withinDays * 86400000;
          }
          if (rule.after) ok = ok && p.iso >= rule.after;
          if (rule.before) ok = ok && p.iso <= rule.before;
          if (ok) {
            score += rule.points;
            reasons.push(`${rule.label || rule.column}: ${p.iso} (${sign(rule.points)})`);
          }
        }
        break;
      }
    }
  }
  return { score, reasons };
}

function columnIndexMap(ds: Dataset): Record<string, number> {
  const map: Record<string, number> = {};
  ds.columns.forEach((c, i) => {
    if (!(c in map)) map[c] = i;
  });
  return map;
}

// Score every row without committing (for the live preview).
export function scoreAll(ds: Dataset, rules: ScoreRule[], refMs?: number): number[] {
  const colIndex = columnIndexMap(ds);
  return ds.rows.map((r) => scoreRow(r, colIndex, rules, refMs).score);
}

// Apply scoring: append a Lead Score column and a Score reasons column.
export function applyScoring(
  ds: Dataset,
  rules: ScoreRule[],
  scoreCol = "Lead Score",
  reasonsCol = "Score reasons",
  refMs?: number,
): { dataset: Dataset; scores: number[] } {
  const colIndex = columnIndexMap(ds);
  // Avoid clashing with existing columns from a previous scoring pass.
  const sName = ds.columns.includes(scoreCol) ? `${scoreCol} (new)` : scoreCol;
  const rName = ds.columns.includes(reasonsCol) ? `${reasonsCol} (new)` : reasonsCol;
  const scores: number[] = [];
  const rows = ds.rows.map((r) => {
    const { score, reasons } = scoreRow(r, colIndex, rules, refMs);
    scores.push(score);
    return [...r, String(score), reasons.join("; ")];
  });
  return { dataset: { columns: [...ds.columns, sName, rName], rows }, scores };
}

// --- Pre-built persona templates -------------------------------------------
// The Score tab is powerful but a blank "build weighted rules from scratch" ask
// hides its value. These templates give a one-click starting point for the
// common qualification jobs; the caller passes its best-guess column names (so
// the rules point at the right columns of THIS file) and the user tweaks from
// there. Rule ids are placeholders, the panel re-ids them on load.

export type PersonaTemplate = { name: string; description: string; rules: ScoreRule[] };

export function personaTemplates(c: {
  title: string;
  company: string;
  industry: string;
  numeric: string;
  date: string;
}): PersonaTemplate[] {
  return [
    {
      name: "B2B SaaS buyer",
      description: "Senior people in revenue/ops roles at software companies.",
      rules: [
        {
          id: "t1",
          kind: "seniority",
          label: "Seniority",
          column: c.title,
          points: { c_suite: 40, vp: 30, director: 20, manager: 10, ic: 0 },
        },
        {
          id: "t2",
          kind: "keyword",
          label: "Buying role",
          column: c.title,
          terms: ["revops", "revenue operations", "sales ops", "marketing", "growth", "demand gen"],
          points: 20,
        },
        {
          id: "t3",
          kind: "value_in_set",
          label: "Industry",
          column: c.industry,
          values: ["software", "technology", "saas", "information technology", "it services"],
          points: 20,
        },
      ],
    },
    {
      name: "Event / conference lead",
      description: "Recent signups who hold a decision-making title.",
      rules: [
        {
          id: "t1",
          kind: "date_window",
          label: "Signed up recently",
          column: c.date,
          withinDays: 30,
          after: null,
          before: null,
          points: 30,
        },
        {
          id: "t2",
          kind: "seniority",
          label: "Seniority",
          column: c.title,
          points: { c_suite: 30, vp: 25, director: 20, manager: 10, ic: 5 },
        },
        {
          id: "t3",
          kind: "keyword",
          label: "Decision-maker title",
          column: c.title,
          terms: ["head", "director", "vp", "chief", "founder", "owner", "president"],
          points: 15,
        },
      ],
    },
    {
      name: "Named / enterprise accounts",
      description: "Your target-account list, weighted by seniority. Add your accounts to the list rule.",
      rules: [
        {
          id: "t1",
          kind: "list_membership",
          label: "Target account",
          column: c.company,
          list: [],
          points: 50,
          fuzzy: true,
        },
        {
          id: "t2",
          kind: "seniority",
          label: "Seniority",
          column: c.title,
          points: { c_suite: 40, vp: 30, director: 20, manager: 10, ic: 0 },
        },
      ],
    },
  ];
}

// --- Persona store (localStorage; in-memory only in private mode) -----------
const KEY = "sift.personas.v1";
let memStore: Persona[] = [];

export function listPersonas(): Persona[] {
  if (isPrivateMode()) return memStore;
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}

export function savePersona(p: Persona): void {
  const next = [...listPersonas().filter((x) => x.name !== p.name), p];
  if (isPrivateMode()) memStore = next;
  else localStorage.setItem(KEY, JSON.stringify(next));
}

export function deletePersona(name: string): void {
  const next = listPersonas().filter((x) => x.name !== name);
  if (isPrivateMode()) memStore = next;
  else localStorage.setItem(KEY, JSON.stringify(next));
}
