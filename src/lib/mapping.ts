import type { Dataset } from "./types";

// Target-template mapping. Given the headers your messy source file has and the
// headers the destination CRM expects, work out which source column feeds each
// target column — the step that actually unblocks most failed imports.

export type MatchConfidence = "high" | "medium" | "low";

export type ColumnMapping = {
  targetIndex: number;
  targetName: string;
  /** Source column index feeding this target, or null if nothing matched. */
  sourceIndex: number | null;
  confidence: MatchConfidence | null;
  reason: "exact" | "synonym" | "similar" | "none";
  score: number;
};

// Common CRM field aliases. Every header that normalises into one of these
// lists is treated as the same logical field, so "E-mail" matches "Email Address".
const SYNONYM_GROUPS: string[][] = [
  ["email", "emailaddress", "mail", "primaryemail", "workemail"],
  ["firstname", "first", "givenname", "forename", "fname"],
  ["lastname", "last", "surname", "familyname", "lname"],
  ["fullname", "name", "contactname"],
  ["phone", "phonenumber", "mobile", "mobilephone", "cell", "cellphone", "telephone", "tel"],
  ["company", "companyname", "organization", "organisation", "account", "accountname", "business", "employer"],
  ["jobtitle", "title", "role", "position"],
  ["country", "countryregion", "nation"],
  ["state", "province", "region", "county"],
  ["city", "town"],
  ["zip", "zipcode", "postalcode", "postcode", "postal"],
  ["address", "street", "streetaddress", "addressline1", "addressline"],
  ["status", "stage", "lifecyclestage", "leadstatus"],
  ["website", "url", "web", "domain", "websiteurl"],
  ["createddate", "datecreated", "createdat", "signupdate", "registrationdate", "createdon"],
  ["notes", "description", "comments", "comment", "details", "narrative", "memo"],
  // Money and stock files: bank statements, supplier price lists, shop imports.
  ["payee", "counterparty", "merchant", "paidto", "recipient", "beneficiary"],
  ["reference", "ref", "refno", "referenceno", "referencenumber", "transactionref", "paymentreference"],
  ["vendor", "brand", "manufacturer", "make"],
  ["sku", "itemcode", "productcode", "stockcode", "partnumber", "partno", "itemno", "articlenumber"],
  ["inventoryquantity", "stock", "qty", "quantity", "stockonhand", "stocklevel", "onhand", "inventory", "instock"],
  ["price", "rrp", "retailprice", "sellingprice", "saleprice", "listprice", "unitprice"],
  ["type", "category", "producttype", "productcategory"],
  ["costperitem", "cost", "costprice", "tradeprice", "unitcost", "wholesaleprice"],
];

const ALIAS_TO_GROUP = new Map<string, number>();
SYNONYM_GROUPS.forEach((group, gi) => {
  for (const alias of group) ALIAS_TO_GROUP.set(alias, gi);
});

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function groupOf(normalized: string): number | undefined {
  return ALIAS_TO_GROUP.get(normalized);
}

// Dice coefficient over character bigrams — robust to small typos and word order
// shuffles, and needs no external dependency.
function dice(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigrams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const ma = bigrams(a);
  const mb = bigrams(b);
  let overlap = 0;
  for (const [g, count] of ma) {
    const other = mb.get(g) ?? 0;
    overlap += Math.min(count, other);
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/** The synonym groups a header belongs to, also reading through a
 * "Mailing"/"Billing"/"Address 1:" prefix and "/" alternatives, so Salesforce's
 * "Mailing Zip/Postal Code" is a zip field. */
function groupsOf(header: string): Set<number> {
  const out = new Set<number>();
  const whole = groupOf(normalizeHeader(header));
  if (whole != null) out.add(whole);
  const stripped = header.replace(/^\s*(mailing|billing|shipping|other|address\s*\d*\s*:?)\s*/i, "");
  for (const part of [stripped, ...stripped.split("/")]) {
    const g = groupOf(normalizeHeader(part));
    if (g != null) out.add(g);
  }
  return out;
}

function scorePair(src: string, tgt: string): { score: number; reason: ColumnMapping["reason"] } {
  const srcNorm = normalizeHeader(src);
  const tgtNorm = normalizeHeader(tgt);
  if (srcNorm === tgtNorm) return { score: 1, reason: "exact" };
  const sg = groupsOf(src);
  const tg = groupsOf(tgt);
  if ([...sg].some((g) => tg.has(g))) return { score: 0.95, reason: "synonym" };
  // Two headers that each name a known field, but different ones, are never
  // matched by spelling: "Name" (a full name) is not "Last name", "State" is
  // not "Status". A full name in a last-name column would import wrong.
  if (sg.size > 0 && tg.size > 0) return { score: 0, reason: "similar" };
  return { score: dice(srcNorm, tgtNorm), reason: "similar" };
}

const ACCEPT_THRESHOLD = 0.5;

function toConfidence(score: number): MatchConfidence {
  if (score >= 0.9) return "high";
  if (score >= 0.65) return "medium";
  return "low";
}

/**
 * Greedily assign each target column its best available source column, so two
 * targets never claim the same source. Returns one mapping row per target.
 */
export function autoMap(sourceColumns: string[], targetColumns: string[]): ColumnMapping[] {
  type Cand = { t: number; s: number; score: number; reason: ColumnMapping["reason"] };
  const cands: Cand[] = [];
  for (let t = 0; t < targetColumns.length; t++) {
    for (let s = 0; s < sourceColumns.length; s++) {
      const { score, reason } = scorePair(sourceColumns[s], targetColumns[t]);
      if (score >= ACCEPT_THRESHOLD) cands.push({ t, s, score, reason });
    }
  }
  cands.sort((a, b) => b.score - a.score);

  const usedSource = new Set<number>();
  const usedTarget = new Set<number>();
  const result = new Map<number, Cand>();
  for (const c of cands) {
    if (usedSource.has(c.s) || usedTarget.has(c.t)) continue;
    usedSource.add(c.s);
    usedTarget.add(c.t);
    result.set(c.t, c);
  }

  return targetColumns.map((name, t) => {
    const c = result.get(t);
    return c
      ? {
          targetIndex: t,
          targetName: name,
          sourceIndex: c.s,
          confidence: toConfidence(c.score),
          reason: c.reason,
          score: c.score,
        }
      : { targetIndex: t, targetName: name, sourceIndex: null, confidence: null, reason: "none", score: 0 };
  });
}

/** Build a dataset shaped to the target: target columns, in order, values pulled
 * from each mapped source column. Unmapped target columns come out empty. */
export function conform(
  source: Dataset,
  targetColumns: string[],
  sourceForTarget: (number | null)[],
): Dataset {
  const rows = source.rows.map((row) =>
    sourceForTarget.map((srcIdx) => (srcIdx == null ? "" : row[srcIdx] ?? "")),
  );
  return { columns: targetColumns.slice(), rows };
}

/** Source columns that don't feed any target column — they'll be dropped. */
export function unmappedSources(
  sourceColumns: string[],
  sourceForTarget: (number | null)[],
): { index: number; name: string }[] {
  const used = new Set(sourceForTarget.filter((v): v is number => v != null));
  return sourceColumns
    .map((name, index) => ({ index, name }))
    .filter((c) => !used.has(c.index));
}
