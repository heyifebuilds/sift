<!-- Generated from public/docs.md by scripts/gen-docs.mjs. Edit public/docs.md, then run npm run docs. -->

# Sift for agents

Sift is a tool an AI agent calls to audit and clean customer data safely. The
agent decides what to do. Sift does the counting and the fixing, and proves
what it did.

Built and tested with Claude Code. Other MCP clients should work.

Latest release: 0.12.2. MIT licence. What changed in each version:
[CHANGELOG.md](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md).

Sift is new. The first release was on 28 November 2026 and one person
maintains it. Check it against the answer key in step 3, and cross-check any
number that matters.

## 1. Install

Needs Node 18 or newer. There is nothing else to install: Claude starts Sift
with `npx`, which fetches the published package
([@heyife/siftdata](https://www.npmjs.com/package/@heyife/siftdata)) the first
time.

Sift runs on your machine and makes no AI calls. It makes no network calls
either, unless you turn on a live database connection (see What Sift reads)
or the usage ping (see What leaves your machine).

The config below pins a version (`@0.12.2`), so Sift only changes when you
change that number. Read the [changelog](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md) first, then edit it. Leave the
version off and npx fetches the newest release on any start.

## 2. Connect Claude

**Claude Code.** Add `.mcp.json` to the folder you work in, then open a new
session and approve `sift`:

```json
{
  "mcpServers": {
    "sift": {
      "command": "npx",
      "args": ["-y", "@heyife/siftdata@0.12.2"]
    }
  }
}
```

**Claude Desktop.** Settings, Developer, Edit Config. Add the same `sift` entry
inside `mcpServers`, then restart Claude.

**In one step.** Or let Sift write it. In the project folder:

```bash
npx @heyife/siftdata@0.12.2 init
```

It adds the `sift` entry above to `.mcp.json`, turns on the ledger (see
Checking a report), and adds a short block to `CLAUDE.md` telling the agent
that counts and changes go through Sift. Everything else in both files is
left as it was, and running it again changes nothing. `--no-ledger` leaves
the ledger off. Once you have a rules file, `--rules <file> --strict` pins it
and locks the guardrails.

**From source.** To run your own copy instead, clone the repo, run
`npm install` and `npm run agent:build`, and use `"command": "node"` with
`"args": ["/path/to/sift/dist-agent/sift-mcp.mjs"]`.

## 3. Try it on the test files

The repo ships fake files and an answer key in `test-data/`. Clone it or
download that folder, then paste this to Claude, using full paths:

> Use Sift to match test-data/crm_companies.csv on customer_id to
> test-data/product_accounts.csv on account_id. Tell me matched, CRM only,
> product only and the match rate.

The right answers are 1,010 matched, 41 CRM only, 140 product only, 96.1%. The
rest are in [test-data/ANSWERS.md](https://github.com/heyifebuilds/sift/blob/main/test-data/ANSWERS.md).

## The tools

| Tool | Gives back | Writes files |
| --- | --- | --- |
| `sift_profile` | Rows, columns, blanks, values not in standard form, and on request the most common values in each column | No |
| `sift_count` | Duplicates (exact and trimmed/lowercased), blank key fields, values not on an allowed list, and rows meeting a condition with a sum and average | No |
| `sift_match` | Matched, left only, right only, match rate, and rows, customers, sums, averages and days between two dates for checks across the join | No |
| `sift_prepare_import` | Rows to hold back before an import, with a reason each, and optional ready and held files | Only when asked |
| `sift_reshape` | Proposes a column mapping to another system's layout, then with the agreed mapping writes a new CSV in that layout, with readiness counts and a receipt | Only with an agreed mapping |
| `sift_check` | Pass or fail against the rules file's limits, and what moved since the last run | Only a history file, when asked |
| `sift_sample` | A repeatable sample of customers, traced through every file: found, missing, and the fields you name | Only when asked |
| `sift_fix_dry_run` | What a fix would change, how many rows each reason flagged, and a dry run ID. Fixes: phone, email, postcode, company_name, trim, case, map_values, number, date_format, strip_currency, set_if, blank_to, mark_duplicates, status, fill_id | Only the flagged-rows file, when asked |
| `sift_fix_apply` | The new file's path, a receipt ID and a changes-only file, or why it stopped | A new copy, a receipt and a changes-only file |
| `sift_fix_undo` | The restored file's path and whether it matches the original | A restored copy |
| `sift_check_landed` | After an import, which changes reached the CRM, by record ID | No |
| `sift_definitions` | The team's approved definitions, whether a query is an approved one, how versions of a term differ on a file, and whether a source changed | No |
| `sift_verify` | For each figure in a report: whether it matches what Sift recorded, and whether the file, a definition or the day has changed since | No |

Every tool takes file paths or a database table, never rows. Results are
counts, flagged row IDs, file paths and receipt IDs.

Most work uses profile, count, match, prepare, check and the fixes. A normal
install lists twelve tools. `sift_verify` checks a report against the ledger,
so it is listed only when the ledger is
on (see Checking a report).

## When to use Sift, and when not

Use it for a file over a few hundred rows, a count you will quote to someone,
and any change to customer data.

You don't need it for:

- **A short list.** At twenty rows, let Claude read the file.
- **A number that already comes from a query.** A warehouse or dashboard
  query is already exact and repeatable. Keep one source for each number.
- **A quick look** where a wrong count costs nothing.

**Sift or a script.** Claude can also write a pandas or DuckDB script and get
an exact count. That is the real alternative, and it is often fine. Sift adds
what a fresh script doesn't have:

- **Tested rules.** What counts as a duplicate, a blank or a valid UK phone
  number is fixed and checked against an answer key, not written again each
  time.
- **Rows stay out of the model.** A script returns whatever it prints. Sift
  returns counts and row IDs.
- **A dry run, a receipt and an exact undo** for every change.

**What Sift can't do.** It can't choose the question. Claude still picks the
columns and the condition, and can pick the wrong ones. Sift makes the answer
exact, not the question right, so have Claude say which columns and condition
it used before you quote the number.

### Reading the numbers right

- **Rows or customers.** A customer can sit on several rows. Each match check
  gives `count` (rows) and `customers` (distinct IDs), and says so when they
  differ. Quote customers when you mean customers.
- **How keys were compared.** The match result says whether keys were
  compared exactly or trimmed and lowercased first (`keysNormalised`, and a
  note in plain English).
- **A key on several rows of the other file.** A condition on the other file
  holds if any one of that customer's rows meets it. When that can happen,
  the check says how many customers it applies to (`otherSideRepeats`).
- **Which rows.** A count tells you how many; to act on it you need which.
  Pass `listKeys` (1 to 100) to `sift_match` for the keys on one side only
  and the customers each check counted, or to `sift_count` with `where` for
  the IDs of the rows counted. A fix dry run always lists the first 50 rows
  it would change, by row number and ID. IDs that look personal (emails,
  phones) are withheld unless the person allows them.
- **What a field holds.** `sift_profile` with `topValues` lists the most
  common values in each column, with row counts. It only shows values found
  on two or more rows, so no single record's value leaves the file, and
  personal fields (email, phone, names, addresses, or any column whose
  values are mostly emails or phone numbers) show counts only unless the
  person allows them.

## Sift alongside your agent: the hook

In Claude Code, Sift can tag along with the agent's own tool calls. Claude
Code runs a hook around every call and hands it the call's exact input and
result. Sift uses that in two ways, for the tools you list and no others:

- **After a read**, it saves the tool's result to a local file and tells the
  agent where it is. Nobody exports anything, and no row passes through the
  model on its way to a check. Name a rules file for the tool and the result
  is checked there and then: the agent is told pass, or which rules failed.
- **Before a write**, it checks the change the agent is about to send. A
  change to a `hands_off` field, more records than the tool's limit, or a
  value that breaks a row rule is blocked with the reason, and nothing is
  sent.

Set it up once in the project:

```bash
npx @heyife/siftdata@0.12.2 init --hooks
```

That adds Sift's hook to `.claude/settings.json`, keeping every other setting,
and writes a starter `sift.hooks.json`. Until a tool is listed there, the hook
does nothing.

```json
{
  "capture_dir": ".sift/captures",
  "keep_hours": 24,
  "tools": [
    { "match": "mcp__.*__execute_sql", "check_result_with": "rules.json", "history": ".sift/queries.jsonl" },
    { "match": "mcp__crm__update_records",
      "write": { "rules": "rules.json", "records": "records", "fields": "fields", "id": "id",
                 "max_records": 50, "log": ".sift/writes.jsonl" } }
  ]
}
```

`match` is a pattern for the tool's whole name, as Claude Code shows it. A
connector's name has an ID in the middle, so match on the end:
`mcp__.*__execute_sql`.

For a write, say where the change sits in the tool's input: `records` is the
list of records being changed (leave it out when the input is one record),
and `fields` is the object of new values inside each one. `log` keeps one
line per write, sent or blocked: the time, the tool, how many records, which
fields and which record IDs. Never a value.

What to know:

- **Claude Code only.** The chat apps have no hooks. There, give Sift a file.
- **Saved results are real data on your disk.** They sit in `capture_dir`,
  readable only by you, and are deleted after `keep_hours` (24 by default).
  Keep `.sift/` out of version control.
- **A row rule is checked on a write only when the change sets every field
  the rule reads.** A rule about a field the call doesn't touch can't be
  judged from the call.
- **A write Sift can't read is blocked.** If the change isn't where the hooks
  file says, or the rules file won't load, the call is stopped: a check that
  could not run is not a pass.
- **It checks that a change is allowed, not that it is right.** A wrong value
  in a field the agent may change will pass.
- **It is a check, not a lock.** An agent that can edit the hooks file or the
  settings can turn it off. Keep both in version control so a change shows.

## What Sift reads

**Files.** CSV, TSV, Excel (.xlsx), JSON, JSON Lines and Parquet. Profile,
count and match read them all, and a match can join two different formats.
Fixes work on CSV only: Sift writes a fix by swapping just the changed cells
in the original text, which is what makes undo exact.

**JSON.** Sift finds the table in a JSON file, so nobody has to know the
layout first: a list of records (`[{"id": 1, ...}]`), a list of rows of
values (`[[1, "a"], ...]`), or records keyed by ID (`{"A1": {...}}`), at the
top or inside the file. Rows of values take their column names from a first
row of names, else by position: `column_1` is each row's first value. Keyed
records get the key in a column of its own. A profile's notes say which part
of the file was read and how. A file holding more than one table is refused,
with each table's place and size, rather than guessed at.

**Big files.** Sift has two engines that give the same numbers. The memory
engine reads the file into memory. The DuckDB engine runs the same checks as
SQL, so a file can be far bigger than memory. Sift picks DuckDB for CSV and
Parquet files over 100 MB, and an agent can ask for either with `engine`. The
tests run the DuckDB engine against the same answer key as the memory engine,
from a CSV, a Parquet file and a DuckDB database. A CSV up to 100 MB is read
by one reader on both engines, so a messy file (blank lines, ragged rows,
quoted line breaks, repeated headers) gives the same rows either way. Over
100 MB, DuckDB's own reader takes over and can read such a file differently:
it skips blank lines and names repeated or empty headers its own way.

**Data from a warehouse or another tool.** Sift doesn't connect to Snowflake,
BigQuery, your CRM or your sending tool, and doesn't need to: have the data
written to a file, then point Sift at the file.

- **Have a command write the file.** In Claude Code, the agent can run the
  warehouse's own command-line tool, or a short script, with the query's
  output going straight to a CSV or Parquet file. The rows never pass through
  the model, so ten thousand rows are as safe as ten. An export from the
  tool's own screen works the same way.
- **Don't pass rows through the chat.** Every MCP tool's result goes back to
  the agent, never straight to another tool. Rows an agent read from one
  connector and handed to Sift have been copied by the model on the way, and
  can come back with rows missing or changed. Sift can only vouch for what it
  was given.
- **Keep the query with the check.** Save the query next to the history file
  or the receipt, and write each run's file to the same path. Then the next
  run asks the same question of fresh data, and the history compares like
  with like.

Sift never holds the warehouse's credentials and never touches the
warehouse: it reads the file you give it, and nothing else.

**Databases, read-only.** A tool can take `source` instead of `file`:

- A DuckDB file: `{"type": "duckdb", "path": "/abs/warehouse.duckdb", "table": "crm"}`
- Postgres or MySQL: `{"type": "postgres", "connection": "env:CRM_DB", "table": "public.companies"}`

Give a `table` or one SELECT `query`. Databases are opened read-only, and
anything but a single SELECT is refused. So is a query that gives a personal
field another name, such as `SELECT email AS status`: Sift hides personal
fields by name, so the name has to stay.

A live database is the one thing Sift reaches over the network, so it is off
until you turn it on. Put the connection string in an environment variable
and set `SIFT_ALLOW_DATABASES` in Sift's entry in your MCP config:

```json
{
  "mcpServers": {
    "sift": {
      "command": "npx",
      "args": ["-y", "@heyife/siftdata@0.12.2"],
      "env": {
        "SIFT_ALLOW_DATABASES": "1",
        "CRM_DB": "postgres://readonly_user:password@host:5432/crm"
      }
    }
  }
}
```

The agent only ever sees `env:CRM_DB`, never the password. Use a read-only
database user as well. The first connection downloads DuckDB's Postgres or
MySQL extension.

## The rules file

Sift knows generic moves. What matters to your company goes in a rules file,
one per record type: key fields, allowed values, standard formats, fields Sift
must never touch, guardrails, limits for checks, and the date "today" means
for date checks. See [rules.contacts.json](https://github.com/heyifebuilds/sift/blob/main/rules.contacts.json) for a
prospect list and [rules.companies.json](https://github.com/heyifebuilds/sift/blob/main/rules.companies.json).

The settings are `record_type`, `as_of`, `row_id_field`, `customer_id_field`,
`key_fields`, `allowed_stages`, `duplicates`, `formats`, `hands_off`,
`keep_capitals`, `value_maps`, `date_order`, `mappings`, `definitions`,
`row_rules`, `limits` and `guardrails`. A name Sift doesn't know is refused
when the file loads, with the settings it does know, so a check you asked for
can't be skipped without a word.

`allowed_stages` covers a stage or status column. For allowed values on any
other column, write a row rule with `in`:
`{"name": "box allowed", "must": {"field": "box", "op": "in", "value": ["A", "B"]}}`.

## Before an import

For a list headed into a sending tool, one prompt does the whole run:

> Use Sift with rules.contacts.json on prospects.csv. Dry run the email fix and
> apply it if it's under the limit. Then prepare the fixed file for import,
> holding back anyone already in sending_tool_export.csv, Cancelled in crm.csv, or
> unsubscribed in comms.csv. Write the ready and held files and check the
> ready file against the limits.

What happens:

1. **The email fix.** Capitals, stray spaces, `mailto:`, a name around the
   address, spaces around the @ and a comma for a dot are fixed. No @, no dot
   in the domain, a space inside the address, or a typo such as `gmial.com` is
   flagged for you, never guessed.
2. **`sift_prepare_import`** holds back rows with a blank or unusable email,
   the same email as an earlier row, and anyone found in the files you name,
   each with its own reason. With `write`, it writes a ready file (rows to
   import, each exactly as it was) and a held file (the rest, with a
   `sift_reason` column). Together they hold every row once.
3. **`sift_check`** says pass or fail for the ready file against the limits
   in the rules file.

On the test list: 96 emails fixed, 21 flagged, 149 rows held back, 651 ready,
and the ready file passes. Every number is in the answer key.

## Checks that can fail, and over time

The rules file can set limits, each the largest share of rows allowed:

```json
"limits": {
  "duplicates": 0.01,
  "missing": { "email": 0.02, "first_name": 0.05 },
  "not_standard": { "email": 0.05 }
}
```

Over a limit fails; exactly on it passes. `sift_check` reports the count and
share for each limit. With a history file, it appends each run and says what
moved since the last run of the same source. A fix writes a new file, so a
fixed copy is compared with the last run of the file the fix started from:
check the original, fix it, check the copy, and you see what the fix moved.

The history compares runs of the same file path, so check each day's file at
the same path. Sift can't know which earlier version was the right one: when
the row count moves by a fifth or more, or another count halves or grows by
half (by at least 10), the result notes it. A move that big can be real, or
the earlier run read a partial file. It is a note, never a fail.

### Your own rules

Some rules belong to one team: won deals have a close date, a deal is worth
more than zero, a renewal comes after the start. Write each one once in the
rules file, as `row_rules`, and `sift_check` counts the rows that break it on
every run. No agent has to read the data and judge.

```json
"row_rules": [
  {
    "name": "won deals have a close date",
    "must": { "any": [
      { "field": "stage", "op": "neq", "value": "Won" },
      { "field": "close_date", "op": "not_blank" }
    ] }
  },
  { "name": "value above zero", "must": { "field": "value", "op": "gt", "value": 0 } }
],
"limits": { "row_rules": { "value above zero": 0.05 } }
```

`must` says what a good row looks like, in the same grammar as a `sift_count`
condition. A row breaks the rule when `must` is not true. A rule can also have
a `note`, shown with its result.

| Write | Means |
| --- | --- |
| `{"field": "f", "op": "eq", "value": "Won"}` | `eq`, `neq`: equal or not, exactly (case and spaces count). A number value compares as a number |
| `{"field": "f", "op": "in", "value": ["Won", "Lost"]}` | `in`, `not_in`: in a list or not |
| `{"field": "f", "op": "blank"}` | `blank`, `not_blank`: a cell of only spaces is blank |
| `{"field": "f", "op": "gt", "value": 0}` | `gt`, `gte`, `lt`, `lte`: number tests. `£12.50`, `$5` and `1,200` read as numbers |
| `{"field": "f", "op": "within_days", "value": 90}` | `within_days`, `older_than_days`, `due_within_days`: a date against `as_of` |
| `{"days_between": ["start", "end"], "op": "gt", "value": 0}` | days from the first date to the second (`eq`, `gt`, `gte`, `lt`, `lte`) |
| `{"all": [...]}`, `{"any": [...]}`, `{"not": {...}}` | every one, at least one, the opposite |

A blank or unreadable value never meets a test, so it breaks the rule unless
the rule allows it, as the first rule above allows a blank close date on a
deal that isn't won. So write a rule as what a good row looks like, not as
"not bad": `{"field": "value", "op": "gt", "value": 0}` breaks on a blank or
`n/a` value, but `{"not": {"field": "value", "op": "lte", "value": 0}}` lets
them through.

Each rule shows in the result as `rule.<name>`, with its count and share. A
rule with no limit allows no breaks at all; give it a share under
`limits.row_rules` to allow a few. A rule using `within_days`,
`older_than_days` or `due_within_days` needs `as_of`, since Sift never uses
the clock. A name, column or `op` written wrong stops the check with a
message, never a silent zero. The result's `warnings` say when a rule met
dates or numbers Sift could not read, or values like `won` that only match
`Won` once case is ignored.

An agent can draft the rules from what the person says ("every won deal needs a
close date"); after that they run the same way every time, from an agent, the
command line or a schedule.

The same check runs without an agent, for n8n, cron or CI:

```bash
npx @heyife/siftdata@0.12.2 check prospects.csv --rules rules.contacts.json --history runs.jsonl
```

Exit code 0 when every limit passes, 1 when one fails, 2 when Sift could not
run, so a pipeline can stop an import on a fail. Point it at a warehouse table
with `--source` and run it on a schedule to watch the source, not just one
export:

```bash
npx @heyife/siftdata@0.12.2 check --source '{"type":"duckdb","path":"/abs/warehouse.duckdb","table":"contacts"}' --rules rules.contacts.json --history runs.jsonl
```

## Your own definitions

"Paying" means something different in every company. Write what it means
once, in the rules file, and every count uses that meaning:

```json
"definitions": {
  "paying": { "where": { "field": "status", "op": "eq", "value": "Paying" }, "note": "Status is Paying" },
  "inactive": { "where": { "field": "last_activity_date", "op": "older_than_days", "value": 90 } },
  "paying but inactive": { "where": { "all": [{ "definition": "paying" }, { "definition": "inactive" }] } }
}
```

A definition is a name and a `where` condition on one file's columns, in the
`sift_count` grammar. A `note`, a `source` (where the wording came from), the
source's own `wording` and the day it was read (`source_read`) are optional.
A definition can use others by name.

Ask for one by name wherever a condition goes: `sift_count`'s `where`, a
`sift_match` check, a row rule's `must`, the `set_if` fix.

```json
{ "definition": "paying" }
```

Across two files, say which file it reads:
`{"definition": "paying", "on": "left"}`.

On the test CRM file, `paying` counts 534 rows and `paying but inactive` 353, the
same as the conditions written out, on both engines.

When the rules file has definitions, every count says where its condition
came from:

```json
"basis": { "definitions": [{ "name": "paying", "id": "f2848016165a" }], "writtenForThisCall": false }
```

`id` is a fingerprint of what the definition meant at the time, so a later
change shows. `writtenForThisCall` is true when the agent wrote any part of
the condition itself. That is how you tell an agreed number from one made up
for the occasion.

A name that isn't in the file stops the count, with a message listing the
names that are. A definition can't use itself. A definition is about one
file: something that needs two ("in the CRM but never invoiced") is a
`sift_match` check, which can use a definition on each side.

### A definition that is a query

Many real definitions span tables or live in a warehouse: "activated: three
orders within 90 days of sign-up". Those can't be written as a condition on
one file. Give the definition the exact query that computes it instead:

```json
"activated": {
  "query": "SELECT store_id FROM orders WHERE placed_at >= signup_at GROUP BY store_id HAVING COUNT(*) >= 3",
  "source": "Saved question: Activated stores",
  "wording": "A store is activated after three orders.",
  "source_read": "2026-12-01"
}
```

Sift never runs the query and never connects to the warehouse. Your agent
runs it, with the tool it already has. What Sift does is recognise it: a
query's fingerprint ignores comments, spacing, a closing semicolon and
capitals outside quotes, and changes with anything else.

### Collecting your definitions, and settling the ones that disagree

Your definitions are already written down, in several places: a glossary
page, saved dashboard questions, data model descriptions, CRM field
descriptions, scripts. Ask your agent to onboard your data and it reads the
places it can reach, with its own tools, and proposes each definition with
where it came from and the source's own wording.

Two sources often define one term differently. `sift_definitions` with a file
and `versions` counts each version on the same file and, for each pair, how
many rows only one of them counts:

```text
Glossary     orders at least 3                  3 of 6
Dashboard    last order within 60 days          4 of 6
Glossary and Dashboard: 3 rows in both, 0 only in Glossary, 1 only in Dashboard
```

You pick one. Sift shows the gap; it never picks, and never trusts a source
because of where it sits.

### Holding the agent to them

With the hook set up and `definitions` in the hooks file naming your rules
file:

- **At the start of a session** the agent is told the approved terms by name
  and meaning, and told to use them as approved. Names and meanings only.
- **When the agent runs a query** through a tool you listed with `query`, Sift
  says whether it is the approved query for a definition. If it is, the
  agent is told which. If not, the agent is told the figure does not come
  from an approved definition and must say so when it reports it.
- **With `query_log`**, each query adds one line: the time, the tool, the
  query's fingerprint and the definition it matched, if any. Never the
  query's text.

```json
{
  "definitions": "rules.json",
  "tools": [
    { "match": "mcp__.*__execute_sql", "query": "sql", "query_log": ".sift/queries.jsonl" }
  ]
}
```

`query` says where the query's text sits in the tool's input.

To catch a source that changed after you approved: the agent re-reads each
source and gives `sift_definitions` the wording as it is now. Sift compares
it with the wording kept at approval and says same or changed. The approved
definition stands until you change it.

What this can't do:

- **Sift can't read what a query means.** If the agent writes its own query
  for a defined term, Sift says "not approved". It can't say whether the
  result is the same. The verdict is approved or not approved, never right or
  wrong.
- **A note is not a block.** An unapproved query still runs, and the agent is
  told. The query log is the record.
- **It covers only what you approved.** A term nobody defined is not held.
- **Reading the sources depends on your agent's connectors.** Sift connects
  to nothing.

## Proposed rules, and who approves them

An agent can draft rules. It can't make them count. It writes a proposals
file, which Sift never enforces:

```json
{
  "kind": "sift-proposals",
  "definitions": { "cancelled": { "where": { "field": "status", "op": "eq", "value": "Cancelled" }, "source": "the team glossary" } },
  "row_rules": [{ "name": "has an owner", "must": { "field": "owner", "op": "not_blank" } }],
  "settings": { "key_fields": ["customer_id", "email"], "hands_off": ["record_id"] }
}
```

`settings` takes the plain settings of a rules file: `key_fields`,
`hands_off`, `allowed_stages`, `duplicates`, `formats`, `limits`,
`guardrails`, `row_id_field`, `customer_id_field`, `as_of`, `date_order`,
`keep_capitals` and `record_type`.

The agent can try a proposed definition, to show you its number: `sift_count`
with `proposals` (the file's path) and `where` `{"proposed": "cancelled"}`. The
result is marked `unapproved`. Asked for as `{"definition": "cancelled"}`, it is
refused until you approve it.

Read the proposals in plain English, each with its count on your file:

```bash
npx @heyife/siftdata@0.12.2 review sift.proposals.json --rules rules.json --data crm.csv
```

```
Sift review: 4 proposals for rules.json, counted on crm.csv

1. definition:cancelled  [new]
   "cancelled" means: status is "Cancelled".
   On your file: 165 of 1,200 rows meet it (13.8%)
   From: the team glossary
```

Then approve them:

```bash
npx @heyife/siftdata@0.12.2 approve sift.proposals.json --rules rules.json --data crm.csv
```

It shows each one the same way and asks yes or no. What you accept moves into
the rules file and out of the proposals file. A definition is dated. There is no flag that
says yes to everything, and it refuses to run when nobody is at a terminal,
so an agent that only has Sift can't approve for you. If either file changes
while you are answering, or the merged rules file would be broken, nothing is
written.

This is a speed bump, not a lock. An agent that can run any command on your
machine could fake a terminal, or edit the rules file itself. Keep the rules
file in version control so a change you did not make shows up.

**Or approve in the browser.** [siftdata.app/app/rules/](https://siftdata.app/app/rules/)
does the same job on a page. Open the proposals file, your rules file if you
have one, and a data file. It shows one table: what the rules file says now
against what is proposed, each with its count on your file.

- What needs you is at the top, the biggest change in the number first.
  Rules that have not changed are folded away.
- Find a rule by name, column or wording, or group them by the column they
  test.
- Approve, edit or say no to each. An edit shows its new number as you type,
  and still needs your Approve.
- "Review one at a time" shows each proposal on its own screen with its
  number large; Y and N decide.
- Each definition and row rule is approved on its own. Only plain settings
  can be approved together.
- Save writes the rules file. In Chrome and Edge it writes back to the file
  you opened; in other browsers it downloads the new file.

The page runs in your browser and uploads nothing. It uses the same code as
the command line to read, check and count, so the two always agree.

The number is the check. If "paying" comes back as 12 companies and you have
about a thousand, the definition is wrong, and you have caught it before it
was used.

**Setting up from nothing.** Sift offers a prompt called `onboard` (in Claude
Code, `/mcp__sift__onboard`). The agent asks where your data and your
definitions are, profiles the files, writes the proposals file, shows you each
number, and hands you the `approve` command. It is told never to write the
rules file itself.

**The limit.** On your own machine, an agent that can edit files can edit the
rules file too. `SIFT_RULES_FILE` and `SIFT_STRICT=1` stop it swapping or
loosening the rules through Sift. Keep the rules file in version control, so
any change shows, and outside the folder the agent works in if you can. That
is a strong speed bump, not a lock.

## Checking a report

Sift gives the number. The agent then writes the report, and a figure can
change on the way. The ledger closes that gap.

Set `SIFT_LEDGER` to the full path of a file, in the env of Sift's entry
(`init` does this). Every result with numbers then carries a `resultId` and
adds one line to the ledger: the figures, the files they came from (path,
size and a fingerprint of the bytes), and the definitions used. The same
question of the same file gives the same ID. The ledger holds numbers, paths
and names. It never holds a value from a cell.

In the report, put the ID after each figure:

```
534 [sift:r_3f9a2c81d0] of 1,200 [sift:r_3f9a2c81d0#where.of] companies are paying.
```

`#where.of` names which figure of the result is meant; without it, the number
must be one of that result's figures. In HTML:
`<span data-sift="r_3f9a2c81d0">534</span>`.

Before the report goes out, the agent calls `sift_verify` with the report, or
you run it yourself, or in CI:

```bash
npx @heyife/siftdata@0.12.2 verify report.md --ledger /Users/you/sift/ledger.jsonl
```

```
Sift verify: 3 figures checked against /Users/you/sift/ledger.jsonl
match           534  r_3f9a2c81d0  where.count  (line 3)
FAIL            540  r_3f9a2c81d0  Sift recorded 534 for where.count.  (line 5)
STALE         44.5%  r_3f9a2c81d0  where.share  (line 6)
       /Users/you/crm.csv has changed since this result.
Note: 2 other numbers carry no Sift result, e.g. £9,400, 12.
Result: Fail: 1 of 3 figures did not pass, and 1 matches a result whose file, definition or day has changed since. 2 other numbers in the report carry no Sift result.
```

Each figure is a match, a mismatch with what Sift recorded, or an ID the
ledger doesn't have. A match is marked stale when the file has changed since,
or a definition it used has. A figure that tested a date ("no login in 90
days") is true of one day, and its match says which: `where.count, as of
2026-11-01`. It is stale when that day came from the rules file's `as_of` and
the rules file now says another day. To hold a whole report to one day, say
which: `--as-of 2026-12-01` on the command line, or `asOf` to `sift_verify`.
Any figure that tested dates against another day is then stale; a count that
tests no date is the same on any day and is left alone. A figure that leans on the rules file's settings
(blank, not allowed, duplicates) is stale when that file changes at all. A
rounded figure matches when it is close: 44.5% for 0.4451, 1.2k for 1,204,
but not 1 for 0.5. A percentage only matches a share, and a zero must name
its figure. For an agent, and with `--json`, a match says which file it was counted on.
Every match says so when the condition was written for that call. A figure that came from a proposed definition nobody had approved
fails, even when the number is right. Exit code 0 when every tagged figure
matches and nothing is stale, 1 otherwise, 2 when Sift could not run.

The command line shows the first few numbers that carry no result. An agent
calling `sift_verify` is told only how many, and gets each tagged figure by
its line, never its text. For an agent a report must be a `.md`, `.txt` or
`.html` file; a data file is refused. A report can be up to 2 MB.

What it can't do: it checks that a tagged figure is the number Sift recorded.
It can't tell whether the sentence around it describes that number rightly,
and it only counts the numbers that carry no tag: a report with no tagged
figure has nothing to check and exits 0. A day given in the call (`asOf`), not taken from the rules
file, is only held to a day when you pass one with `--as-of`. A result
recorded by 0.11.0 carries no day, so its day is never checked. A file over 100 MB is
compared by size and modified time, not by its bytes. The ledger is a plain
file on your machine: it catches a mistake or a made-up figure, not someone
who edits the ledger itself. Keep it somewhere your agent's file tools can't
write if that matters to you.

## Tracing a sample of customers

An audit follows a handful of real customers through every tool, end to end:
did anyone get dropped at a handover, is every touch on the record, did each
paused account get a task. `sift_sample` picks them and does the following.

> Use Sift to sample 20 customers with status Trial created in the last year from
> crm.csv, and 10 with a first order in the last 90 days from product.csv, seed
> audit-2026-11. Trace them through crm.csv, product.csv, comms.csv and
> orders.csv on the customer ID, showing status, owner, journey and the dates.

- **Repeatable.** Each eligible ID is ranked by the SHA-256 of the seed and the
  ID, and the lowest are taken. The same seed gives the same customers,
  whatever order the rows are in. Write the seed in the audit.
- **For each customer and file:** found or missing, how many rows, and up to
  five values for each field you name. Missing is the finding: a won customer
  with no comms record was dropped.
- **Personal fields stay out.** It returns values from single records, so
  it refuses email, phone, names and addresses unless you allow them.
- **Evidence.** With `write`, the trace is saved as a CSV next to the file.

On the test files: 82 eligible trial customers and 135 won, 20 and 10 sampled.
One won customer has no comms record, and one is still on Trial in the CRM
after 21 orders.

## Format fixes and duplicates

Three fixes that need no second rules file:

- **postcode** writes a UK postcode in capitals with one space before the
  last three characters. It makes only the changes with one right answer:
  case, spacing, a full stop or comma at the ends, and a letter O where the
  last part must start with a digit ("LS1 OAP" becomes "LS1 0AP"). An Irish
  Eircode ("A65 F4E2") is a real postcode and is tidied the same way. A value
  that is neither shape is flagged.
- **company_name** re-cases a name written all in capitals: "ABBOTT
  BAKERIES LTD" becomes "Abbott Bakeries Ltd". It keeps "&", words with a
  digit, words with no vowels (HSBC) and anything in the rules file's
  `keep_capitals` list in capitals. A letter after a slash, bracket, hyphen
  or apostrophe starts a word, so "T/A" and "(Leeds)" keep their capitals.
  Names in mixed case are left alone. Re-casing a name is a judgement: Sift
  can't tell initials with a vowel in them from a word, so "AJS" becomes
  "Ajs" unless `keep_capitals` lists it. Read the changes file before
  sending name fixes anywhere.
- **mark_duplicates** never merges or deletes. It adds a last column,
  `sift_duplicate_of`, with the record ID of the first copy on every
  duplicate, matched the way the rules file's `duplicates` says. Undo takes
  the column off again.

## General fixes for any column

These name the column to change with `column`, and take their settings in
`params`. phone, email, postcode and company_name take `column` too, when the
field has another name.

- **trim** takes spaces off both ends and collapses double spaces.
- **case** sets `style` to upper, lower, title or sentence. Title keeps
  acronyms such as LED.
- **map_values** swaps values by an exact lookup table, given as `map`
  (`{"CW": "Cookware"}`) or as `mapName`, a table in the rules file's
  `value_maps`. A value not in the table is flagged and left as it is. No
  near matches, no case folding.
- **number** adds, multiplies or rounds: `{"op": "add", "value": "+5%"}`,
  `{"op": "multiply", "value": 1.2}` or `{"op": "round", "decimals": 2}`.
  The sums are exact decimals, rounded half up, by default to the value's
  own decimal places. Text, currency symbols and two decimal points are
  flagged, not guessed.
- **date_format** rewrites dates in the format you name with `to`, such as
  `YYYY-MM-DD` or `D MMM YYYY`. A date like 03/04/2026 could be either way
  round, so it is flagged unless you set `order` (day_first or month_first),
  here or as `date_order` in the rules file. Two-digit years, times of day
  and dates that don't exist are flagged too.
- **strip_currency** takes off currency symbols and thousands separators. A
  column that mixes currencies is flagged instead.
- **set_if** sets the column to `value` where `where` holds, a condition on
  the same file's columns as in `sift_count`. The dry run says how many rows
  met it.
- **blank_to** fills blank cells with `value`, and only blank cells.

The dry run describes changes without quoting values, apart from a lookup
table's own entries.

## Counts with conditions on one file

`sift_count` takes `where`, written as in `sift_match` but with plain column
names, such as `{"field": "status", "op": "eq", "value": "open"}`. It returns
how many rows meet it and their share of the file. Add `sum` to total one
column over those rows, with an average. Blanks and text are left out of the
sum and counted, never treated as 0. Date conditions use `asOf` or the rules
file's `as_of`: `within_days` and `older_than_days` look back from it, and
`due_within_days` looks forward (0 to N days after it), for renewals or
contracts due soon. The same three work in `sift_match` and `set_if`.

On the test invoices: 7 open, worth 6,123.75. On the test renewals: 3 due in
the next 30 days, worth 840.00.

## Reshape into another system's layout

`sift_reshape` rearranges a file into the columns another system expects: a
booking form, a CRM import template, a supplier portal. It writes a new CSV
and never changes the source.

1. **Propose.** Give the file and the target layout, as a template file or a
   list of columns. Sift proposes a mapping from the column names, with how
   sure it is of each pair, and writes nothing. Show it to the person.
2. **Write.** Send back the mapping they agreed, naming every target column:
   a source column, `null` to leave it blank, or `{"value": "Agent"}` for the
   same value on every row. Sift writes the new file and a receipt with the
   source, template and output hashes.
3. **Readiness.** Against the template, Sift counts blank required fields,
   values of the wrong type, values outside the template's allowed list and
   dates that could be either way round. Each comes with the source column
   and the fix that would help. Values are never changed here.

Pass `saveAs` with a rules file to keep the mapping in its `mappings`, then
next time pass `mappingName` instead.

## Fix mode: one status and one ID per customer

Two more fixes put each customer's records straight, and a check proves the
change reached the CRM. Both need a second rules file, passed as `fixRules`.

- **status** sets each record's status from rules you agree once, written in
  the same conditions as `sift_match`, first rule that fits wins. Records no
  rule fits, or with no matching account, are flagged and left as they are.
  The dry run says what kind each change is: a real `move` between statuses
  ("Paying to Cancelled"), a `cleared_invalid` value that was never a status
  ("TBC to Trial"), or a `filled_blank`, so a team can see the real moves.
  See [status.sample.json](https://github.com/heyifebuilds/sift/blob/main/status.sample.json).
- **fill_id** fills a blank customer ID by matching another field, such as
  email, to a file that has the ID. It only ever fills blanks, and flags a
  match that points to two IDs or to an ID another record already has. See
  [fill.sample.json](https://github.com/heyifebuilds/sift/blob/main/fill.sample.json).
- **`sift_check_landed`**: after you import the changes file, export the
  records again and pass both. It says which changes landed, which still show
  the old value, and which records are gone, by record ID.

Same pattern as every fix: a dry run, then apply with its ID, a receipt and
an exact undo.

## Guardrails

- **No rules file, no fix.** A dry run or apply needs a rules file that sets a
  share-of-rows limit (`stop_if_share_of_rows_changed_over`). Without one it
  refuses, because no guardrail would apply.
- **Every flagged row is a decision for you.** A dry run counts flagged rows
  by reason and shows the first 50. Pass `flaggedFile` and it writes all of
  them (row, record_id, reason) to a CSV you can review. That is the only
  file a dry run writes.
- **The first run is report only.** Apply needs the `dryRunId` from a dry run of
  the same file. If the file changed since, apply stops.
- **Share of rows changed.** The sample rules stop any fix that would change
  over 20% of rows. An agent can raise the limit for one job with
  `maxShareChanged`; the rules file is not changed.
- **Never delete rows, never edit hands-off fields, never overwrite the
  input.** Each is checked before anything is written. One exception, by
  design: fill_id may fill a blank cell in a hands-off ID field. It never
  changes a value that is already there.
- **Undo is exact.** Fixes replace only the changed cells in the original text,
  so undo puts back the original bytes and checks them against the original's
  fingerprint. If they differ, undo stops and writes nothing.

## Files Sift writes

Next to the input, or in the output folder you set, for `crm_companies.csv`:

| File | What it is |
| --- | --- |
| `crm_companies.sift-phone-<id>.csv` | The fixed copy |
| `crm_companies.sift-phone-<id>.receipt.json` | Every changed row, old and new value |
| `crm_companies.sift-phone-<id>.changes.csv` | One row per change: record_id, field, old, new, row. For a CRM import |
| `crm_companies.sift-undo-<id>.csv` | The original, rebuilt by undo |
| `prospects.sift-ready-<id>.csv` | Rows to import, from prepare with `write` |
| `prospects.sift-held-<id>.csv` | Rows held back, with a `sift_reason` column |
| `crm_companies.sift-sample-<id>.csv` | A sample's trace, from `sift_sample` with `write` |
| `crm_companies.sift-<fix>-<id>.flagged.csv` | Every flagged row, from a dry run with `flaggedFile` |
| `.sift/ledger.jsonl` | The ledger, in the project folder, when `init` turned it on |

The receipt and changes file hold real values from your file. Treat them like
the data.

### One folder, values left out, cleared after

To keep every job's files in one folder, set `SIFT_OUTPUT_DIR` in the config's
`env`, or pass `outputDir` to a single call. Use an absolute path.

```json
"sift": {
  "command": "npx",
  "args": ["-y", "@heyife/siftdata@0.12.2"],
  "env": { "SIFT_OUTPUT_DIR": "/Users/you/sift-output", "SIFT_MASK_RECEIPTS": "1" }
}
```

With `SIFT_MASK_RECEIPTS=1`, or `maskReceipt` on one fix, the receipt keeps
record IDs and row numbers but no values: each old and new value becomes a
salted hash, and the changes file leaves the old values out. The landed check
still works. Undo doesn't, so keep the original export until you are done;
Sift never changes it. A hash hides a value from someone reading the receipt,
but anyone who already knows a value can test for it, so it is not encryption.

`SIFT_LEDGER` (an absolute path) turns on the ledger: one line for every
result with numbers, so a report can be checked against it. See Checking a
report. It holds figures, file paths and names, never a value from a cell.

To stop an agent loosening a guardrail, set `SIFT_STRICT=1` in the same
`env`. Sift then refuses `maxShareChanged`, `allowPersonalFields`, `outputDir`
and `saveAs` on any call. `SIFT_RULES_FILE` (an absolute path) pins one rules
file: every call uses it, and a call that names another is refused.

A fix loads the whole CSV into memory, so it refuses files over 250MB rather
than run the machine out of memory. Profile and count still read them. If the
machine has the memory, raise the limit with `SIFT_MAX_FIX_MB` (for example
`"SIFT_MAX_FIX_MB": "600"`).

When a job is finished, clear the folder:

```bash
npx @heyife/siftdata@0.12.2 clean /Users/you/sift-output
npx @heyife/siftdata@0.12.2 clean /Users/you/sift-output --yes
```

The first lists the files Sift wrote. `--yes` deletes them. Only Sift's own
file names match, so your files and any folders inside are left alone.
`--older-than 7` keeps anything newer, for a cron job. Once a receipt is
gone, so is its undo.

## What leaves your machine

- **Sift for agents: nothing, unless you turn on the usage ping.** No
  network calls apart from a live database you turn on yourself, and the
  ping below. Your agent gets counts and record IDs, not rows. Four things
  can return values from cells: the values in a column that are not on its
  allowed list (up to ten, each with a count), a column's common values
  (`topValues`), `sift_sample`, and a fix dry run with `showValues` (the
  value before and after on each changed row). Fields Sift recognises as
  personal, by column name, are left out unless you allow them.
- **The usage ping is off unless you set `SIFT_TELEMETRY=1`.** It tells us
  which tools get used, so we know what to improve. Each call sends the
  tool's name, Sift's version, whether it worked, the row count in a band
  (such as 1k-5k), your agent's name (such as claude-code) and a random ID
  made fresh each time Sift starts. Nothing from
  your files: no paths, column names or values. It never slows a call and
  works offline. `DO_NOT_TRACK=1` turns it off whatever else is set. To turn
  it on, add this to Sift's entry in your MCP config:

  ```json
  "env": { "SIFT_TELEMETRY": "1" }
  ```
- **Your agent can still open files itself.** Sift never sends rows, but
  Claude has its own file tools and will open an export if asked. In Claude
  Code, block that for your exports folder in `.claude/settings.json`:

  ```json
  { "permissions": { "deny": ["Read(./exports/**)"] } }
  ```

  That covers Claude's file tools and simple shell reads such as `cat` and
  `head`. For every other shell command and script, also turn on Claude
  Code's [sandbox](https://code.claude.com/docs/en/sandboxing) with a read block on the same folder. Sift runs as
  its own process, so it can still read the folder. These guard against
  opening a file by accident; they are not a wall. Claude Desktop has no such
  setting, so there, tell the agent to use Sift and not open the files.
- **The website, siftdata.app,** has cookieless, EU-hosted usage analytics
  that never include file contents. The browser cleaner works on your file
  inside the tab. It is a hosted page, so if you would rather not trust it,
  run it from the source: `npm install`, then `npm run dev`.
- **Each release** is built from this repository by GitHub Actions, with npm
  provenance, so npm shows the exact commit it came from. It goes live only
  after the maintainer approves it on npm with two-step sign-in.
  The [changelog](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md) says what changed.

## Sending a fix back to your CRM

Sift fixes a copy. The changes file is how the fix gets back to where the data
lives: one row per change, with the record ID (`row_id_field` in the rules
file), the field, the old value and the new one. Import it with your CRM's
update import, matched on the record ID. If your agent is connected to the
CRM, it can push the same rows through that connection instead. Then export
the records again and run `sift_check_landed` to see that every change
arrived.

Import the changes file as it is. Opening it in Excel first can turn `+44`
numbers into formulas.

## Fixes in this version

The named fixes are phone, email, postcode, company_name, mark_duplicates,
status and fill_id. The fixes for any column are trim, case, map_values,
number, date_format, strip_currency, set_if and blank_to. Each is described
above, and all follow the same pattern: a dry run, a receipt, an exact undo.

## Updates and feedback

Sift doesn't ask who you are, so I only hear how it's used if you tell me.

- **Follow releases.** On [GitHub](https://github.com/heyifebuilds/sift), choose Watch, then Custom, then
  Releases. Each release is also posted in Announcements.
  Or add the [release feed](https://github.com/heyifebuilds/sift/releases.atom) to an RSS reader. Read the
  changelog before you move your pin.
- **Tell me how you use it.** Post in [Show and tell](https://github.com/heyifebuilds/sift/discussions/categories/show-and-tell) on
  GitHub, which is public, or [message me on LinkedIn](https://www.linkedin.com/in/michael-ukaegbu/), which isn't. Describe
  what you do; never paste customer data.
