# Changelog

What changed in each version of Sift for agents, the npm package
[@heyife/siftdata](https://www.npmjs.com/package/@heyife/siftdata).
Every number Sift reports is checked against an answer key worked out
separately in plain Python, so each version lists its test count.

Sift is MIT licensed. See [LICENSE](LICENSE).

## Reading this history

Sift for agents was written and first published in one week, starting
28 Nov 2026, so the early versions sit close together: 0.1.0 to 0.7.2 are
two days of work. 0.1.0, 0.7.2 and 0.8.0 were tagged here and never
published to npm; what they changed shipped in the next version. 0.12.2 was
never tagged or published: its fixes were removed in 0.13.0. Every install
line pins a version, so nothing changes for you until you change it.

## Stable from 0.15.0

Sift went from first commit to 0.14.0 in 13 days, 28 Nov to 10 Dec 2026, and
0.13.0 removed whole parts of it: the fixing tools and the browser app. That
was the product being found in real use, and it is why the history above is
long. From 0.15.0, these hold until 1.0, and any break of them is a new minor
version with a line under **Changed** or **Removed** saying what to do:

- **The names stay.** The ten tools, the command line's commands, and the
  exit codes (0 pass, 1 a check failed, 2 could not run).
- **Your files keep working.** A rules file, hooks file or ledger that works
  in one version works in the next. A setting is removed only with a minor
  version, and is refused with a message naming it, never ignored.
- **Counts don't move quietly.** A change that could give a different count
  on the same file is listed, with the reason, and the answer-key tests
  change with it.
- **Nothing changes until you change the pin.** Every install line pins a
  version.

1.0 comes when these have held through real use with no break for a run of
releases. There is no date on it.

## 0.16.0, 24 Dec 2026

**Speaks up only when it matters.** Two weeks of real use showed the term log
filling with column aliases, warnings nobody could act on, and nothing ever
settled. This version cuts the noise and closes what a rule can close.

- **Changed: a filter added is a cut, not a new meaning.** "orders" for one
  city is still "orders". Sift no longer asks about it, and for an approved
  term it names the filter in one line. Table aliases and the order of
  filters no longer count either. A filter dropped or changed is still
  raised. If a filter you add does change what a term means, Sift won't ask:
  approve a query for the term to be told.
- **Fixed: a correct query was called wrong.** For an approved definition with
  no query, Sift told the agent "this is not it" whatever it ran. It now says
  it can't check, at most once a day per term, and offers the query it has
  seen most as the approved one. Proposing it keeps the rest of the
  definition.
- **Fixed: different queries called the same.** Two queries that differed only
  in a `WITH` query used inside a filter, a `QUALIFY` or named `WINDOW`, or a
  column worked out from another by name, were taken as one calculation. So
  was a step inside the approved query. They are now told apart, and a filter
  put on afterwards, by the query around the figure, is named as a cut.
- **New: `watch` in the hooks file**, the names to follow besides your
  approved ones. Everything else stays in the file and out of sight.
- **New: settled by rule.** The version that matches an approved query is
  settled with no question, and undone if the approved query changes. Your
  own answers are never changed.
- **Changed: `sift_terms` answers with what needs you**, five terms at most.
  `name` gives one term in full, `all` every name in a line. Before, it
  returned everything.
- **Changed: your answers have their own file**, `sift.answers.json`. Commit
  it. The log, `.sift/terms.json`, changes with every query: keep it out of
  git. Answers already in the log move over on the next query.
- **`init --hooks` writes the `.gitignore` lines**, in a git repository, and
  says when the log or saved results are in git already.
- **Session start names your approved terms**, up to forty. Over twelve it
  only gave a count.
- **A saved result comes with its row and column count**, and rows that a
  connector wraps in text are saved as a table.
- **New command: `change`.** Before and after around a script that writes,
  with no agent: exit code 1 if anything changed that was not meant to.
- **New command: `draft`.** Row rules that are true of a file today, for you
  to approve or refuse.
- 848 tests, and 65 probes of the built server.

## 0.15.0, 18 Dec 2026

**Check reports in CI, run under Codex, and a promise of stability.** From
this version, the names, your files and the counts hold until 1.0: see
[Stable from 0.15.0](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md#stable-from-0150).

- **New: a GitHub Action, `actions/verify`.** It runs `siftdata verify` on
  the reports in a pull request and fails it when a tagged figure is not the
  number Sift recorded, or was not counted with its term's approved
  definition. See [actions/verify](actions/verify/README.md).
- **New on `verify`, for CI:** `--rules` checks each result's definitions
  against the rules file in this checkout, `--no-data` does not call a figure
  stale because its data file is missing (one that is there and changed still
  is), and `--require-figures` fails a report with no figure tagged.
- **New: the hook runs under Codex** with `--client codex`. Codex can't stop
  to ask, so approving a definition is done in a terminal there, and a call
  Sift could not check is refused.
- **The tool list is about 11% smaller**, and so cheaper in every session:
  shorter descriptions, and a database source's full shape sent once.
- **Changed: a hooks file whose `history` and `query_log` name the same file
  is refused.** They hold different things, and a check stopped adding to a
  history file once the query log had written to it. The docs' examples gave
  both the same file; they now use `.sift/checks.jsonl` for `history`.
- **Docs:** the tool count is ten (`init` turns the ledger on); Proof, the
  docs and the Terms now agree on what Sift writes, including the rules file
  and `GLOSSARY.md` on approval; the uptime check tests the pages the site
  has since 0.13.0.
- 768 tests, and 64 probes of the built server.

## 0.14.0, 10 Dec 2026

**A glossary that builds as you work.** You no longer have to write your
definitions down before Sift can hold an agent to them. Sift notes the terms
your agent's queries use, speaks up when one is computed two ways, and lets
you approve a definition from the chat.

- **Terms are noted from use.** With `terms` in the hooks file, Sift notes
  each calculation a query names: `count(*) AS activated_accounts` is the
  term "activated_accounts", computed that way, over those tables and
  conditions. The first times it says nothing. Used the same way three
  times, the agent is told once to offer it for approval.
- **A name computed two ways is raised at once.** When a query gives a name
  already in use to a different calculation, the agent is told there and
  then to ask you which is meant. A different date in the same calculation
  is not a new version.
- **New tool: `sift_terms`.** It lists the terms seen, records your answer
  about one, puts a seen term into the proposals file, and asks you to
  approve.
- **Approve in the chat.** The agent asks through `sift_terms`; Sift's hook
  stops the call and Claude Code shows you the exact definition with allow
  and deny. Only your allow writes it. In a mode where Claude Code does not
  stop to ask, the hook refuses and you approve in a terminal as before.
- **`GLOSSARY.md`.** Each approval writes the glossary as a plain page
  beside the rules file: what is approved, what has been seen and not
  approved, and what needs a decision. `siftdata glossary` writes it on
  demand.
- **What the records in a gap have in common.** `sift_definitions` with two
  saved results and a key column says how many records are in both, how
  many in only one, and what the ones in each gap share ("all 6 are on
  Trial"). Never from a column that looks personal.
- **Definitions go stale, and Sift says so.** One not approved or re-read
  in 90 days is listed as due a re-check (`recheck_days` changes the 90).
  One whose source wording changed is marked "needs re-approval" at the
  start of every session until you deal with it. Neither is a failure.
- **Quieter.** The session start is one line: the approved terms by name,
  or a count when there are more than twelve. On a query that has nothing
  to do with a term, the hook says nothing about definitions.
  `sift_definitions` with `term` looks one up.
- **A figure tagged with a term must come from its approved definition.**
  `534 [sift:r_3f9a2c81d0 term=paying]` fails in `siftdata verify` and
  `sift_verify` unless that result was counted with the approved definition
  of "paying", even when the number is right.
- **Removed: the rules approval page** at siftdata.app/app/rules. The site
  is now docs and guides only: no app, and nowhere on it to open a file. The
  old address goes to the rules guide.
- **Changed: what the hook says about a query.** It used to tell the agent
  that any query it wrote itself was "not the approved query for any
  definition". It now speaks only when a query is an approved one, or gives
  an approved name to another calculation.
- 696 tests, and 64 probes of the built server.

What to know: Sift compares how a figure is calculated as written, so two
queries that mean the same thing but are written differently look different
to it. It sees only a name the query gives. The terms file holds the text of
your queries, on your disk. Chat approval is a speed bump, not a lock, like
the terminal one.

## 0.13.0, 10 Dec 2026

**Sift now checks data and never changes it.** In real use the checking held
up and the fixing did not, and agents now do most of their data work through
connectors, where a file cleaner can't follow. So the fixes are gone and Sift
is what its tagline says: CI for agent data.

- **Removed: every fix.** `sift_fix_dry_run`, `sift_fix_apply`,
  `sift_fix_undo` and `sift_reshape` are gone, with all fifteen fixes,
  receipts, undo and `SIFT_MASK_RECEIPTS`. When a check fails, the agent
  makes the change where the data lives, and Sift checks again. Version
  0.12.1 keeps the fixes and stays on npm.
- **Removed: the browser cleaner** at siftdata.app/app. The rules approval
  page at siftdata.app/app/rules stays.
- **Removed from the rules file:** `value_maps`, `date_order`, `mappings` and
  `guardrails`, which only steered fixes. A rules file that still has one is
  refused with a message saying to remove it, not skipped. `hands_off` is
  still enforced: the hook blocks a write that touches one of its fields.
- **New: `sift_review_change`,** in place of `sift_check_landed`. Give it the
  records before and after any work, matched by record ID. It reports rows
  added, removed and changed and which fields changed, and fails when a
  `hands_off` field changed or a record that met a row rule before breaks it
  now. With `expected` (the only fields and rows the work may change) it also
  fails on anything changed that nobody asked for. It never shows a value.
- A saved tool result is filed in the check history under its tool and
  query, so the same query is compared run to run.
- `SIFT_STRICT=1` now refuses `allowPersonalFields` and `outputDir`; the two
  options it used to refuse for fixes are gone.
- **The hook matches `hands_off` fields without regard to case,** as
  `sift_review_change` already did. A write setting `Owner` or ` OWNER` is
  blocked when the rules file protects `owner`.
- **With live databases off, Sift says only that they are off.** It used to
  check the named environment variable first, so an error could tell an
  agent whether a variable was set on the machine. Never its value.
- **The hook reads a large call in full.** Claude Code sends the call through
  a pipe, and a big write arrives in pieces. The hook read it in one go,
  failed on a piece that hadn't arrived, and stepped aside, so the write went
  out unchecked. It now waits for the whole call, and if it still can't read
  one it asks the person instead of passing it.
- **`npm run probe` checks the built server from the outside,** as an agent
  and Claude Code meet it: every tool on test data, the refusals, the hook
  against bad writes and broken settings, and no network with telemetry off.
  CI runs it on every change and before every release.
- **Sift alongside your agent: the hook.** In Claude Code, `siftdata hook`
  runs around the agent's own tool calls, for the tools you list. After a
  read it saves the tool's exact result to a local file, so a check needs no
  export and no row is retyped by the model, and it can check the result
  against a rules file there and then. Before a write it checks the change
  the agent is about to send and blocks one that touches a `hands_off`
  field, changes more records than the tool's limit, or breaks a row rule.
  `siftdata init --hooks` sets it up. Saved results are deleted after 24
  hours.
- **Your team's definitions, held.** A definition can now carry the exact
  query that computes it, for terms that span tables or live in a warehouse.
  Sift never runs it. The hook recognises it when the agent does, tells the
  agent when a query is not an approved one, and tells the agent the approved
  terms at the start of each session. The new tool `sift_definitions` lists
  what is approved, says whether a query is an approved one, counts versions
  of a term that disagree on the same file so a person can pick, and says
  when a source's wording has changed since approval.
- 667 tests, and 49 probes of the built server.

## 0.12.2, 9 Dec 2026

- **Postcodes: Irish Eircodes are real postcodes.** A correct Eircode, such
  as "A65 F4E2", was flagged as not a postcode. It now counts as standard,
  and its case and spacing are tidied like a UK postcode's.
- **Postcodes: two more fixes with one right answer.** A full stop or comma
  at the ends is taken off, and a letter O where the last part must start
  with a digit becomes a zero: "LS1 OAP" is "LS1 0AP". Both were flagged
  before. An O anywhere else is still flagged.
- **Company names: T/A and brackets keep their capitals.** A letter after a
  slash, bracket or full stop now starts a word, so "T/A" stays "T/A" and
  "(LEEDS 2310)" becomes "(Leeds 2310)". They came out as "T/a" and
  "(leeds 2310)".
- The docs say plainly that re-casing a name is a judgement, and that
  initials with a vowel in them ("AJS") need `keep_capitals`.
- 1,040 tests.

## 0.12.1, 7 Dec 2026

- **A rules setting Sift doesn't know is refused.** It used to be skipped
  without a word, so a check it asked for, such as an allowed list written as
  `allowed_values`, never ran while the file looked covered. Unknown names at
  the top of the file, in `limits`, in `guardrails` and in `duplicates` are
  now refused when the file loads, with the settings Sift knows and, where
  the intent is clear, how to write it: allowed values on any column are a
  row rule with `in`.
- **A big swing in the history is noted.** When a check's row count moves by
  a fifth or more since the last run, or another count halves or grows by
  half, by at least 10, the result says so and names the earlier run. Sift
  can't know which version of a file was right to compare with, and a
  half-built earlier file looks just like this. It is a note, never a fail.
- The docs list every rules setting and say the history compares runs of the
  same file path.
- 1,029 tests.

## 0.12.0, 7 Dec 2026

- **Three tools removed.** The three tools that were off unless you set a
  setting are gone, with their docs, guide and test files. A normal
  install still lists the same eleven tools. If you had turned them on,
  stay on 0.11.2.
- The email test file uses neutral journey names.
- **No new tools for now.** The tool list stays as it is until people
  using Sift ask for something it can't do. Fixes and checks of the
  existing tools carry on.
- **JSON files in any common shape.** Sift finds the table in a JSON file
  wherever it is: a list of records, a list of rows of values (named by a
  first row of names, else `column_1`, `column_2` and on, by position), or
  records keyed by ID (the key gets its own column). JSON Lines takes rows
  of values too. A file with more than one table is refused with a list of
  them. A list of plain values, like `[1, 2, 3]`, is now refused as not
  records; it used to read as one column called `text`.
- **The rules file is checked where the counting tools read it.**
  `duplicates` needs `match_on`, and a `duplicates` that says `fields` (the
  word the sift_count tool uses) is refused with the right name, where it
  used to fail inside a count with "Cannot read properties of undefined".
  `key_fields`, `allowed_stages`, `hands_off` and `keep_capitals` must be
  lists of names.
- The site's home page leads with CI for agent data again, with the report
  check, and a For agents link in the header. The agent material is also on
  [/agents](https://siftdata.app/agents/).
- 1,015 tests.

## 0.11.2, 6 Dec 2026

- **`allowed_stages` also works on a `status` column.** It used to apply
  only to a column named `stage`. Now it applies to `stage` when there is
  one, else to `status`. A file with a `stage` column counts as before.
- The test data and examples now use subscription labels (Trial, Paying,
  Paused, Cancelled) in place of customer stages. No answer-key number
  changed.
- **Title-casing gives the same result run twice.** A value with a short
  word in capitals and one lowercase letter ("AAA a!") came out as
  "AAA A!", and a second pass changed it again to "Aaa A!". It now stops
  at a result that a second pass leaves alone.
- The npm package description now starts "CI for agent data.", matching
  the MCP registry.
- 1,048 tests.

## 0.11.1, 6 Dec 2026

- **The report check notices a changed day.** A count that tests a date
  ("no login in 90 days") is only true of the day it was counted against.
  The ledger now records that day, and a match says it. A figure is stale
  when the day came from the rules file's `as_of` and the rules file now
  says another day. `siftdata verify --as-of <YYYY-MM-DD>`, or `asOf` to
  `sift_verify`, says which day a report is for: any figure that tested
  dates against another day is then stale. A count that tests no date is
  left alone.
- A count whose day comes from the rules file gets a new result ID when
  that day changes, so the old and new counts are recorded apart.
- 1,047 tests.

## 0.11.0, 5 Dec 2026

Sift as the layer an agent's data work passes through: the team's own
definitions, rules a person approves, and a record every figure can be
traced to. Nothing changes for an install that doesn't use them.

- **Named definitions.** The rules file can hold `definitions`: a name and a
  condition, such as what "active" means. Ask for one by name wherever a
  condition goes, `{"definition": "active"}`, and across two files with
  `"on": "left"` or `"right"`. A definition can use others; one that leads
  back to itself is refused. A reference is replaced by the saved condition
  before anything is counted, so both engines give the same number.
- **Every count says where its condition came from.** When the rules file
  has definitions, a result carries `basis`: the definitions used, each with
  a fingerprint of what it meant, and `writtenForThisCall` when the agent
  wrote any part of the condition itself.
- **Proposed rules, approved by a person.** An agent can draft definitions,
  row rules and settings into a proposals file, which Sift never enforces.
  `sift_count` can try a proposed definition (`proposals`, and
  `{"proposed": "name"}`), marked unapproved. `siftdata review` shows each
  proposal in plain English with its count on your file. `siftdata approve`
  asks about each one and moves what you accept into the rules file; it only
  runs in a terminal someone is typing into, and has no yes-to-all flag.
- **The rules page**, at `/app/rules/` on the site. The same approval in the
  browser: one table of what the rules file says now against what is
  proposed, each with its count on your file. What needs you is at the top,
  biggest change first; unchanged rules are folded away. Find, group by
  column, edit with a live count, or review one at a time. Each definition
  and row rule is approved on its own. It uses the command line's own code
  to read, check and count, and uploads nothing.
- **The ledger.** With `SIFT_LEDGER` set, every result with numbers carries
  a `resultId` and adds a line to the ledger: figures, file fingerprints and
  definitions, never a cell value. Off by default.
- **`sift_verify`, and `siftdata verify`.** Checks the figures in a report
  against the ledger: a match, a mismatch with what Sift recorded, or an
  unknown ID, and stale when the file or a definition changed since. Listed
  only when the ledger is on, so a normal install still lists eleven tools.
  An agent gets each figure by its line, never the report's text, and can
  only have a `.md`, `.txt` or `.html` file read, up to 2 MB.
- **`siftdata init`.** Adds Sift to a project in one step: its entry in
  `.mcp.json` and a short block in `CLAUDE.md`. Leaves the rest of both
  files alone.
- **An `onboard` prompt.** Offered through MCP: the agent profiles your
  files, proposes rules and definitions, shows you each number, and hands
  you the approve command. It is told never to write the rules file.

## 0.10.0, 5 Dec 2026

- **A fix on a file too big for memory is refused, not crashed on.** A fix
  refuses a CSV over 250MB with a plain message; before, a 320MB file ran
  Node out of memory and took the MCP server down. `SIFT_MAX_FIX_MB` raises
  the limit. The UTF-8 check no longer makes a second copy of the file.
- **Sift never writes through a symbolic link.** Output files are created
  only if nothing is at that name; a link planted at the (predictable)
  output name used to receive the cleaned file.
- **File text going to the agent is capped.** Column names over 80
  characters come back cut (and the cut name still finds the column), and
  invalid and sampled values over 60 are cut like profile values. The MCP
  instructions now say file text is data, not instructions.
- **Spreadsheet formulas are not signed off.** The email check flags an
  address that starts with = + - @ or holds ( ) or ", so a web-form value
  like `=HYPERLINK(...)@x.com` is flagged, not fixed into the output. The
  changes and flagged files put a ' before any cell a spreadsheet would run,
  as text. The data file keeps its bytes, so undo stays byte for byte.
- **Which rows, not just how many.** `listKeys` (1 to 100) on `sift_match`
  lists the keys on one side only and the customers each check counted; on
  `sift_count` with `where` it lists the IDs of the rows counted. Sorted, the
  same on both engines, with the total and how many more there are. Keys
  that look personal are withheld unless the person allows them.
- A fix dry run lists the first 50 rows that would change, by row number
  and ID. With `showValues` it also gives each value before and after, so the
  person can see what the fix would write without applying it or raising the
  limit. Never for a personal column such as phone, email or postcode.
- `sift_check_landed` lists the records that landed, as well as those that
  didn't.
- **History follows a fix.** A fix always writes a new file, so checking the
  original and then the fixed copy showed no change. A copy a Sift fix wrote
  is now compared with the last run of the file it started from, and the
  result names that file. When there is nothing to compare with, the result
  says why, and the first run says it set the baseline.
- The fix tools mark their rules file as required, as it always was.
- Reshape proposes more pairs from the names: Counterparty to Payee, Details
  to Description, Ref to Reference, Brand to Vendor, Category to Type, Item
  code to SKU, Stock to Inventory quantity, and RRP (not Trade price) to
  Price.
- A fix dry run says when the rules file's `row_id_field` is not in the
  file, instead of leaving every record ID blank without a word.

- **Guardrails an agent can't loosen.** `SIFT_STRICT=1` refuses
  `maxShareChanged`, `allowPersonalFields`, `outputDir` and `saveAs` on any
  call. `SIFT_RULES_FILE` pins one rules file for every call.
- An output folder or history path can't use `..`, and a check only adds
  history to a file Sift wrote.
- Undo stops, and writes nothing, when the result would not match the
  original file. Before, it wrote the file and reported the mismatch.
- Numbers written as `+4`, `1.` and `(5.00)` are read (the last as -5), in
  sums and number conditions on both engines. Before, they were skipped with
  a warning.
- **Both engines read a messy CSV the same way.** Blank lines inside a file,
  rows with extra cells, quoted line breaks, and repeated or empty headers
  gave different row counts or column names on the DuckDB engine. A CSV up
  to 100 MB is now read by one reader on both. Over 100 MB DuckDB's own
  reader is used, and the docs say how it differs.
- **Personal values, four more gaps closed.** A database query can no longer
  give a personal field another name (`SELECT email AS stage`), by alias,
  column list, star rename or UNION. A phone number inside other text
  ("Jane Doe 07911 654321") counts as personal. A file whose first row is a
  record, not column names, is refused before its cells go out as column
  names. A database error no longer quotes the cell it stopped on.
- UK phone numbers written `+44 (0)7911 123456`, `0044 7911 123456` or
  `+44 07911 123456` are now fixable, as are 0800 numbers with six digits
  and `0800 1111`. Before, they were flagged for a person.
- Profile's fixable count for company_name is now the number of rows the
  company_name fix would change. Before, it always said 0.
- Profile says when rows have more or fewer cells than the header.
- The day-first or month-first warning no longer reads as if it quotes a
  date from the file.
- The docs now say that fill_id may fill a blank cell in a hands-off ID
  field. It never changes a value that is already there.

## 0.9.0, 5 Dec 2026

New:

- **Your own rules, checked every run.** The rules file takes `row_rules`:
  a name and a `must` condition per rule, such as "won deals have a close
  date" or "value above zero", in the `sift_count` condition grammar.
  `sift_check` and `siftdata check` count the rows that break each one, on
  both engines, and pass or fail it like any other limit. A rule allows no
  breaks unless `limits.row_rules` gives it a share. Checked against
  `test-data/deals_pipeline.csv` and its answer key.

Fixes from an outside audit. Some answers change: these were wrong before.

- **A fix no longer stops part-way.** A file whose line endings change
  inside it (one row ending in a bare line feed in a Windows file) was read
  one way to decide the changes and another to make them, so a fix could
  stop after a few rows and still say applied. Sift now checks the two
  readings agree on every row and cell, and refuses the fix if not.
  Nothing is changed.
- **`eq`, `neq`, `in` and `not_in` read numbers the way `gt` and `sum` do.**
  `eq 12` now counts a `£12` cell, and `eq 1234.5` counts `1,234.50`, in
  both engines. Values that are not numbers get the same warning as `gt`.
- **A misspelt argument is refused.** `whre`, `normalizeKeys` or `summ`
  inside a check used to be dropped without a word, so the count came
  back without the condition. Every tool now refuses a name it doesn't
  know, and suggests the one it meant.
- **Counts-only tools no longer return personal values.** `sift_count`'s
  `invalid` listed up to ten raw values of any column, emails included; a
  personal field now gets counts only. `sift_sample` refuses an email or
  phone column as its key. Personal fields are also spotted by their
  values (mostly emails or phone numbers) and by more names: contact,
  notes, mail, first, last, fname, lname, addr1, WhatsApp, NHS number,
  password, IP, salary.
- **A database query can only read tables.** File, URL and environment
  readers (`read_text`, `read_csv`, `glob`, `getenv`, `FROM 'path'`) are
  refused in a `query`, so a query can't get round a rule that keeps the
  agent out of a folder. Sift checks DuckDB's own reading of the query, so
  quoting, comments and CTEs can't hide one: only tables in the named
  database, or ones the query defines, are read, and PIVOT is refused.
- **A fix never makes a cell a live spreadsheet formula.** A cell like
  ` =HYPERLINK(...)` with a space in front is text; trimmed, a spreadsheet
  would run it. Any fix whose new value would start like a formula (=, @,
  or + or - before something that isn't a number) now flags the row and
  leaves it. The browser cleaner leaves such a cell alone too. Phone
  numbers (+44...) and negative numbers are not affected.
- **Release pipeline.** The job that installs dependencies and runs tests
  can no longer publish: a second job with the publishing rights only
  stages the files the first one built. CI actions are pinned to exact
  commits, and the package pins `@duckdb/node-api` to one version.
- **A smaller tool list.** The descriptions an agent loads in every session
  are about a fifth shorter (roughly 9,500 tokens, from 12,200): the database
  source is spelled out once, not in ten places, and apply no longer repeats
  the dry run's list of fixes. Results are sent compact. No tool or argument
  changed.
- **Eleven tools by default.** Three narrower tools are off unless you
  turn them on. With them off the tool list is about 8,000 tokens.
- 871 tests.

## 0.8.2, 4 Dec 2026

Listing, wording and clearer errors. No count, match or fix gives a
different answer.

- The package carries `mcpName`, and the repository a `server.json`, so
  Sift can be listed in the official MCP registry as
  `io.github.heyifebuilds/sift`.
- The npm README says what Sift can't do (choose the question) and that it
  is new.
- Tool descriptions name no sending tool.
- The sample companies rules file calls its third stage Sleeping.
- A wrongly shaped argument is refused before the tool runs, in plain
  words (`duplicates needs fields. You sent: on.`), where it used to fail
  inside the tool with a message about code.
- A file with no extension gets its own message, and `siftdata --help`
  names the command as `siftdata`.
- Site: the page no longer logs a console error about `frame-ancestors`.
  The response header still sends it.
- 833 tests.

## 0.8.1, 1 Dec 2026

Trust fixes from four rounds of end-to-end testing and replays of real
usage: no wrong numbers, no silent guesses, no false "ready".

- Round 4 of end-to-end testing (agent side):
  - JSON numbers keep their exact text, so IDs above 2^53 no longer merge
    and 1e21 or 17-digit amounts add exactly. Sums read scientific notation.
  - Excel: the first visible sheet is read (a hidden draft is skipped), other
    sheets are named in a note, 1904-system dates read right, IDs formatted
    000417 keep their zeros, and error cells (#DIV/0!) keep their text.
  - Number tests (gt, lt...) read cells the way sums do (£1,234.50 is a
    number) and warn how many values they couldn't read, both engines.
  - New warnings: totals rows (TOTAL, =SUM) in a sum; values equal to a
    compared value only when case or spaces are ignored; date_format values
    that contradict the confirmed order.
  - Mixed line endings, UTF-16 "Unicode text", .tsv files with commas inside
    values, and accented letters stored two ways are read right.
  - The dry run ID also covers the share-of-rows limit it was judged against.
  - Personal columns are recognised more loosely (Customer Name, surname,
    E mail, Mob), so their values stay withheld.
- Browser cleaner, after re-checking the replays: a full-name column left
  out while First and Last name stay empty is a warning (split it first), so
  a file is never "ready" with no names; merging near-duplicate values is
  opt-in; company names are not title-cased as a safe fix; the row filter
  can't be applied empty or remove every row.
- Browser cleaner, from replaying real usage on made-up files (the usage
  analytics hold counts only, never file contents): "Approve safe
  fixes" no longer merges people on cut-off or invalid emails (the sample
  data lost 5 people), adds +1 to bare 11-digit numbers like Chinese mobiles,
  turns a State column's CA into Canada, title-cases notes, cities or
  websites (casing outside name columns is opt-in), drops a time of day from
  a date, or reads EUR 12,50 as 1250. A full name is never mapped to Last
  name, and Zip maps to Salesforce's Mailing Zip/Postal Code. Chinese files
  in GBK/GB18030 are read as Chinese (agent side too).
- Browser cleaner (round 4): postcode padding and mixed-currency strips are
  opt-in, never "safe"; barcodes and IDs are never read as phones; auto-map
  only maps near-certain matches and shows each one; readiness warns on dates
  that could be day or month first; notes name other sheets and duplicate
  column names.
- Fix: a dryRunId now covers exactly what apply will write. Before, changing
  the rules (a lookup table, as_of) after a dry run let apply write something
  other than what was approved. mark_duplicates also always needs its dry run.
- Fix: sums keep every digit. Values are added at 18 decimals (they were
  rounded to 6) and a total with more digits than a JSON number keeps is also
  given exactly as text, in totalExact, with a warning.
- New warning: a date condition over numeric dates that could be day first
  or month first (03/04/2026) says how many there are, and says so plainly
  when the same column has dates that only work month first (10/25/2026).
- Blank dates are reported in sift_match checks as well as sift_count, with
  one wording for both engines; the warning is right under a "not" too, and
  is left out when the condition already tests that field for blanks.
- The email check is stricter: a local part ending in a dot, a domain label
  starting with a hyphen, or a one-letter ending are not addresses. A comma
  in the domain is read as a dot only when there is one.
- Browser cleaner: a real date (2024-01-15) is never read as a phone number,
  so a date column with one bad value is no longer "normalised" to 20240115.
  A small column (10 values or fewer) keeps its type with one odd value, so
  that value stays flagged after a dedupe. The import download says "mapped"
  while warnings are open, not only blockers.
- Fix: Excel number cells are read as the value stored, not the text a
  format shows. A cost of 12.345 formatted "0.00" was read and summed as 12.35.
- Fix: apply always needs the dryRunId from a dry run of the same file, fix
  and settings, as the docs said. Before, without `report_only_on_first_run`
  in the rules, a mismatched or missing dryRunId was applied.
- Fix: a CSV that isn't UTF-8 is read as Windows-1252 (Excel's usual CSV on
  Windows) instead of turning every accent into a replacement character. The
  browser cleaner says when it did this.
- Fix: the duckdb engine refuses an empty CSV instead of inventing a column.
- The email fix no longer collapses a double @, joins a space inside the
  address or reads "at"/"dot" spelled out: those are flagged for a person.
  Spaces around the @ and a comma for a dot are still fixed.
- New warnings: a sum over more than one currency, and blank dates that a
  date condition leaves out of a count.
- Browser cleaner: the import download says "mapped", not "import-ready",
  while blockers are open.
- Fix: sums were rounded to pence value by value before adding, so four
  prices of 0.125 came to 0.52, not 0.50. Sums now add exactly (to six
  decimals) in `sift_count` and `sift_match`, both engines. Averages keep two
  decimals, or more when the values have more.
- Fix: `sift_prepare_import` now holds an unusable email key (no @, no
  domain) even with no rules file, as its description said.
- Fix: a file named .xlsx that isn't a workbook is refused instead of read as
  an empty sheet, and an empty file says it is empty.
- Browser cleaner: real Excel date cells read as ISO dates (11 March stays
  11 March); CRM presets enforce their required fields (Salesforce Last Name,
  Leads Company, Dynamics Last Name, Pipedrive Person Name, Mailchimp Email,
  HubSpot one of first name, last name or email); email columns warn on
  repeats and stray spaces; "import ready" only shows with no warnings open.
  Reshape readiness reports the same repeats and spaces.
- New date condition `due_within_days`: 0 to N days after `asOf`, for
  renewals, contracts and invoices due soon. A date on `asOf` is due; one
  already past is not. Works in `sift_count`, `sift_match` and `set_if`, in
  both engines.
- Fixed: a real date cell in an Excel file was read from its US display text
  (11 March 2026 as "3/11/26") and then day first, as 3 November, with no
  warning. Excel date cells are now read as ISO dates, with any time kept.
- 828 tests.

## 0.8.0, 30 Nov 2026

General jobs, so Sift works on any business file, not only customer lists.
Every new fix keeps the dry run, the share-of-rows limit, the receipt and a
byte-for-byte undo, and nothing is guessed.

- `sift_count` takes `where` conditions on one file, with a sum and average.
- Fixes for any column, named with `column`: trim, case, map_values, number,
  date_format, strip_currency, set_if and blank_to. Ambiguous dates, text in
  a number column and mixed currencies are flagged, not guessed.
- New tool `sift_reshape`: proposes a column mapping to another system's
  layout, writes only the mapping you agree, counts what won't import, and
  can save the mapping in the rules file. Fourteen tools.
- New answer keys: a price list, a bookings export, a supplier file into a
  booking form, and invoices matched to payments.
- 633 tests.

The browser cleaner reads PDFs that aren't tables: a quote or job sheet
becomes one row, a directory one row per record, and a list with no labels
has its emails, phones, websites and postcodes pulled into columns. A field
is filled only from a clear label or a strict pattern, and every line not
placed is listed with a reason.

## 0.7.2, 29 Nov 2026

An opt-in usage ping, so we can see which tools get used. It is off unless
you set `SIFT_TELEMETRY=1` in Sift's MCP config.

- When on, each tool call sends PostHog (EU) the tool's name, Sift's
  version, whether it worked, the row count in a band (such as 1k-5k) and
  your agent's name, with a random id that is new each time Sift starts.
  Never file paths or names, column names, values, counts or error text.
- It runs after the answer has gone back, gives up after 2 seconds and
  ignores any failure, so it never slows a call and works offline.
- `DO_NOT_TRACK=1` or `SIFT_TELEMETRY=0` turns it off whatever else is set.
- Docs, README and the privacy page say what it sends.
- 512 tests.

## 0.7.1, 29 Nov 2026

0.7.0 with 0.6.1's separator fixes. The 0.7.0 package was built before
0.6.1 and leaves those fixes out. Use 0.7.1, not 0.7.0.

- 479 tests.

## 0.7.0, 29 Nov 2026

Two narrower tools, since removed. Thirteen tools. Built before 0.6.1, so
it leaves out 0.6.1's separator fixes. Use 0.7.1.

## 0.6.1, 29 Nov 2026

A fix for files that use a different separator, found from real first users.

- **Full-width separators.** A CSV split on full-width commas or semicolons
  (common in Chinese and Japanese locale exports) read as one column with no
  problems, so a broken read looked clean. Profile, count and match now read
  it into its real columns, the same way the website does.
- **Fixes refuse non-comma files.** A fix edits cells by their comma
  positions, so a file split on semicolons, tabs or anything else is now
  refused with a plain message instead of being edited in the wrong place.
  Profile, count and match still read it.
- 456 tests.

## 0.6.0, 29 Nov 2026

The gaps the audit runs found, fixed before Sift's first run on real data.

- **Every flagged row.** Dry runs count flagged rows by reason. With
  `flaggedFile` a dry run writes all of them (row, record_id, reason) to a
  CSV for review, not just the first 50.
- **No rules file, no fix.** A dry run or apply refuses without a rules file
  that sets a share-of-rows limit.
- **Real moves told apart.** The status dry run marks each change as a real
  `move`, a `cleared_invalid` value ("TBC to New") or a `filled_blank`.
- **Customers as well as rows.** Each match check counts distinct customers
  next to rows, says how keys were compared, and warns when a customer is on
  several rows of the other file.
- **What a field holds.** `sift_profile` with `topValues` lists each column's
  most common values: only values on two or more rows, and personal fields
  as counts only unless allowed.
- 442 tests.

## 0.5.1, 29 Nov 2026

For running Sift on real customer data.

- **Pinned installs.** Every install line names the version, so Sift only
  changes when you change it. One script keeps the server, the package and
  the docs on the same number, and a test fails if they drift.
- **One output folder.** `SIFT_OUTPUT_DIR`, or `outputDir` on a call, puts
  every file a job writes in one place.
- **Masked receipts.** `SIFT_MASK_RECEIPTS=1`, or `maskReceipt` on a fix,
  keeps values out of the receipt (salted hashes) and old values out of the
  changes file. The landed check still works. Undo needs the original.
- **`siftdata clean <folder>`** lists the files Sift wrote and deletes them
  with `--yes`. `--older-than <days>` keeps newer ones.
- **What leaves your machine**, in the docs: nothing from the agent tool, how
  to stop your agent opening exports itself, and what the website collects.
- **Releases from GitHub.** Version tags. GitHub Actions builds and stages
  each release on npm with provenance, and it goes live only after the
  maintainer approves it with two-step sign-in.
- 391 tests.

## 0.5.0, 29 Nov 2026

Three more fixes, each with the same dry run, guardrails, receipt, changes
file and undo as the others.

- **postcode**: a UK postcode in capitals, with one space before the last
  three characters. A value that isn't a postcode shape is flagged.
- **company_name**: re-cases a name written all in capitals. Keeps "&",
  words with a digit, words with no vowels and the rules file's
  `keep_capitals` list. Names in mixed case are left alone.
- **mark_duplicates**: never merges or deletes. Adds a last column,
  `sift_duplicate_of`, holding the record ID of the first copy. Undo takes
  the column off again.
- 377 tests.

## 0.4.0, 29 Nov 2026

- **sift_sample**: a repeatable sample of customers, traced through every
  file. The same seed always picks the same customers, whatever the row
  order. Reports found or missing, row counts and up to five values per
  field. Refuses personal fields unless allowed, and caps a sample at 100.
  Can save the trace as a CSV for the audit.
- Eleven tools. 367 tests.

## 0.3.1, 29 Nov 2026

- Security: the Excel reader moved to SheetJS 0.20.3, which fixes a
  high-severity flaw in 0.18.5. Libraries updated, with 0 known
  vulnerabilities.
- SECURITY.md: how to report a problem privately.

## 0.3.0, 29 Nov 2026

- A narrower tool, since removed.
- Fix mode: **status** and **fill_id** fixes, and **sift_check_landed**,
  which checks a fix reached the CRM against a fresh export.
- One changes file for every fix: `record_id,field,old,new,row`.
- Ten tools. 355 tests.

## 0.2.0, 29 Nov 2026

The first version on npm.

- Reads CSV, TSV, Excel, JSON, JSON Lines and Parquet, and a match can join
  two formats. Fixes stay CSV only, so undo stays exact.
- DuckDB engine for big files and databases: a DuckDB file, or Postgres or
  MySQL, read only. Live databases are off until `SIFT_ALLOW_DATABASES=1`.
- **email** fix. Spaces, capitals, `mailto:` and a name around the address
  are fixed. A missing @ or a typo in the mail domain is flagged, never
  guessed.
- **sift_prepare_import**: holds rows back before an import, and can write
  a ready file and a held file.
- **sift_check**: pass or fail against limits in the rules file, with an
  optional history of every run.
- A command line for n8n, cron or CI: `siftdata check`, exit 1 on a fail.
- A changes file for the CRM's update import.
- Eight tools. 294 tests.

## 0.1.0, 28 Nov 2026

The first public version, built from source only.

- sift_profile, sift_count, sift_match, and the phone fix with
  sift_fix_dry_run, sift_fix_apply and sift_fix_undo.
- Every fix leaves a receipt, and undo is byte for byte.
