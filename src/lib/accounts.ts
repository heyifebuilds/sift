import { clusterKey } from "./normalize";
import type { Dataset } from "./types";

// Generate a parent "Accounts" (companies) table from a contacts export, so a
// migration can import accounts first and contacts second, the order CRMs like
// Dynamics and Salesforce require (a contact can't link to an account that
// doesn't exist yet). One row per unique company, account-level fields coalesced
// to their most common value per company. Contacts keep a reference to the
// canonical company name so the lookup resolves.

const COMPANY_KEY = /\b(company|account|organi[sz]ation|organisation|business|employer)\b/i;
const ACCOUNT_LIKE =
  /\b(company|account|organi[sz]ation|organisation|business|employer|industry|sector|website|domain|url|revenue|employees|hq|headquarters)\b/i;

export function suggestAccountColumns(columns: string[]): {
  keyIndex: number;
  accountCols: number[];
} {
  const keyIndex = columns.findIndex((c) => COMPANY_KEY.test(c));
  const accountCols = columns
    .map((_, i) => i)
    .filter((i) => i === keyIndex || ACCOUNT_LIKE.test(columns[i]));
  return { keyIndex, accountCols };
}

export type AccountPlan = {
  keyIndex: number;
  accountCols: number[];
  fuzzy: boolean;
};

export type AccountsResult = {
  accounts: Dataset;
  contacts: Dataset;
  accountCount: number;
  contactCount: number;
};

function mostCommon(ds: Dataset, rowIdxs: number[], col: number): string {
  const counts = new Map<string, number>();
  for (const ri of rowIdxs) {
    const v = (ds.rows[ri][col] ?? "").trim();
    if (v !== "") counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  let best = "";
  let bestCount = -1;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

export function generateAccounts(ds: Dataset, plan: AccountPlan): AccountsResult {
  const { keyIndex, accountCols, fuzzy } = plan;
  // Fuzzy matching uses the ORDER-PRESERVING cluster key (case, punctuation,
  // legal forms like Inc/Corporation), never the word-sorted fingerprint:
  // "Sexton-Owens LLC" and "Owens-Sexton LLC" are different companies and must
  // never collapse into one account.
  const norm = (v: string) => {
    const t = (v ?? "").trim();
    return fuzzy ? clusterKey(t) : t.toLowerCase();
  };

  // Group contact rows by company (blank company rows are left as orphan contacts).
  const groups = new Map<string, number[]>();
  ds.rows.forEach((r, i) => {
    const t = (r[keyIndex] ?? "").trim();
    if (t === "") return;
    const k = norm(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(i);
  });

  // Account columns: the key first, then the rest of the chosen account columns.
  const accCols = Array.from(new Set([keyIndex, ...accountCols])).filter((i) => i >= 0);
  const canonicalByNorm = new Map<string, string>();
  const accountRows: string[][] = [];

  for (const [k, idxs] of groups) {
    const canonicalName = mostCommon(ds, idxs, keyIndex);
    canonicalByNorm.set(k, canonicalName);
    accountRows.push(
      accCols.map((ci) => (ci === keyIndex ? canonicalName : mostCommon(ds, idxs, ci))),
    );
  }

  const accounts: Dataset = { columns: accCols.map((i) => ds.columns[i]), rows: accountRows };

  // Contacts keep every column, but the company cell is rewritten to the
  // canonical account name so it matches a row in the accounts file.
  const contacts: Dataset = {
    columns: ds.columns.slice(),
    rows: ds.rows.map((r) => {
      const copy = r.slice();
      const t = (r[keyIndex] ?? "").trim();
      if (t !== "") {
        const canon = canonicalByNorm.get(norm(t));
        if (canon) copy[keyIndex] = canon;
      }
      return copy;
    }),
  };

  return { accounts, contacts, accountCount: accountRows.length, contactCount: ds.rows.length };
}

// Which distinct company spellings would the fuzzy merge collapse, and into
// what? Shown BEFORE generating, so a merge is never invisible: the user sees
// "Globex Corp + Globex Corporation → Globex Corp" and can veto it.
export type MergeGroup = { canonical: string; forms: string[] };

export function accountMergeGroups(ds: Dataset, keyIndex: number): MergeGroup[] {
  const byKey = new Map<string, Map<string, number>>();
  for (const r of ds.rows) {
    const t = (r[keyIndex] ?? "").trim();
    if (t === "") continue;
    const k = clusterKey(t);
    if (!byKey.has(k)) byKey.set(k, new Map());
    const forms = byKey.get(k)!;
    forms.set(t, (forms.get(t) ?? 0) + 1);
  }
  const out: MergeGroup[] = [];
  for (const forms of byKey.values()) {
    if (forms.size < 2) continue;
    let canonical = "";
    let bestCount = -1;
    for (const [v, c] of forms) {
      if (c > bestCount) {
        canonical = v;
        bestCount = c;
      }
    }
    out.push({ canonical, forms: [...forms.keys()] });
  }
  return out;
}
