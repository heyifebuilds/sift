# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's
private reporting: the **Security** tab of this repository, then **Report a
vulnerability**. You will get a reply within a week.

Include what you found, how to reproduce it, and what it could let someone do.
Please give a reasonable time to fix it before you make it public.

## What Sift promises, and how it keeps them

- **Your data stays on your machine.** Sift reads files from disk and runs
  locally. It makes no AI calls and sends no data anywhere. The exceptions
  are a live Postgres or MySQL source, which is off until the person running
  Sift sets `SIFT_ALLOW_DATABASES=1`, and the usage ping below.
- **Only the tools you need.** The three lifecycle tools are off until the
  person running Sift sets `SIFT_LIFECYCLE_TOOLS=1`, and `sift_verify` is
  listed only when the ledger is on.
- **Databases are read-only.** They are attached read-only, and a query must be
  a single SELECT. Connection strings come from environment variables, never
  from chat, and are kept out of error messages.
- **The agent sees counts, not rows.** Tools return counts, row IDs and file
  paths. Four things can return values from cells. When a value is not on an
  allowed list (a status such as "TBC"), up to ten such values are shown, so
  the agent can say what is wrong. `topValues` on a profile lists a column's
  common values. `sift_sample`, which traces a few customers, shows up to
  five values for each field named, for those customers only. A dry run with
  `showValues` shows the value before and after on the first changed rows.
  Fields Sift recognises as personal, by column name (email, phone, names),
  are left out unless they are allowed.
- **Fixes never overwrite.** Every fix writes a new file, a receipt and a
  changes file next to the input (or in `SIFT_OUTPUT_DIR`), never over it,
  and undo is checked byte for byte. A fix writes only new regular files: it
  refuses to write through a symbolic link. The files Sift does rewrite are
  its own: the rules and proposals files when you approve or save a mapping,
  and the ledger and history files, which it adds lines to.
- **No spreadsheet formulas signed off.** A fix never turns a cell into a
  formula, and an "email" that starts with = + - @ or holds ( ) or " is
  flagged, not fixed. The files Sift writes for you (changes and flagged
  rows) put a ' before any cell a spreadsheet would run. Your data file
  keeps its bytes, so undo stays exact.
- **Big files are refused, not crashed on.** A fix loads the whole CSV into
  memory, so it refuses files over 250MB (`SIFT_MAX_FIX_MB` raises it).
- **File text is capped.** Column names over 80 characters and values over
  60 come back cut, so a file can't hand your agent a paragraph of
  instructions in a header or a cell.
- **Telemetry is opt-in.** The agent tool makes no network calls apart from
  the opt-in database above and a usage ping that is off unless
  `SIFT_TELEMETRY=1` is set. The ping sends the tool's name, Sift's version,
  whether the call worked, a row band and the agent's name to PostHog (EU),
  never anything from files. `DO_NOT_TRACK=1` always turns it off. See
  `src/agent/telemetry.ts`. The website, siftdata.app, has cookieless usage analytics
  that never include file contents.
- **You choose when it changes.** Install lines pin a version. Each release
  is built from this repository by GitHub Actions with npm provenance, so npm
  shows the commit it came from. The workflow can only stage a version; it
  goes live when the maintainer approves it with two-step sign-in. And
  [CHANGELOG.md](CHANGELOG.md) says what changed.

## What to keep safe yourself

- Receipts, changes files and held files contain real values from your data.
  Treat them like the data. Keep them in one folder (`SIFT_OUTPUT_DIR`), leave
  values out of receipts (`SIFT_MASK_RECEIPTS=1`), and clear the folder when a
  job is done (`siftdata clean <folder> --yes`).
- Sift never sends rows to your agent, but the agent's own file tools can open
  an export. In Claude Code, deny `Read` on your exports folder.
- An agent can ask to raise a limit or show personal values. To make that
  your call only, set `SIFT_STRICT=1`, and pin your rules file with
  `SIFT_RULES_FILE`.
- An agent can propose rules and definitions, and Sift gives it no way to
  approve them: `siftdata approve` refuses to run when nobody is at a
  terminal. That stops an agent that only has Sift. An agent that can run any
  command could fake a terminal, and one that can edit files can edit the
  rules file directly. Keep the rules file in version control, and outside
  the agent's working folder if you can.
- The ledger (`SIFT_LEDGER`) holds figures, file paths, file fingerprints and
  the names of your definitions and checks. It never holds a value from a
  cell, but the paths and names may still be private. It is a plain file, not
  a signed one: anything that can write to it can add a line. It catches a
  wrong or made-up figure in a report, not a forged ledger. Keep it where
  your agent's file tools can't write if you need that.
- `siftdata init` keeps settings already on Sift's entry in `.mcp.json` and
  lists them. If it names one you did not add, remove it.
- Pin the version, and read the changelog before you change it.
- For a live database, use a read-only database user. Its connection string
  sits in your MCP config file on your machine.
- Only open spreadsheets you are willing to have parsed. Sift uses SheetJS
  0.20.3, which has no known flaws, but a hostile file is still a hostile file.

## Supported versions

The latest release on npm (`@heyife/siftdata`) gets fixes. Older versions do
not, so when a fix lands, the changelog says so and you move your pin.
