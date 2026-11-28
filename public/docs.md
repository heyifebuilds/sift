# Sift for agents

Sift is a tool an AI agent calls to audit and clean customer data safely. The
agent decides what to do. Sift does the counting and the fixing, and proves
what it did.

Built and tested with Claude Code. Other MCP clients should work.

## 1. Install

Needs Node 18 or newer.

```bash
git clone https://github.com/heyifebuilds/sift
cd sift
npm install
npm run agent:build
```

This builds one file, `dist-agent/sift-mcp.mjs`. That file is the server. It
runs on your machine, makes no network calls and no AI calls.

## 2. Connect Claude

**Claude Code.** Add `.mcp.json` to the folder you work in, then open a new
session and approve `sift`:

```json
{
  "mcpServers": {
    "sift": {
      "command": "node",
      "args": ["/path/to/sift/dist-agent/sift-mcp.mjs"]
    }
  }
}
```

**Claude Desktop.** Settings, Developer, Edit Config. Add the same `sift` entry
inside `mcpServers`, then restart Claude.

## 3. Try it on the test files

The repo ships fake files and an answer key. Paste this to Claude, using full
paths:

> Use Sift to match test-data/crm_companies.csv on customer_id to
> test-data/product_accounts.csv on account_id. Tell me matched, CRM only,
> product only and the match rate.

The right answers are 1,010 matched, 41 CRM only, 140 product only, 96.1%. The
rest are in [test-data/ANSWERS.md](https://github.com/heyifebuilds/sift/blob/main/test-data/ANSWERS.md).

## The six tools

| Tool | Gives back | Writes files |
| --- | --- | --- |
| `sift_profile` | Rows, columns, blanks, values not in standard form | No |
| `sift_count` | Duplicates (exact and trimmed/lowercased), blank key fields, values not on an allowed list | No |
| `sift_match` | Matched, left only, right only, match rate, and counts, sums, averages and days between two dates for checks across the join | No |
| `sift_fix_dry_run` | What a fix would change and why rows are flagged, plus a dry run ID | No |
| `sift_fix_apply` | The new file's path and a receipt ID, or why it stopped | A new copy and a receipt |
| `sift_fix_undo` | The restored file's path and whether it matches the original | A restored copy |

Every tool takes file paths, never rows. Results are counts, flagged row IDs,
file paths and receipt IDs.

## The rules file

Sift knows generic moves. What matters to your company goes in a rules file,
one per record type: key fields, allowed values, standard formats, fields Sift
must never touch, guardrails, and the date "today" means for date checks. See
[rules.companies.json](https://github.com/heyifebuilds/sift/blob/main/rules.companies.json).

## Guardrails

- **The first run is report only.** Apply needs the `dryRunId` from a dry run of
  the same file. If the file changed since, apply stops.
- **Share of rows changed.** The sample rules stop any fix that would change
  over 20% of rows. An agent can raise the limit for one job with
  `maxShareChanged`; the rules file is not changed.
- **Never delete rows, never edit hands-off fields, never overwrite the
  input.** Each is checked before anything is written.
- **Undo is exact.** Fixes replace only the changed cells in the original text,
  so undo puts back the original bytes and checks them against the original's
  fingerprint.

## Files Sift writes

Next to the input, for `crm_companies.csv`:

| File | What it is |
| --- | --- |
| `crm_companies.sift-phone-<id>.csv` | The fixed copy |
| `crm_companies.sift-phone-<id>.receipt.json` | Every changed row, old and new value |
| `crm_companies.sift-undo-<id>.csv` | The original, rebuilt by undo |

The receipt holds real values from your file. Treat it like the data.

## Fixes in this version

UK phone numbers to `+44` then 10 digits. More fixes will follow the same
pattern: a dry run, a receipt, an exact undo.
