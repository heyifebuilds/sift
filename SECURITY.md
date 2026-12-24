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
- **Only the tools you need.** `sift_verify` is listed only when the ledger
  is on.
- **Databases are read-only.** They are attached read-only, and a query must be
  a single SELECT. Connection strings come from environment variables, never
  from chat, and are kept out of error messages.
- **The agent sees counts, not rows.** Tools return counts, row IDs and file
  paths. Three things can return values from cells. When a value is not on an
  allowed list (a status such as "TBC"), up to ten such values are shown, so
  the agent can say what is wrong. `topValues` on a profile lists a column's
  common values. `sift_sample`, which traces a few customers, shows up to
  five values for each field named, for those customers only.
  Fields Sift recognises as personal, by column name (email, phone, names),
  are left out unless they are allowed.
- **Sift never changes your data.** No tool edits, fixes or deletes a row.
  What Sift makes (a ready and a held file before an import, a sample, a
  saved result) are new files, next to the input or in `SIFT_OUTPUT_DIR`,
  never over a file and never through a symbolic link. The files Sift does
  rewrite are the rules file (yours) when you approve a definition, and its
  own files: the proposals file when a term is proposed or approved,
  `GLOSSARY.md` on approval, its terms and answers files, and, when you run
  `init`, its own entry in `.mcp.json`, its block in `CLAUDE.md`, its lines in
  `.gitignore` and its hook in `.claude/settings.json`, keeping everything else in them. The ledger,
  history and log files are only added to.
- **The hook touches only the tools you list.** It never calls a tool itself,
  holds no credentials and makes no network call. A result it saves is
  readable only by you and deleted after 24 hours (`keep_hours`). A write it
  can't read, or a rules file that won't load, blocks the call: a check that
  could not run is not a pass. Its logs hold counts, field names, record IDs
  and query fingerprints, never a value or a query's text.
- **The hook is a check, not a lock.** An agent that can edit the hooks file
  or `.claude/settings.json` can turn it off. Keep both in version control.
- **No spreadsheet formulas.** The files Sift writes for you put a ' before
  any cell a spreadsheet would run.
- **Big files are refused, not crashed on.** Preparing an import loads the
  whole CSV into memory, so it refuses files over 250MB (`SIFT_MAX_FIX_MB`
  raises it).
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

- Ready, held and sample files, and the results the hook saves, contain real
  values from your data. Treat them like the data. Keep them in one folder
  (`SIFT_OUTPUT_DIR`), keep `.sift/captures/` and `.sift/terms.json` out of version control, and clear the
  folder when a job is done (`siftdata clean <folder> --yes`).
- Sift never sends rows to your agent, but the agent's own file tools can open
  an export. In Claude Code, deny `Read` on your exports folder.
- An agent can ask to show personal values or move where Sift writes. To make that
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
