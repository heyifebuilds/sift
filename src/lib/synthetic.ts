import type { Dataset } from "./types";

// A synthetic but realistic mess generator. It mirrors the pathologies seen in
// real CRM exports (casing chaos, broken emails, country/status variants,
// placeholder junk, number formatting, empty + duplicate rows) WITHOUT being
// anyone's real data. Used by the "Load sample data" button and by the tests
// (seeded, so runs are reproducible).

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ["John", "Jane", "Bob", "Sarah", "Mike", "Lisa", "Tom", "Emma", "Liam", "Olivia", "James", "Sophie", "Daniel", "Fatima", "Connor", "Rachel", "Megan", "Ryan", "Aisha", "Noah"];
const LAST = ["Smith", "Doe", "Jones", "O'Brien", "Brown", "Wong", "Hardy", "Garcia", "Kowalski", "Miller", "Robinson", "Hall", "Clark", "Walker", "Taylor", "Green", "Wright", "Rossi", "Silva", "Thompson"];
const COMPANIES = ["Acme Inc", "Acme, Inc.", "ACME INC", "Globex", "globex", "Initech", "Umbrella Corp", "Umbrella  Corp", "Hooli", "Stark Industries", "Wayne Enterprises", "Slack Technologies", "Twilio", "Figma", "Notion", "Vercel", "Shopify", "Intercom", "Linear", "Supabase"];
const STATUSES = ["Prospect", "PROSPECT", "prospect", "Customer", "customer", "cust", "Cust.", "Churned", "churn", "CHURNED", "churned", "Lead", "lead", "Active", "?", "-", "n/a", "None", "TBD"];
const COUNTRIES = ["United States", "US", "USA", "u.s.a.", "America", "United Kingdom", "UK", "England", "GREAT BRITAIN", "Germany", "Deutschland", "GE", "France", "Spain", "Canada", "Australia", "N/A", "-", "Unknown", ""];
const JOBS = ["Engineer", "ENGINEER", "senior developer", "Senior Developer", "Product Manager", "pm", "CEO", "ceo", "Designer", "Sales Rep", "Unknown", "TBD", ""];
const DOMAINS = ["acme.com", "globex.com", "initech.com", "hooli.com", "gmail.com", "outlook.com", "yahoo.com"];
const DEALS = ["1,000", "2500", "1,250.50", "3000", "abc", "", "500", "10,000", "750"];
const PHONES = ["+44 7866 057994", "07866057994", "(0786) 605-7994", "+1 415 555 0172", "555-0172", ""];

export function generateSyntheticDataset(count = 350, seed = 42): Dataset {
  const r = mulberry32(seed);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(r() * arr.length)];
  const columns = ["ID", "Full Name", "Email", "Company", "Phone", "Status", "Country", "Deal Value", "Job Title"];
  const rows: string[][] = [];

  for (let i = 1; i <= count; i++) {
    const fn = pick(FIRST);
    const ln = pick(LAST);
    let name = `${fn} ${ln}`;
    const nc = r();
    if (nc < 0.15) name = name.toLowerCase();
    else if (nc < 0.25) name = name.toUpperCase();
    else if (nc < 0.32) name = ` ${name} `;

    const local = `${fn}.${ln}`.toLowerCase().replace(/[^a-z.]/g, "");
    const domain = pick(DOMAINS);
    let email: string;
    const ek = r();
    if (ek < 0.08) email = `${local}@@${domain}`;
    else if (ek < 0.14) email = `${local} AT ${domain}`;
    else if (ek < 0.2) email = `${local} @ ${domain}`;
    else if (ek < 0.25) email = `${local}@${domain.replace(".", ",")}`;
    else if (ek < 0.29) email = `${local.slice(0, 5)}...`;
    else if (ek < 0.32) email = pick(["none", "n/a", "NA", "?"]);
    else email = `${local}@${domain}`;

    rows.push([
      String(i),
      name,
      email,
      pick(COMPANIES),
      pick(PHONES),
      pick(STATUSES),
      pick(COUNTRIES),
      pick(DEALS),
      pick(JOBS),
    ]);
  }

  // Inject a fully-empty row and an exact duplicate so row-level fixes have work.
  if (count > 10 && rows.length > 4) {
    rows.splice(Math.floor(count * 0.3), 0, columns.map(() => ""));
    rows.splice(Math.floor(count * 0.6), 0, rows[3].slice());
  }

  return { columns, rows };
}
