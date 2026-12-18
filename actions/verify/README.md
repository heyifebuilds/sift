# Sift verify for GitHub Actions

Needs @heyife/siftdata 0.15.0 or later.

Fail a pull request when a figure in a report doesn't match the Sift ledger
committed with it, or wasn't counted with its approved definition.

When the ledger is on, every Sift result carries a result ID, and a report
tags each figure with it: `534 [sift:r_3f9a2c81d0 term=paying]`. This action
runs `siftdata verify` on each report and fails the job when:

- a tagged figure is not the number the ledger recorded;
- a figure tagged with a term (`term=paying`) was not counted with that
  term's approved definition in the rules file, or was counted with a
  proposed one nobody approved;
- that definition has changed in the rules file since the figure was counted;
- with `as-of`, a figure that tested dates was counted against another day;
- with `require-figures` (on by default), a report has no tagged figure;
- the ledger holds one result ID twice with different figures.

It reads the report, the ledger and the rules file and changes none of them.
Its network use is setting up Node and fetching Sift from npm.

## Set up

1. **Keep the ledger where it can be committed.** `init` puts it in `.sift/`,
   which you keep out of version control (saved results there hold real
   data). Point it somewhere else instead:
   `npx @heyife/siftdata init --ledger sift/ledger.jsonl`, or set
   `SIFT_LEDGER` to that file's full path. Commit it with the reports. If
   several people count, each appends to the same file.
2. **Commit the rules file** that holds the approved definitions.
3. **Add the workflow.** A full one is in
   [examples/github/verify-reports.yml](../../examples/github/verify-reports.yml):
   it checks only the reports a pull request adds or changes, and refuses a
   pull request that rewrites earlier lines of the ledger.

```yaml
- uses: heyifebuilds/sift/actions/verify@v0.15.0
  with:
    reports: reports/q4-board.md
    ledger: sift/ledger.jsonl
    rules: rules.json
```

| Input | What it is | Default |
| --- | --- | --- |
| `reports` | Report files (`.md`, `.txt`, `.html`), one path or glob per line | required |
| `ledger` | The ledger file, committed with the reports | required |
| `rules` | The rules file with the approved definitions, as it is in this checkout. Needed whenever the results used a rules file | none |
| `as-of` | The day the reports are for, YYYY-MM-DD | none |
| `data-here` | `true` only when CI has the data at the same absolute paths it was counted at | `false` |
| `require-figures` | Fail a report with no tagged figure | `true` |
| `version` | The `@heyife/siftdata` version to run | the version this action ships with |

Output `result` is `pass` or `fail`. Each report gets a line in the job
summary, and a failed one an error annotation on the file.

## What it can't do

- **It trusts the ledger in the commit.** It checks a report against the
  ledger beside it. It can't prove a line came from Sift: someone who can
  edit the ledger can add a line that fits their report. An ID given two
  sets of figures fails, and the example workflow refuses a rewrite of
  earlier lines, but a new line is only as good as the review of it. Protect
  the ledger and the rules file with CODEOWNERS, and read ledger changes in
  review.
- **It doesn't see the data.** The ledger records absolute paths on the
  machine that counted, which CI doesn't have, so a missing data file is not
  a failure. A change to the data itself is not caught in CI; it is caught by
  `siftdata verify` on the machine that has the data.
- **Old reports go stale.** A report is true of the rules file it was counted
  with. Check the reports a pull request changes, not every report ever
  written, or any new definition fails them all.
- **It checks tagged figures only.** Numbers without a tag are noted in the
  log, not failed. Whether the sentence around a figure says the right thing
  is still for a person to read.
