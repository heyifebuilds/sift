# Sift verify for GitHub Actions

Needs @heyife/siftdata 0.15.0 or later.

Fail a pull request when a figure in a report doesn't match what Sift
recorded, or wasn't counted with its approved definition.

When the ledger is on, every Sift result carries a result ID, and a report
tags each figure with it: `534 [sift:r_3f9a2c81d0 term=paying]`. This action
runs `siftdata verify` on each report and fails the job when:

- a tagged figure is not the number Sift recorded;
- a figure tagged with a term (`term=paying`) was not counted with that
  term's approved definition, or was counted with a proposed one nobody
  approved;
- that definition has changed in the rules file since the figure was counted;
- with `as-of`, a figure that tested dates was counted against another day;
- with `require-figures` (on by default), a report has no tagged figure.

It reads the report, the ledger and the rules file. It never changes them,
and it makes no network call except to fetch Sift from npm.

## Use

```yaml
- uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6.1.0
- uses: heyifebuilds/sift/actions/verify@v0.15.0
  with:
    reports: reports/**/*.md
    ledger: sift/ledger.jsonl
    rules: rules.json
```

A full workflow is in
[examples/github/verify-reports.yml](../../examples/github/verify-reports.yml).

| Input | What it is | Default |
| --- | --- | --- |
| `reports` | Report files (`.md`, `.txt`, `.html`), one path or glob per line | required |
| `ledger` | The ledger file, committed with the reports | required |
| `rules` | The rules file with the approved definitions, as it is in this checkout | none |
| `as-of` | The day the reports are for, YYYY-MM-DD | none |
| `data-here` | `true` when the data Sift counted is in the checkout at the paths it recorded | `false` |
| `require-figures` | Fail a report with no tagged figure | `true` |
| `version` | The `@heyife/siftdata` version to run | the version this action ships with |

Output `result` is `pass` or `fail`. Each report gets a line in the job
summary, and a failed one an error annotation on the file.

## What to know

- **The data stays out of CI.** The ledger records where each result was
  counted, on the machine that counted it. In CI those files aren't there,
  so a missing one is not a failure (`--no-data`). The numbers, terms and
  definitions are still checked. With `data-here: true`, a missing or changed
  data file makes its figures stale, and so the job fails.
- **The rules file comes from the checkout.** The ledger records the rules
  file's path on the counting machine; `rules` points the check at the copy
  in the repository instead, so a definition changed in a pull request fails
  the figures counted with the old one.
- **Commit the ledger.** It holds figures, file paths and fingerprints, never
  a value from a cell. The paths name your folders and files, so check you are
  happy for them to be in the repository. Keep the rest of `.sift/` (saved
  results hold real data) out of version control.
- **It checks figures, not prose.** A tagged figure must be the number Sift
  recorded. Whether the sentence around it says the right thing is still for
  a person to read.
