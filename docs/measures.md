# Health measures

`sift_measures` works out a customer base's health measures the same way every
time, from a definitions file and two exports: accounts (with a sign-up date)
and orders (one row per order). See
[measures.sample.json](../measures.sample.json). No AI, no clock: "today" is
the definitions file's `as_of`.

Calendar months. A month is reported only once it is complete, and only the
measures whose window has passed.

| Measure | Definition |
| --- | --- |
| New customers | Accounts whose sign-up date is in the month |
| Active share | Accounts with at least one order in the month, divided by accounts signed up by the month's end |
| Revenue per month | Sum of order value in the month |
| Orders per active customer | Orders in the month divided by accounts that ordered in it |
| Activation rate | Of the month's sign-ups, the share whose first order came within the activation window (30 days in the sample) |
| Time to activation | Median days from sign-up to first order, for the month's sign-ups who activated within the window |
| Repeat rate | Of the accounts that ordered in the month, the share that ordered again the next month |
| Win-back rate | Of the accounts dormant at the start of the month (ordered before, but not in the last 60 days), the share that ordered in the month |

Rates are percentages to one decimal, rounded half up.

With a history file, each run is added to it and never rewritten. Running the
same thing again adds nothing; a past month whose numbers changed is listed;
a new definitions file is refused unless the run allows it, so a change in
how a measure is worked out never looks like a change in the business.

The answer key is in [test-data/ANSWERS.md](../test-data/ANSWERS.md), worked
out separately by `test-data/answer_key_measures.py`.
