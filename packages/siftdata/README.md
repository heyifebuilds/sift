# @heyife/siftdata

CI for agent data. Sift checks the data work an AI agent does: what it reads
through its connectors, what it is about to write, and the figures it
reports, against rules and definitions a person approved. It counts and
checks deterministically, gives the model counts and record IDs in place of
rows, and never changes your data. No AI runs inside. Rows an agent reads
through its own connectors still reach the model; Sift saves a copy and
checks it.

Sift makes the answer exact, not the question right: your agent still picks
the columns and the condition. It is new, first released on 28 November 2026
and maintained by one person, so cross-check any number that matters.

Source, docs and answer key: https://github.com/heyifebuilds/sift

## With an agent (MCP)

Add this to `.mcp.json` (Claude Code) or Claude Desktop's config:

```json
{
  "mcpServers": {
    "sift": { "command": "npx", "args": ["-y", "@heyife/siftdata@0.14.0"] }
  }
}
```

In Claude Code, `npx @heyife/siftdata@0.14.0 init --hooks` also sets up the
hook: it saves a connector's exact result for checking as the agent reads
it, and blocks a write that breaks your rules.

## On the command line

```bash
npx @heyife/siftdata@0.14.0 check list.csv --rules rules.json --history runs.jsonl
```

Exit code 0 when every limit in the rules file passes, 1 when one fails, 2 when
Sift could not run. Sample rules files are in `rules/`.

Reads CSV, TSV, Excel, JSON, JSON Lines and Parquet. Big files and read-only
databases go through DuckDB, installed as an optional dependency. Live database
connections are off until `SIFT_ALLOW_DATABASES=1` is set.

Sift sends nothing unless you ask it to. Set `SIFT_TELEMETRY=1` to share
which tools you use (tool name, version, worked or not, a row band, your
agent's name; never anything from your files). See
[what leaves your machine](https://siftdata.app/docs/#privacy).

MIT licence.

The version is pinned, so it only changes when you change it. What changed in each version: [CHANGELOG.md](https://github.com/heyifebuilds/sift/blob/main/CHANGELOG.md).

Follow releases with the [release feed](https://github.com/heyifebuilds/sift/releases.atom). Tell me how you use Sift: [Show and tell](https://github.com/heyifebuilds/sift/discussions/categories/show-and-tell) or [LinkedIn](https://www.linkedin.com/in/michael-ukaegbu/).
