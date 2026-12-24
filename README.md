# Sift

CI for agent data.

Agents now do most of their data work through connectors: they query the
warehouse, update the CRM and write the report. Sift checks that work against
rules and definitions a person approved.

- **It checks what the agent reads.** In Claude Code, a hook saves a
  connector's exact result to a local file as the agent reads it, and checks
  it against your rules. No export, and no row retyped by the model.
- **It gates what the agent writes.** Before a write goes out, the hook blocks
  a change that touches a field nobody may change, goes over the record
  limit, or breaks one of your rules. After any change, `sift_review_change`
  compares before with after.
- **It traces what the agent reports.** Your definitions are held in one
  place, each figure carries a result ID, and `sift_verify` checks a report's
  numbers against what Sift recorded.

Sift is a local MCP server with ten tools and a hook for Claude Code (and, from 0.15.0, Codex). It checks
and never changes your data. It connects to nothing: no CRM, no warehouse, no
credentials.

No AI runs inside Sift. The same file always gives the same answer.

Sift makes the answer exact, not the question right: your agent still picks
the columns and the condition. And it is new, first released on 28 November
2026 and maintained by one person, so cross-check any number that matters.
[When to use it, and when a script will do](docs/agents.md#when-to-use-sift-and-when-not).

## Use it with Claude

Needs Node 18 or newer. Add this to `.mcp.json` (Claude Code) or Claude
Desktop's config:

```json
{
  "mcpServers": {
    "sift": { "command": "npx", "args": ["-y", "@heyife/siftdata@0.16.0"] }
  }
}
```

The package is [@heyife/siftdata](https://www.npmjs.com/package/@heyife/siftdata).
To run from source instead: `npm install`, `npm run agent:build`, and point
`node` at `dist-agent/sift-mcp.mjs`. Full steps: [docs/agents.md](docs/agents.md).

Built and tested with Claude Code. Other MCP clients should work.

The version is pinned, so Sift only changes when you change that number. Read
[CHANGELOG.md](CHANGELOG.md) before you do. What leaves your machine (nothing
from the agent tool, unless you turn on its usage ping), one output folder and `siftdata clean`
are in [docs/agents.md](docs/agents.md).

Sift sends nothing unless you ask it to. Set `SIFT_TELEMETRY=1` to share
which tools you use (tool name, version, worked or not, a row band, your
agent's name, a random ID per run; never anything from your files). See
[what leaves your machine](https://siftdata.app/docs/#privacy).

## The tools

<!-- docs.md:tools -->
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
<!-- /docs.md:tools -->

Most work uses profile, count, match, check and review change. `sift_verify`
is listed only when the ledger is on. `siftdata init` turns it on, so a set-up
from init lists all ten; with `--no-ledger` the list stops at nine.

**Your own definitions.** Your definitions are already written down, in a
glossary, saved dashboard questions and scripts. Your agent collects them,
Sift counts the versions that disagree, and you approve one. From then on the
agent asks for it by name, or runs its approved query word for word, and is
told when a figure came any other way. An agent can propose rules; only you
approve them, in your terminal. With the ledger on, every number carries a result ID, and `sift_verify` checks a
report's figures against what Sift recorded.
[How it works](docs/agents.md#your-own-definitions).

Set a project up in one step: `npx @heyife/siftdata@0.16.0 init --hooks`.
The hook needs Claude Code; the tools work in any MCP client.
[How the hook works](docs/agents.md#sift-alongside-your-agent-the-hook).

Profile, count and match read every format above. Big files and databases go
through a DuckDB engine that runs the same checks as SQL and gives the same
numbers. Live database connections are off until you turn them on. Details: [docs/agents.md](docs/agents.md).

The same checks run without an agent, for n8n, cron or CI:

```bash
npx @heyife/siftdata@0.16.0 check list.csv --rules rules.contacts.json --history runs.jsonl
```

Exit code 0 pass, 1 a limit failed, 2 could not run.

## What Sift never does

- Never changes, fixes or deletes your data. It reads, checks and reports.
- Never writes over a file of yours, except the rules file when you approve a
  definition. What it makes are new files. Otherwise it rewrites only its own
  files: the proposals file, `GLOSSARY.md`, its terms and answers files, and its own
  entries when you run `init`.
- Never connects to your CRM or warehouse, and holds no credentials for one.
- Never passes a check it could not run: a write it can't read is blocked.

What counts as complete, allowed or hands-off lives in a rules file, one per
record type. See [rules.companies.json](rules.companies.json).

Up to version 0.12.1 Sift also fixed data, with a dry run, a receipt and an
undo, and had a browser cleaner. Both were removed in 0.13.0: checking is
what held up in real use. 0.12.1 stays on npm for anyone who wants the fixes.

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

## Editing the docs

`public/docs.md` is the source. `docs/agents.md` and the tools table above are
copied from it, so edit `public/docs.md` and run `npm run docs`. The docs page,
`llms.txt`, this README and `SECURITY.md` are written by hand, and
`src/agent/docs.test.ts` checks them all against the code: every tool,
setting and command must be named, none that doesn't exist, and any tool
count must be right. The version comes from `packages/siftdata/package.json`
and is written in by `npm run npm:pack`.

## Listed on Glama

[![Sift MCP server](https://glama.ai/mcp/servers/heyifebuilds/sift/badges/score.svg)](https://glama.ai/mcp/servers/heyifebuilds/sift)

Sift is in the [Glama MCP directory](https://glama.ai/mcp/servers/heyifebuilds/sift).
There you can browse its tools and see its quality score before you
install it.

## Updates and feedback

- **Follow releases:** Watch, then Custom, then Releases, at the top of this
  page, or the [release feed](https://github.com/heyifebuilds/sift/releases.atom).
- **Tell me how you use it:** a post in [Show and tell](https://github.com/heyifebuilds/sift/discussions/categories/show-and-tell) (public), or
  [a message on LinkedIn](https://www.linkedin.com/in/michael-ukaegbu/) (private). Never paste customer data.
- **The tool list stays short.** The work is on keeping these correct.
  New tools will come from what people ask for.

## Licence

MIT. What changed in each version is in [CHANGELOG.md](CHANGELOG.md).
Built by [heyife](https://github.com/heyifebuilds).

## Security

Report problems privately through the Security tab. What Sift promises and how: [SECURITY.md](SECURITY.md).
