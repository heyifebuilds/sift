# Usage ping for Sift for agents: draft for approval

Status: built and tested, not shipped. `PING_SHIPPED` in `src/agent/telemetry.ts`
is `false`, so nothing is sent, even with `SIFT_TELEMETRY=1`. The live README,
docs and privacy page still say Sift for agents sends nothing, which stays
true until this ships. Nothing below is on the site yet.

## Recommendation: opt-in, not opt-out

- The privacy page, the docs and the README all promise today that Sift for
  agents "sends nothing", with "no telemetry and no network code". People who
  installed on that promise would get a ping on their next `npx` start without
  being asked. Pinned installs are safe, unpinned ones are not.
- It runs next to customer data, often inside a company. A default-on call
  home is the first thing a security review flags, and the reason a team
  blocks a tool.
- An agent starts it through `npx`, so a first-run notice on stderr is never
  seen. Opt-out would be silent, which isn't really a choice.
- npm downloads and GitHub clones already give the volume signal. The ping
  only adds which tools get used, from people who agree to share that.

The cost: few people will turn it on. That's the honest price of the promise.

## What it sends

One event per tool call, `agent_tool_call`, to PostHog EU (project 207869):

| Field | Example | Notes |
| --- | --- | --- |
| tool | `sift_profile` | |
| version | `0.5.1` | |
| ok | `true` | whether the call worked; no error text |
| rows | `1k-5k` | a band, never the number |
| client | `claude-code` | the MCP client's own name, cut to `a-z 0-9 . _ -` |
| distinct_id | random | made fresh each time Sift starts, never saved |

Never: file paths or names, column names, values, counts, error messages,
machine or user names. PostHog keeps no person profile for it and does no
location lookup.

**One thing to decide:** PostHog sees the IP address any request comes from.
Since 2026-11-29 the project keeps IPs (switched back on for the site's geo),
so it would store them for these events too. Either keep the wording below,
which says so, or turn "Discard client IP data" back on in PostHog, which also
drops the site's geo.

## Draft copy

### public/docs.md, "What leaves your machine" (and the line near the top)

Replace the first bullet with:

> - **Sift for agents: nothing, unless you turn on the usage ping.** No
>   network calls apart from a live database you turn on yourself, and the
>   ping below. Your agent gets counts and record IDs, not rows. `sift_sample`
>   is the one tool that returns values, and it refuses personal fields unless
>   you allow them.
> - **The usage ping is off unless you set `SIFT_TELEMETRY=1`.** It tells us
>   which tools get used, so we know what to improve. Each call sends the
>   tool's name, Sift's version, whether it worked, the row count in a band
>   (such as 1k-5k) and your agent's name (such as claude-code). Nothing from
>   your files: no paths, column names or values. It never slows a call and
>   works offline. `DO_NOT_TRACK=1` turns it off whatever else is set.

And near the top: "It makes no network calls either, unless you turn on a live
database connection or the usage ping."

To turn it on, in the MCP config:

```json
"env": { "SIFT_TELEMETRY": "1" }
```

### README.md and packages/siftdata/README.md

> Sift sends nothing unless you ask it to. Set `SIFT_TELEMETRY=1` to share
> which tools you use (tool name, version, worked or not, a row band, your
> agent's name; never anything from your files). See
> [what leaves your machine](https://siftdata.app/docs/#privacy).

### public/privacy/index.html, "Sift for agents"

Lede: "Sift for agents, the version your AI agent runs on your own computer,
sends us nothing unless you turn on its usage ping."

Section paragraph:

> Sift for agents is a program you run on your own computer, started by your
> AI agent (for example Claude Code). It reads files from your disk and writes
> its results there. It sends us nothing unless you turn on its usage ping,
> apart from a connection to your own database if you turn one on, which goes
> straight to that database, read-only.

New bullet:

> - The usage ping is off unless you set `SIFT_TELEMETRY=1`. When on, each
>   tool call sends PostHog (EU) the tool's name, Sift's version, whether it
>   worked, the row count in a band and your agent's name, with a random id
>   that is new each time Sift starts. It never includes your files, their
>   names or anything in them. PostHog sees the network address the request
>   comes from, as any server does. `DO_NOT_TRACK=1` or `SIFT_TELEMETRY=0`
>   turns it off.

Sub-processors: change "None of them is involved in Sift for agents" to "Only
PostHog is involved in Sift for agents, and only if you turn on its usage
ping."

## To ship, once approved

1. Set `PING_SHIPPED = true` in `src/agent/telemetry.ts` and update the first
   test in `src/agent/telemetry.test.ts`.
2. Put the copy above into the four places, and change the privacy page date.
3. Add a CHANGELOG line, bump the version, push the tag.
