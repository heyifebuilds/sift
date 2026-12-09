# Proof of concept: Sift as a Claude Code hook

Not part of the released package. This tests one idea: Sift tags along with an
agent's MCP calls, so nothing has to be exported by hand and no row passes
through the model on its way to a check.

Claude Code runs a hook around every tool call and hands it the call's exact
input and result. `sift-hook.mjs` uses that in two ways:

- **After a read**, it saves the tool's result to a local file and tells the
  agent where it is. If the config names a rules file for that tool, it runs
  `siftdata check` on the result and reports pass or fail.
- **Before a write**, for a tool the config lists, it checks the change the
  agent is about to send: no `hands_off` field, not more records than the
  limit, and no value that breaks a row rule. A change that fails is blocked,
  with the reason, and nothing is sent.

## Try it

1. Copy `settings.example.json` into your project's `.claude/settings.json`,
   with real paths.
2. Write a `sift-hooks.json` like `demo/sift-hooks.json`: one entry per MCP
   tool you want checked. `match` is the tool's name as Claude Code shows it.
3. For a write, say where the change sits in the tool's input: `records` is
   the list of records, `fields` is the object of new values in each one.

## What has and hasn't been tested

- Tested: the script, against made-up calls piped in as JSON (a read with two
  bad rows, a write to a hands-off field, a write with a value off the allowed
  list, an allowed write, a tool not in the config).
- Confirmed in a live Claude Code session: a PostToolUse hook with the matcher
  `mcp__.*` fires on a connector's tool and receives its exact input and
  result. A connector's tool name has an ID in the middle, so match on the
  end: `mcp__.*__execute_sql`. Project hooks load only when the session
  starts in that project's folder.
- The result arrived as a list holding one text part, with JSON inside
  markers (`<data boundary=...>`). The hook now reads JSON from inside such
  markers, and turns column names with rows of values into named records.
- Confirmed offline with a real connector result replayed into the script:
  the saved file held the rows as named records.
- Only tools named in the config are saved. A tool not listed is left alone.
- Not tested: this script itself firing in a live session, or a write tool.

## Known gaps

- Saved results are real data on disk, in `capture_dir`. Nothing clears them.
- Every write tool needs its own entry, because each shapes its input its own
  way.
- A row rule is only checked when the change sets every field the rule reads.
- It only works where hooks exist: Claude Code, not the chat apps.
