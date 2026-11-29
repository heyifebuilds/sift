# Sift

The data tool your agent can't fudge.

Sift audits and cleans customer data: CSV, Excel, JSON and Parquet files, and
read-only database tables. It works two ways:

- **With your agent.** A local MCP server with eleven tools. Your agent sends file
  paths; Sift counts, fixes and proves it, and sends back counts, flagged row
  IDs and a receipt ID. The rows never pass through the model.
- **By hand.** A browser app at [siftdata.app/app](https://siftdata.app/app/).
  Drop a CSV, Excel or PDF, approve each fix, download a clean file. Nothing is
  uploaded.

No AI runs inside Sift. The same file always gives the same answer.

## Use it with Claude

Needs Node 18 or newer. Add this to `.mcp.json` (Claude Code) or Claude
Desktop's config:

```json
{
  "mcpServers": {
    "sift": { "command": "npx", "args": ["-y", "@heyife/siftdata@0.5.1"] }
  }
}
```

The package is [@heyife/siftdata](https://www.npmjs.com/package/@heyife/siftdata).
To run from source instead: `npm install`, `npm run agent:build`, and point
`node` at `dist-agent/sift-mcp.mjs`. Full steps: [docs/agents.md](docs/agents.md).

Built and tested with Claude Code. Other MCP clients should work.

The version is pinned, so Sift only changes when you change that number. Read
[CHANGELOG.md](CHANGELOG.md) before you do. What leaves your machine (nothing,
from the agent tool), one output folder, masked receipts and `siftdata clean`
are in [docs/agents.md](docs/agents.md).

## The tools

| Tool | What it gives back | Writes files |
| --- | --- | --- |
| `sift_profile` | Rows, columns, blanks, values not in standard form | No |
| `sift_count` | Duplicates, blank key fields, values not on an allowed list | No |
| `sift_match` | Two files joined, match rate, checks across the join | No |
| `sift_prepare_import` | Rows to hold back before an import, with reasons | Only when asked |
| `sift_check` | Pass or fail against your limits, and what moved since last time | Only a history file |
| `sift_sample` | A repeatable sample of customers, traced through every file | Only when asked |
| `sift_fix_dry_run` | What a fix would change and flag | No |
| `sift_fix_apply` | A new file next to yours, a receipt, and a changes-only file for your CRM | Yes, never over yours |
| `sift_fix_undo` | The original back, checked byte for byte | Yes, a restored copy |
| `sift_check_landed` | After an import, which changes reached the CRM | No |
| `sift_measures` | Monthly health measures: active share, activation, repeat, win-back | Only a history file |

Profile, count and match read every format above. Big files and databases go
through a DuckDB engine that runs the same checks as SQL and gives the same
numbers. Live database connections are off until you turn them on. Fixes are
CSV only, so undo stays exact. Details: [docs/agents.md](docs/agents.md).

The same checks run without an agent, for n8n, cron or CI:

```bash
npx @heyife/siftdata@0.5.1 check list.csv --rules rules.contacts.json --history runs.jsonl
```

Exit code 0 pass, 1 a limit failed, 2 could not run.

## Guardrails

- Never deletes a row. Duplicates are marked, not removed.
- Never edits a field the rules file marks hands-off.
- Never writes over your file.
- Always a dry run first, on the exact file you apply to.
- Stops if a fix would change too many rows, and says why.

What counts as complete, allowed or hands-off lives in a rules file, one per
record type. See [rules.companies.json](rules.companies.json).

## Proof

`test-data/` holds fake files and [ANSWERS.md](test-data/ANSWERS.md), the
numbers Sift must hit. The tests check every one.

```bash
npm test
```

## Run the website

```bash
npm install
npm run dev    # http://localhost:3003
```

## Licence

MIT. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).
Part of [Constellations](https://heyife.io), a library of tools by heyife.

## Security

Report problems privately through the Security tab. What Sift promises and how: [SECURITY.md](SECURITY.md).
