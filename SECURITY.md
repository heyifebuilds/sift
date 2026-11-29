# Security

## Reporting a problem

Please report security problems privately, not in a public issue. Use GitHub's
private reporting: the **Security** tab of this repository, then **Report a
vulnerability**. You will get a reply within a week.

Include what you found, how to reproduce it, and what it could let someone do.
Please give a reasonable time to fix it before you make it public.

## What Sift promises, and how it keeps them

- **Your data stays on your machine.** Sift reads files from disk and runs
  locally. It makes no AI calls and sends nothing anywhere. The one exception
  is a live Postgres or MySQL source, which is off until the person running
  Sift sets `SIFT_ALLOW_DATABASES=1`.
- **Databases are read-only.** They are attached read-only, and a query must be
  a single SELECT. Connection strings come from environment variables, never
  from chat, and are kept out of error messages.
- **The agent sees counts, not rows.** Tools return counts, row IDs and file
  paths. The one exception: when a value is not on an allowed list (a stage
  such as "TBC"), up to ten such values are shown, so the agent can say what
  is wrong. And `sift_sample`, which traces a few customers, shows up to five
  values for each field named, for those customers only, and refuses personal
  fields such as email, phone and names unless they are allowed.
- **Fixes never overwrite.** Every fix writes a new file, a receipt and a
  changes file next to the input (or in `SIFT_OUTPUT_DIR`), never over it,
  and undo is checked byte for byte.
- **No telemetry.** The agent tool has no network code apart from the opt-in
  database above. The website, siftdata.app, has cookieless usage analytics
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
- Pin the version, and read the changelog before you change it.
- For a live database, use a read-only database user. Its connection string
  sits in your MCP config file on your machine.
- Only open spreadsheets you are willing to have parsed. Sift uses SheetJS
  0.20.3, which has no known flaws, but a hostile file is still a hostile file.

## Supported versions

The latest release on npm (`@heyife/siftdata`) gets fixes. Older versions do
not, so when a fix lands, the changelog says so and you move your pin.
