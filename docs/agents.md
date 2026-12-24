<!-- Generated from public/docs.md by scripts/gen-docs.mjs. Edit public/docs.md, then run npm run docs. -->

# Sift for agents

Sift is CI for agent data. It checks the data work an AI agent does: what the
agent reads, what it is about to write, and the figures it reports. The agent
does the work. Sift checks it against rules and definitions a person approved.

Sift checks and never changes your data. When a check fails, the agent makes
the change where the data lives, and Sift checks again.

Built and tested with Claude Code. Other MCP clients should work.

Latest release: 0.16.0. MIT licence. What changed in each version:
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

The config below pins a version (`@0.16.0`), so Sift only changes when you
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
      "args": ["-y", "@heyife/siftdata@0.16.0"]
    }
  }
}
```

**Claude Desktop.** Settings, Developer, Edit Config. Add the same `sift` entry
inside `mcpServers`, then restart Claude.

**In one step.** Or let Sift write it. In the project folder:

```bash
npx @heyife/siftdata@0.16.0 init
```

It adds the `sift` entry above to `.mcp.json`, turns on the ledger (see
Checking a report), and adds a short block to `CLAUDE.md` telling the agent
that counts and checks go through Sift. Everything else in both files is
left as it was, and running it again changes nothing. `--no-ledger` leaves
the ledger off. Once you have a rules file, `--rules <file> --strict` pins it
and refuses the options that loosen a safeguard.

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
| `sift_check` | Pass or fail against the rules file's limits, and what moved since the last run | Only a history file, when asked |
| `sift_sample` | A repeatable sample of customers, traced through every file: found, missing, and the fields you name | Only when asked |
| `sift_review_change` | Before against after, by record ID: rows added, removed and changed, which fields changed, and whether each change was allowed by the rules file and was what the work was meant to do | No |
| `sift_definitions` | The team's approved definitions, whether a query is an approved one, how versions of a term differ on a file or between two saved results, and whether a source changed | Only Sift's terms file, when asked |
| `sift_terms` | The terms seen in your agent's queries, which are computed two ways, and a way for you to approve one from the chat | Sift's terms and proposals files, and the rules file when you approve |
| `sift_verify` | For each figure in a report: whether it matches what Sift recorded, and whether the file, a definition or the day has changed since | No |

Every tool takes file paths or a database table, never rows. Results are
counts, flagged row IDs and file paths. No tool changes your data.

Most work uses profile, count, match, check and review change. Sift has ten
tools. `sift_verify` checks a report against the ledger, so it is listed only
when the ledger is on (see Checking a report). `siftdata init` turns the
ledger on, so a set-up from init lists all ten; with `--no-ledger`, or an MCP
entry added by hand without `SIFT_LEDGER`, the list stops at nine.

## When to use Sift, and when not

Use it for a file over a few hundred rows, a count you will quote to someone,
and any check on a change to customer data.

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
- **Rules a person approved.** A script checks what the agent thought of
  today. Sift checks the same rules and definitions every time, and the agent
  can't change them.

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
  the IDs of the rows counted. IDs that look personal (emails,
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
npx @heyife/siftdata@0.16.0 init --hooks
```

That adds Sift's hook to `.claude/settings.json`, keeping every other setting,
and writes a starter `sift.hooks.json`. Until a tool is listed there, the hook
does nothing.

```json
{
  "capture_dir": ".sift/captures",
  "keep_hours": 24,
  "tools": [
    { "match": "mcp__.*__execute_sql", "check_result_with": "rules.json", "history": ".sift/checks.jsonl" },
    { "match": "mcp__crm__update_records",
      "write": { "rules": "rules.json", "records": "records", "fields": "fields", "id": "id",
                 "max_records": 50, "log": ".sift/writes.jsonl" } }
  ]
}
```

`match` is a pattern for the tool's whole name, as Claude Code shows it. A
connector's name has an ID in the middle, so match on the end:
`mcp__.*__execute_sql`.

For a read, `check_result_with` checks each result against a rules file, and
`history` adds that check's counts to a file, so the next check says what
moved. `history` is not the query log: `query_log` (under definitions, below)
records one line per query, and the two need different files.

For a write, say where the change sits in the tool's input: `records` is the
list of records being changed (leave it out when the input is one record),
and `fields` is the object of new values inside each one. `log` keeps one
line per write, sent or blocked: the time, the tool, how many records, which
fields and which record IDs. Never a value.

What to know:

- **Claude Code and Codex.** The chat apps have no hooks. There, give Sift a file. For Codex, see below.
- **Saved results are real data on your disk.** They sit in `capture_dir`,
  readable only by you, and are deleted after `keep_hours` (24 by default).
  Keep them out of version control: `init --hooks` adds them to `.gitignore`
  in a git repository, and says so if any are in git already.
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

### In Codex

From 0.15.0. Codex runs hooks in the same format, so the same `sift.hooks.json` works.
`init --hooks` writes Claude Code's settings only; for Codex, add Sift to
`.codex/hooks.json` in the project yourself, with `--client codex`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "npx -y @heyife/siftdata@0.16.0 hook --config /abs/project/sift.hooks.json --client codex" }] }],
    "PreToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "npx -y @heyife/siftdata@0.16.0 hook --config /abs/project/sift.hooks.json --client codex" }] }],
    "PostToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "npx -y @heyife/siftdata@0.16.0 hook --config /abs/project/sift.hooks.json --client codex" }] }]
  }
}
```

Codex asks you to review and trust a new hook (`/hooks`) before it runs.
One difference: Codex can't stop a call to ask you. So a definition can't
be approved in the chat there: Sift refuses and gives the agent the terminal
command for you to run. And where Claude Code would ask you about a call Sift
could not check (a broken hooks file), Codex refuses the call instead.

## What Sift reads

**Files.** CSV, TSV, Excel (.xlsx), JSON, JSON Lines and Parquet. Profile,
count and match read them all, and a match can join two different formats.
Preparing an import with `write` needs a CSV, because it copies each row out
byte for byte.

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
BigQuery, your CRM or your sending tool, and doesn't need to. In Claude Code,
set up the hook (above): it saves a connector's exact result to a file as
the agent reads it. Anywhere else, have the data written to a file, then
point Sift at the file.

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
  and write each run's file to the same path. Then the next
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
      "args": ["-y", "@heyife/siftdata@0.16.0"],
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
one per record type: key fields, allowed values, standard formats, fields
nobody may change, your own definitions and row rules, limits for checks, and
the date "today" means for date checks. See [rules.contacts.json](https://github.com/heyifebuilds/sift/blob/main/rules.contacts.json) for a
prospect list and [rules.companies.json](https://github.com/heyifebuilds/sift/blob/main/rules.companies.json).

The settings are `record_type`, `as_of`, `row_id_field`, `customer_id_field`,
`key_fields`, `allowed_stages`, `duplicates`, `formats`, `hands_off`,
`keep_capitals`, `definitions`, `row_rules` and `limits`. A name Sift doesn't
know is refused when the file loads, with the settings it does know, so a
check you asked for can't be skipped without a word.

`hands_off` lists the fields nobody may change. Sift enforces it in two
places: the hook blocks a write that touches one, and `sift_review_change`
fails a change that touched one.

Up to version 0.12.1 a rules file could also carry `value_maps`,
`date_order`, `mappings` and `guardrails`. Those only steered Sift's fixes,
which are gone, so a file that still has one is refused with a message
saying to remove it.

`allowed_stages` covers a stage or status column. For allowed values on any
other column, write a row rule with `in`:
`{"name": "box allowed", "must": {"field": "box", "op": "in", "value": ["A", "B"]}}`.

## Before an import

For a list headed into a sending tool:

> Use Sift with rules.contacts.json on prospects.csv. Prepare it for import,
> holding back anyone already in sending_tool_export.csv, Cancelled in crm.csv
> or unsubscribed in comms.csv. Write the ready and held files and check the
> ready file against the limits.

What happens:

1. **`sift_prepare_import`** holds back rows with a blank or unusable email,
   the same email as an earlier row, and anyone found in the files you name,
   each with its own reason. With `write`, it writes a ready file (rows to
   import, each exactly as it was) and a held file (the rest, with a
   `sift_reason` column). Together they hold every row once. The list itself
   is never changed.
2. **`sift_check`** says pass or fail for the ready file against the limits
   in the rules file.

On the test list: 148 rows held back and 652 ready. It also says 96 emails
are not in standard form (capitals, stray spaces, `mailto:`), so they may not
match the same address written another way. Sift doesn't rewrite them: put
them right at the source and prepare again. Every number is in the answer
key.

## Review a change

CI checks a change, not the whole codebase. `sift_review_change` does the
same for records: give it the records as they were before some work and as
they are after, and it says what changed and whether each change was allowed.

> Before you update the stores, save the current records to before.csv. When
> you are done, save them again to after.csv and review the change with Sift.
> You were meant to change only status, only on open stores.

It matches rows by record ID (`key`, or the rules file's `row_id_field`), so
rows can come back in any order and columns can move. It reports:

- **Rows** added, removed, changed and unchanged.
- **Fields**: for each one that changed, on how many rows, and whether a
  blank was filled, a value was blanked, or one value replaced another.
- **Against the rules file**: it fails when a `hands_off` field changed, or a
  record that met a row rule before breaks it now. A record that already
  broke the rule is not counted against this change.
- **Against what was meant** (`expected`): the only `fields` the work may
  change, the only rows (`where`, a condition on the row as it was before; a
  definition can be asked for by name), the most rows (`max_rows`), and
  whether it may add or remove rows. Anything else that changed fails, with
  the record IDs behind it.

```text
Fail: 3 records changed, 0 added, 0 removed. 2 problems.
orders changed on 1 record, and it is not one of the fields this work was meant to change (status).  S2
1 record changed that is outside the rows this work was meant to change.  S3
```

What to know:

- **It needs a "before".** Someone, or the agent, has to save the records
  before the work starts. With the hook, the agent's first read is saved for
  you.
- **It says a change was allowed and expected, not that each new value is
  right.** A wrong value in a field the agent was meant to change will pass.
- **It only sees what the two files show.** A field left out of the export,
  or an action that leaves no data, is invisible to it.
- **The record ID must be unique** in both files. Rows with no ID are counted
  and left out.
- **It never shows a cell value**: counts, field names and record IDs only.
  IDs that look personal are withheld unless the person allows them.
- It reads both files into memory, so it suits exports, not a whole
  warehouse table.

### Around a script that writes

The same review runs as a plain command, so a script that updates records can
prove what it did with no agent involved. Keep what it is meant to change in
a file beside it:

```json
{ "fields": ["phone", "stage"], "max_rows": 50 }
```

Save the records, run the script, save them again, and check:

```bash
npx @heyife/siftdata@0.16.0 change before.csv after.csv --key id --expect writer.expect.json --rules rules.json
```

Exit code 0 when nothing else changed, 1 when something did, 2 when Sift could
not run. The file takes the same keys as `expected` above. Saving the records
is yours to do: Sift connects to nothing.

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
moved since the last run of the same source.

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
npx @heyife/siftdata@0.16.0 check prospects.csv --rules rules.contacts.json --history runs.jsonl
```

To start from a file rather than a blank page, draft the rules that are true
of it today, then approve the ones that must always hold:

```bash
npx @heyife/siftdata@0.16.0 draft prospects.csv --proposals sift.proposals.json --rules rules.contacts.json
```

It proposes a rule for each column that is never blank, and for each column
with a few known values. Values are written only for columns named like a
label (status, stage, type, plan, country); for any other, Sift says it left
them out, and `--values owner,team` adds the ones you say are safe. Emails and
phone numbers are never written. Use one rules file per kind of file: a rule on a column the file
lacks stops its check.

Exit code 0 when every limit passes, 1 when one fails, 2 when Sift could not
run, so a pipeline can stop an import on a fail. Point it at a warehouse table
with `--source` and run it on a schedule to watch the source, not just one
export:

```bash
npx @heyife/siftdata@0.16.0 check --source '{"type":"duckdb","path":"/abs/warehouse.duckdb","table":"contacts"}' --rules rules.contacts.json --history runs.jsonl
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
`sift_match` check, a row rule's `must`, or `expected.where` in
`sift_review_change`.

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

- **At the start of a session** the agent is told, in one line, the approved
  terms by name (the first forty, if there are more), and to look up the
  approved version before it reports a figure for one. Anything waiting on you is added: a term due a re-check, a source
  that changed, a term computed two ways.
- **When the agent runs a query** through a tool you listed with `query`, Sift
  says so when it is the approved query for a definition, and says so when
  the query gives an approved name to a different calculation. The approved
  query with a filter added, such as one city, is called a cut and the filter
  is named. A definition with no query can't be checked this way: the agent
  is told that at most once a day per term, and never that its query is
  wrong. On a query that has nothing to do with a term, it says nothing.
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
it with the wording kept at approval and says same or changed. Pass `terms`
too and Sift keeps the answer: a changed source is marked "needs
re-approval" at the start of every session until you approve it again or the
source goes back. The approved definition stands until you change it.

A definition also goes stale by age. One that nobody has approved or re-read
in 90 days is listed as due a re-check. `recheck_days` in the hooks file
changes the 90. Due a re-check is a reminder, never a failure.

With a long list, the agent looks one term up: `sift_definitions` with
`term`.

What this can't do:

- **Sift can't read what a query means.** It compares how a named figure is
  calculated, as written: the expression, the tables and the conditions. The
  order of the conditions and the names given to tables don't matter. Other
  queries that mean the same thing but are written differently look
  different to it, and it can't say whether their results are the same.
- **It only sees a name the query gives.** `count(*) AS activated_accounts`
  is seen. A figure with no name, or a generic one like `n` or `total`, is
  not.
- **A note is not a block.** A query still runs, and the agent is told. The
  query log is the record.
- **It covers only what you approved.** A term nobody defined is not held.
- **Reading the sources depends on your agent's connectors.** Sift connects
  to nothing.

### A glossary that builds as you work

You don't have to write the glossary first. Add `terms` to the hooks file
and Sift builds it from the work:

```json
{
  "definitions": "rules.json",
  "terms": ".sift/terms.json",
  "watch": ["orders", "first_order"],
  "tools": [
    { "match": "mcp__.*__execute_sql", "query": "sql", "title": "name" }
  ]
}
```

Each time the agent runs a query through a listed tool, Sift notes every
calculation the query names: `count(*) AS activated_accounts` is the term
"activated_accounts", computed that way, over those tables and conditions.
`watch` is optional, and worth setting: with it, Sift follows only those
names and your approved ones. Left out, it follows every name a query gives
a calculation, column aliases included. Names already in the file stay there
and are not shown.

`title` is optional: where a dashboard's or saved question's title sits in
the tool's input, so the term is noted with where it was used. Then:

- **The first times, nothing is said.** It is noted and that is all.
- **Used the same way three times**, the agent is told once that this looks
  like a term you rely on, and to offer to make it an approved definition.
- **Given a name already in use, computed another way**, the agent is told
  at once and told to ask you which is meant. A different date in the same
  calculation is not a new version, and nor is the same calculation with a
  filter added: that is a cut of the term, kept with it. A filter dropped or
  changed is a new version. So if a filter you add really does change what
  the term means, such as leaving out test accounts, Sift won't ask: say so,
  or approve a query for the term.
- **Once you approve a query for a term**, the version that matches it is
  settled, and the others are no longer waiting on you.

The agent acts on that with `sift_terms`: it lists what needs you, the most
used first (`name` gives one term in full, `all` every name), records
your answer (this version is the one, that one is really another term, this
is not a term at all), and puts a seen term into the proposals file.

To help you choose between two versions, the agent can run both and give
`sift_definitions` the two saved results with `results` and `key`. Sift says
how many records are in both, how many in only one, and what the records in
each gap have in common: "all 6 that only the dashboard counts are on
Trial". That is usually what tells you which one you meant. A value is shown
only when nine in ten of the gap's records share it, and never from a column
that looks personal.

**Approving in the chat.** The agent calls `sift_terms` with `approve`.
Sift's hook stops the call and Claude Code shows you the exact definition
with allow and deny. Only your allow writes it to the rules file. In a mode
where Claude Code does not stop to ask (bypass permissions, auto), the hook
refuses and you approve in a terminal with `siftdata approve`, as before.
Up to five at a time, so each one can be read.

**The glossary page.** Every approval writes `GLOSSARY.md` beside the rules
file: what is approved and what it means, what has been seen in use and not
approved, and what needs a decision. It is plain Markdown, so it reads in a
diff and pastes into a wiki. `siftdata glossary --rules rules.json` writes
it on demand. The rules file is what Sift enforces; the page is for reading.
A `GLOSSARY.md` Sift did not write is left alone.

What to know:

- **The terms file holds the text of your queries**, so a seen term can be
  proposed word for word. It stays on your disk, readable only by you, and
  changes as you work, so keep it out of version control. `init --hooks`
  adds it to `.gitignore`.
- **What you decide is kept apart**, in `sift.answers.json` in the project
  folder: the versions you kept, with their query, and the names you said are
  not terms. It changes only when you decide something. Commit it, and a new
  copy of the project knows your answers.
- **Sift connects to nothing.** Your agent runs the queries with its own
  tools. Sift reads the query text and the result the hook saved.
- **Chat approval is a speed bump, not a lock**, like the terminal one. An
  agent that can write any file on your disk could write the rules file
  itself. Keep the rules file in version control so a change shows.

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
`row_id_field`, `customer_id_field`, `as_of`, `keep_capitals` and
`record_type`.

The agent can try a proposed definition, to show you its number: `sift_count`
with `proposals` (the file's path) and `where` `{"proposed": "cancelled"}`. The
result is marked `unapproved`. Asked for as `{"definition": "cancelled"}`, it is
refused until you approve it.

Read the proposals in plain English, each with its count on your file:

```bash
npx @heyife/siftdata@0.16.0 review sift.proposals.json --rules rules.json --data crm.csv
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
npx @heyife/siftdata@0.16.0 approve sift.proposals.json --rules rules.json --data crm.csv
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

When a figure is for one of your terms, say so in the tag:
`534 [sift:r_3f9a2c81d0 term=paying]`. It then fails unless that result was
counted with the approved definition of "paying", even when the number is
right. This covers figures Sift counted. A figure straight from a warehouse
query has no result ID to carry.

Before the report goes out, the agent calls `sift_verify` with the report, or
you run it yourself, or in CI:

```bash
npx @heyife/siftdata@0.16.0 verify report.md --ledger /Users/you/sift/ledger.jsonl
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

### On every pull request: a GitHub Action

From 0.15.0. Commit the reports, the ledger and the rules file, and a GitHub
Action can run the same check on the reports each pull request adds or
changes, failing it when a figure doesn't match the ledger or wasn't counted
with its approved definition:

```yaml
- uses: heyifebuilds/sift/actions/verify@v0.16.0
  with:
    reports: reports/q4-board.md
    ledger: sift/ledger.jsonl
    rules: rules.json
```

The data isn't in CI, and the ledger records paths on the machine that
counted, so the action runs verify with two options you can also use
yourself: `--rules` checks each result's definitions against the rules file
in the checkout, and `--no-data` doesn't call a figure stale because its data
file is missing (one that is there and changed still is).
`--require-figures` fails a report with no tagged figure. Keep the ledger
where it can be committed (`init --ledger sift/ledger.jsonl`), not in
`.sift/`. The check trusts the ledger in the commit: protect it and the rules
file with CODEOWNERS and read ledger changes in review. The inputs, the
limits and a full workflow are in
[actions/verify](https://github.com/heyifebuilds/sift/tree/main/actions/verify).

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

## Counts with conditions on one file

`sift_count` takes `where`, written as in `sift_match` but with plain column
names, such as `{"field": "status", "op": "eq", "value": "open"}`. It returns
how many rows meet it and their share of the file. Add `sum` to total one
column over those rows, with an average. Blanks and text are left out of the
sum and counted, never treated as 0. Date conditions use `asOf` or the rules
file's `as_of`: `within_days` and `older_than_days` look back from it, and
`due_within_days` looks forward (0 to N days after it), for renewals or
contracts due soon. The same three work in `sift_match`.

On the test invoices: 7 open, worth 6,123.75. On the test renewals: 3 due in
the next 30 days, worth 840.00.

## Files Sift writes

Sift never writes to your data. What it makes from your data are new files,
next to the input or in the output folder you set, never written over one.
The files it does rewrite are its own set-up files, listed below the table.

| File | What it is |
| --- | --- |
| `prospects.sift-ready-<id>.csv` | Rows to import, from prepare with `write` |
| `prospects.sift-held-<id>.csv` | Rows held back, with a `sift_reason` column |
| `crm_companies.sift-sample-<id>.csv` | A sample's trace, from `sift_sample` with `write` |
| `.sift/ledger.jsonl` | The ledger, in the project folder, when `init` turned it on |
| `.sift/captures/` | Tool results the hook saved, deleted after 24 hours |
| `.sift/terms.json` | The terms seen in your agent's queries, when the hooks file names it |
| `sift.answers.json` | What you decided about your terms, in the project folder. Commit it |
| `.sift/approvals/` | Beside the rules file: a ten-minute ticket for each approval you were asked about in the chat |
| `GLOSSARY.md` | The glossary page, beside the rules file, written on each approval |
| A history file | One line per `sift_check` run, or per check of a result the hook saved, when you name one |
| A query log | One line per query, from the hook's `query_log`: time, tool, fingerprint, definition. Never the query's text |
| A write log | One line per write, from the hook's `write.log`: counts, field names and record IDs, never a value |

Rewritten, and only these: the rules file (yours) when you approve a definition; the proposals file
when a term is proposed or approved; `GLOSSARY.md` beside the rules file on
each approval (one Sift did not write is left alone); the terms file as terms
are seen, and the answers file as you settle them; and,
when you run `init`, Sift's own entry in `.mcp.json`, its block in
`CLAUDE.md`, with `--hooks` its lines in `.gitignore`, its hook in `.claude/settings.json` and a starter
`sift.hooks.json` if there is none, keeping everything else in them.

The ready, held and sample files and the hook's saved results hold real
values from your data. Treat them like the data. The terms file holds the
text of your queries.

### One folder, and locked settings

To keep every job's files in one folder, set `SIFT_OUTPUT_DIR` in the config's
`env`, or pass `outputDir` to a single call. Use an absolute path.

```json
"sift": {
  "command": "npx",
  "args": ["-y", "@heyife/siftdata@0.16.0"],
  "env": { "SIFT_OUTPUT_DIR": "/Users/you/sift-output" }
}
```

`SIFT_LEDGER` (an absolute path) turns on the ledger: one line for every
result with numbers, so a report can be checked against it. See Checking a
report. It holds figures, file paths and names, never a value from a cell.

To stop an agent loosening a safeguard, set `SIFT_STRICT=1` in the same
`env`. Sift then refuses `allowPersonalFields` and `outputDir` on any call.
`SIFT_RULES_FILE` (an absolute path) pins one rules file: every call uses it,
and a call that names another is refused.

Preparing an import loads the whole CSV into memory, so it refuses files over
250MB rather than run the machine out of memory. Profile and count still read
them. If the machine has the memory, raise the limit with `SIFT_MAX_FIX_MB`
(for example `"SIFT_MAX_FIX_MB": "600"`).

When a job is finished, clear the folder:

```bash
npx @heyife/siftdata@0.16.0 clean /Users/you/sift-output
npx @heyife/siftdata@0.16.0 clean /Users/you/sift-output --yes
```

The first lists the files Sift wrote. `--yes` deletes them. Only Sift's own
file names match, so your files and any folders inside are left alone.
`--older-than 7` keeps anything newer, for a cron job.

## What leaves your machine

- **Sift for agents: nothing, unless you turn on the usage ping.** No
  network calls apart from a live database you turn on yourself, and the
  ping below. From a file or table Sift reads itself, your agent gets counts
  and record IDs, not rows. Rows your agent reads through a connector reach
  the model as they always did: the hook saves a copy for Sift to check, and
  does not hide them. Three things
  can return values from cells: the values in a column that are not on its
  allowed list (up to ten, each with a count), a column's common values
  (`topValues`), and `sift_sample`. Fields Sift recognises as
  personal, by column name, are left out unless you allow them.
- **What does touch the network.** `npx` downloads the package from npm the
  first time, and again when you change the pinned version. The first
  connection to a Postgres or MySQL database downloads DuckDB's extension
  for it. After that, Sift itself makes no network calls.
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
  that never include file contents. The site is docs and guides only, with
  nowhere to open a file.
- **Each release** is built from this repository by GitHub Actions, with npm
  provenance, so npm shows the exact commit it came from. It goes live only
  after the maintainer approves it on npm with two-step sign-in.
  The [changelog](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md) says what changed.

## What works where, and moving between versions

| Part | Works in |
| --- | --- |
| The tools (profile, count, match, check and the rest) | Any agent that speaks MCP. Built and tested with Claude Code |
| The command line (`check`, `review`, `approve`, `verify`, `glossary`) | Any terminal, n8n, cron or CI. No agent needed |
| The hook: checking a read, blocking a write, noting terms, approving in the chat | Claude Code. Codex too, except approving in the chat. The chat apps have no hooks |

From 0.15.0, the tool names, your files and the counts hold until 1.0. Any
break of them is a new minor version that says what to do
([the full promise](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md#stable-from-0150)).
What that means for you:

- **Nothing changes until you change it.** Every install line pins a
  version. A pinned version keeps working as it did.
- **Read the changelog before you move the pin.** Each release says what was
  added, changed and removed.
- **A rules file is never read wrongly.** If a newer version no longer knows
  a setting, it refuses the file and names the setting. It never skips one
  in silence.

Moving a rules file to 0.13.0 or later: take out `value_maps`, `date_order`,
`mappings` and `guardrails`. They only steered the fixes, which are gone.
Every other setting reads as before. Then run `siftdata check` on a file you
know: the same file and rules should give the same counts as before.

A whole rules file, for a prospect list:

```json
{
  "record_type": "contacts",
  "as_of": "2026-11-01",
  "row_id_field": "lead_id",
  "key_fields": ["email", "first_name", "company_name"],
  "duplicates": { "match_on": ["email"], "normalise": ["trim", "lowercase"] },
  "formats": { "email": "lowercase, no spaces, one @ and a dotted domain" },
  "hands_off": ["lead_id", "do_not_contact"],
  "definitions": {
    "paying": { "where": { "field": "plan", "op": "in", "value": ["Pro", "Team"] }, "approved": "2026-12-01" }
  },
  "row_rules": [
    { "name": "stage allowed", "must": { "field": "stage", "op": "in", "value": ["Lead", "Trial", "Paying", "Cancelled"] } }
  ],
  "limits": { "duplicates": 0.01, "missing": { "email": 0.02, "first_name": 0.05 }, "not_standard": { "email": 0.05 } }
}
```

## Updates and feedback

Sift doesn't ask who you are, so I only hear how it's used if you tell me.

- **Follow releases.** On [GitHub](https://github.com/heyifebuilds/sift), choose Watch, then Custom, then
  Releases. Each release is also posted in Announcements.
  Or add the [release feed](https://github.com/heyifebuilds/sift/releases.atom) to an RSS reader. Read the
  changelog before you move your pin.
- **Tell me how you use it.** Post in [Show and tell](https://github.com/heyifebuilds/sift/discussions/categories/show-and-tell) on
  GitHub, which is public, or [message me on LinkedIn](https://www.linkedin.com/in/michael-ukaegbu/), which isn't. Describe
  what you do; never paste customer data.
