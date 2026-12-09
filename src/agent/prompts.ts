// Prompts Sift offers through MCP. A client shows them as commands the person
// can pick. They are instructions for the agent, written once, so onboarding
// goes the same way every time.

import { clean as cleanText } from "./describe";

export type PromptDef = {
  name: string;
  title: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
  text: (args: Record<string, string>) => string;
};

const ONBOARD = (a: Record<string, string>) => `You are setting up Sift for this person's data. The aim is a rules file they have approved: their key fields, the values they allow, the fields nobody may edit, and what their own words mean ("paying", "cancelled", "qualified"). You draft. They approve. Never the other way round.

${a.folder ? `Their data is in: ${a.folder}\n\n` : ""}Work through these steps in order. Stop and ask whenever the person's answer is needed.

1. Ask two things and wait for the answers. Which files or tables hold the data they work with most? Where are their definitions written down? Most teams have them in several places: a glossary or wiki page, saved dashboard questions, data model descriptions, CRM field descriptions, scripts. Read every one of those you can reach with a tool you already have. For each definition you find, keep its exact wording, where it came from, and its query when the source has one. Do not guess a definition and do not invent one.

2. Run sift_profile on each file, with topValues 10 so you can see the values in status-like columns. Sift withholds personal fields; leave them withheld. Note the row count, the ID column, the columns with a small set of values, and the date columns.

3. Write a proposals file next to the data, named sift.proposals.json. Write it yourself; it is a plain JSON file and Sift never enforces it. Shape:

{
  "kind": "sift-proposals",
  "settings": {
    "row_id_field": "<the ID column>",
    "key_fields": ["<columns that must not be blank>"],
    "hands_off": ["<columns nobody may edit, always including the ID>"],
    "duplicates": { "match_on": ["<column>"], "normalise": ["trim", "lowercase"] },
    "guardrails": { "never_delete_rows": true, "never_edit_hands_off_fields": true, "stop_if_share_of_rows_changed_over": 0.2, "report_only_on_first_run": true }
  },
  "definitions": {
    "<name, in their words>": {
      "where": { "field": "<column>", "op": "eq", "value": "<value>" },
      "note": "<one plain sentence>",
      "source": "<where the wording came from: the person, or the document and heading>",
      "wording": "<the source's own words, exactly as read>",
      "source_read": "<the day you read it, YYYY-MM-DD>"
    },
    "<a term a query computes>": {
      "query": "<the source's query, word for word>",
      "note": "<one plain sentence>",
      "source": "<the saved question or model it came from>",
      "source_read": "<YYYY-MM-DD>"
    }
  },
  "row_rules": [
    { "name": "<short name>", "must": { "field": "<column>", "op": "not_blank" }, "note": "<one plain sentence>" }
  ]
}

Conditions use the sift_count grammar: eq, neq, in, not_in, blank, not_blank, gt, gte, lt, lte, within_days, older_than_days, due_within_days, days_between, combined with all, any and not. A definition may use another by name: { "definition": "<name>" }. A "where" definition is about one file's columns. A definition that spans tables or lives in a warehouse is proposed with "query" instead: the exact query from the source, never one you wrote. Sift does not run it; once approved, it is the only query that counts as that term.

Only propose a definition the person or one of their sources stated. If two sources define one term differently, do not choose. When both can be written as conditions on one file, call sift_definitions with that file and versions (each with a label saying where it came from): it counts each version and how many rows they disagree on. Show the person those numbers and ask which one is theirs, then propose only that one, with the other named in its note. When the versions are queries, run each with your own tool, tell the person each result, and ask.

4. Try every proposed definition on the real data: sift_count with proposals set to the proposals file and where { "proposed": "<name>" }. A definition that tests a date needs asOf (YYYY-MM-DD): ask the person which day counts as today. Then tell the person each one in a line: the name, what it means in plain words, and the number, like "paying: on a paid plan. 1,010 of 2,400 accounts." Ask whether each number looks right. A number that surprises them means the definition is wrong: fix the proposal and count again.

5. Do not write or edit the rules file. Approving is the person's job. Give them this command to run in their own terminal, with the real paths filled in:

npx @heyife/siftdata approve <proposals file> --rules <rules file> --data <data file>

It shows each proposal with its count and asks them yes or no, one at a time. It is theirs to run, in their own terminal. Do not run it for them, and do not answer it. If they would rather use a page, https://siftdata.app/app/rules/ does the same in their browser: they open the proposals file, the rules file and the data file there, and nothing is uploaded. Wait until they say it is done.

6. When they have approved, tell them the last step: run \`npx @heyife/siftdata init --rules <rules file> --strict\` in the project folder. That pins the rules file so no call can swap it and turns on the ledger. They then restart the agent so it takes effect.

From then on: ask for a definition by name, { "definition": "<name>" }, and never write your own version of one. For a definition with a query, get the text from sift_definitions and run it word for word. If Sift cannot give a number the way it was asked, say so and stop. Do not get it another way.`;

export const PROMPTS: PromptDef[] = [
  {
    name: "onboard",
    title: "Set Sift up for your data",
    description: "Propose a rules file for your data: key fields, allowed values, and what your own terms mean. You approve each one before Sift enforces it.",
    arguments: [{ name: "folder", description: "Optional. The folder your data files are in.", required: false }],
    text: ONBOARD,
  },
];

export function getPrompt(name: string, args: Record<string, unknown>) {
  const p = PROMPTS.find((x) => x.name === name);
  if (!p) throw new Error(`Unknown prompt: ${name}.`);
  const clean: Record<string, string> = {};
  // Every kind of line break and hidden character goes, not only CR and LF.
  const tidy = (v: string) => cleanText(v).trim();
  for (const a of p.arguments) {
    const v = args[a.name];
    if (v === undefined || v === null || v === "") {
      if (a.required) throw new Error(`The ${name} prompt needs ${a.name}.`);
      continue;
    }
    if (typeof v !== "string") throw new Error(`${a.name} must be text.`);
    // One line only: an argument is a value, never more instructions.
    clean[a.name] = tidy(v).slice(0, 500);
  }
  return {
    description: p.description,
    messages: [{ role: "user", content: { type: "text", text: p.text(clean) } }],
  };
}
