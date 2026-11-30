# Answer key

Sift must hit these numbers every time. All data is fake.

"Today" for every date check is **2026-11-01**.

## crm_companies.csv

| Check | Answer |
| --- | --- |
| Rows | 1,200 |
| Columns | 10 |
| Blank customer_id | 112 |
| Blank owner | 45 |
| Blank stage | 9 |
| Invalid stage (not New, Active, Sleeping or Lost) | 9 |
| Phone not in standard form (+44 then 10 digits) | 275 |
| Phone fixable | 260 |
| Phone too short to fix, flag only | 15 |
| Phone already fine | 925 |
| Postcode not in standard form (capitals, one space) | 140 |
| Company name in all capitals | 80 |
| Duplicate rows, email compared exactly | 27 |
| Duplicate rows, email trimmed and lowercased | 37 |

A duplicate row is a row whose email already appeared on an earlier row. Ten of the 37 only show up once the email is trimmed and lowercased.

## crm_companies.csv matched to product_accounts.csv

Join: `customer_id` to `account_id`.

| Check | Answer |
| --- | --- |
| Product rows | 1,150 |
| Unique customer IDs in the CRM | 1,051 |
| IDs in both files | 1,010 |
| IDs in the CRM only | 41 |
| IDs in the product only | 140 |
| Match rate, share of CRM IDs found in the product | 96.1% |
| Accounts that never ordered | 290 |
| Never ordered and in the CRM | 250 |
| Stage is Active, has a product account, but no order in the last 90 days or ever | 64 |

## crm_companies.csv matched to comms_contacts.csv

Join: `customer_id` to `customer_id`.

| Check | Answer |
| --- | --- |
| Comms rows | 975 |
| Comms customer IDs not in the CRM | 75 |
| Sent to in the last 30 days, CRM stage is Lost | 23 |
| Sent to in the last 30 days, unsubscribed | 12 |

## After the phone fix (slices 4 and 5)

| Check | Answer |
| --- | --- |
| Rows in | 1,200 |
| Rows out | 1,200 |
| Rows changed | 260 |
| Rows flagged, not changed | 15 |
| Share changed | 21.7% |
| Undo gives back the original file, byte for byte | Yes |

The phone fix changes 21.7% of rows, which is over the 20% guardrail in the sample rules. That is on purpose: Sift should stop and say why, and only run when the limit is raised for that job.

## Sum and average (slice 7)

A match check can add up one column over the rows it counts. The column must be on the side being counted. Values are added in whole pence and the average is rounded half up to the penny. Worked out separately in plain Python over the same files, not with Sift's code.

Join: `crm_companies.csv` `customer_id` to `product_accounts.csv` `account_id`. Rows counted: product. Column: `total_value`.

| Rows | Count | Sum | Average |
| --- | --- | --- | --- |
| Every product row | 1,150 | 5,702,327.58 | 4,958.55 |
| Ordered at least once (`order_count` above 0) | 860 | 5,702,327.58 | 6,630.61 |
| Not in the CRM | 140 | 723,259.49 | 5,166.14 |
| CRM stage is Lost, ordered in the last 90 days | 39 | 247,532.91 | 6,347.00 |
| Never ordered | 290 | 0.00 | 0.00 |

Messy values: a blank, `n/a` or any value that isn't a number is skipped and counted as skipped, never as 0. `1,200.50`, `£1,200.50` and `-12.5` are numbers. With no numbers to add, the sum is 0 and the average is empty.

## Days between two dates (slice 8)

A condition can compare the days between two dates in the same row, and a match check can sum up those gaps. Days are counted from the first date to the second. Worked out separately in plain Python over the same files, not with Sift's code. "Today" is 2026-11-01.

File: `product_accounts.csv`, from `signup_date` to `first_order_date`.

| Check | Answer |
| --- | --- |
| Signed up more than 30 days before today | 1,136 |
| Of those, first order 0 to 30 days after sign-up | 172 |
| Any row with a first order no more than 30 days after sign-up | 184 |
| Rows with both dates, so a gap to measure | 860 |
| Rows skipped: no first order | 290 |
| Negative gaps (first order before sign-up) | 0 |
| Median gap | 130.0 days |
| Average gap | 201.9 days |
| Shortest and longest gap | 0 and 919 days |
| Signed up in the last 90 days and ordered | 50 |
| Their median gap | 5.0 days |

Median and average are given to one decimal, rounded half up. A blank or unreadable date is skipped and counted, never read as 0. A negative gap is kept and counted, since it usually means a data problem worth flagging.

## Summary figures (from slice 9)

`orders.csv` has one fake order per row, made by `make_orders.py` with a fixed seed. It agrees with `product_accounts.csv` on every account's first and last order date and total value, to the penny.

| Check | Answer |
| --- | --- |
| Orders | 26,241 |
| Accounts with orders | 860 |
| Accounts whose summary says 1 order but gives two different dates | 12 |
| Accounts where `orders.csv` and `order_count` disagree | 12, the same ones: each has an order on both dates |
| Revenue across every month | 5,702,327.58, the same as the total of `total_value` |

The 12 are on purpose. A summary table that has drifted from the order records is a real audit finding.

Definitions are in `docs/measures.md`. "Today" is 2026-11-01, so the months are January 2024 to October 2026: 34 complete months. Activation needs a 30-day window after the month's last sign-up, and repeat needs the next month complete, so neither is given for October 2026. Dormant means ordered before the month but not in the 60 days before it. Rates are percentages to one decimal, rounded half up. Worked out by `answer_key_measures.py` in plain Python, not with Sift's code.

| Month | New | Active | Signed up by month end | Order share | Revenue | Orders | Orders per active | Activated in 30 days | Activation rate | Time to activation | Ordered again next month | Next-month rate | Dormant | Returned | Return rate |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2024-01 | 34 | 1 | 34 | 2.9% | 66.11 | 1 | 1.00 | 1 | 2.9% | 15.0 days | 1 | 100.0% | 0 | 0 | none |
| 2025-06 | 31 | 125 | 614 | 20.4% | 127,918.36 | 545 | 4.36 | 2 | 6.5% | 6.0 days | 102 | 81.6% | 42 | 4 | 9.5% |
| 2025-12 | 24 | 235 | 833 | 28.2% | 202,419.62 | 948 | 4.03 | 4 | 16.7% | 13.0 days | 199 | 84.7% | 101 | 8 | 7.9% |
| 2026-09 | 27 | 374 | 1,133 | 33.0% | 594,996.52 | 2,775 | 7.42 | 20 | 74.1% | 4.0 days | 166 | 44.4% | 251 | 21 | 8.4% |
| 2026-10 | 17 | 222 | 1,150 | 19.3% | 410,236.40 | 1,815 | 8.18 | not yet | not yet | not yet | not yet | not yet | 263 | 17 | 6.5% |

Every other month is printed by the script, and the tests check all 34.

## Status fix (fix mode, from slice 1)

`status.sample.json` sets `stage` on each `crm_companies.csv` row from its product record, through `customer_id` to `account_id`. Four rules, first match wins: Lost (last order more than 180 days before today), Sleeping (more than 60), Active (0 to 60), New (never ordered). "Today" is 2026-11-01. Worked out by `answer_key_status.py` in plain Python, not with Sift's code, which also writes `status-key.json`.

| Check | Answer |
| --- | --- |
| Rows | 1,200 |
| Given a status | 1,047 |
| Active | 400 |
| Sleeping | 239 |
| Lost | 146 |
| New | 262 |
| Flagged, no customer ID | 112 |
| Flagged, no record in the product file | 41 |
| Would change | 597 |
| Already right | 450 |
| Share of rows that would change | 49.8%, over the 20% guardrail |
| Marked Lost but never ordered, so New by these rules | 59 |
| Marked Active but last ordered more than 60 days ago, so Sleeping | 143 |

Flagged rows keep the stage they have. Sift never guesses a status.

## Fill blank customer IDs (fix mode, from slice 4)

`account_users.csv` is a fake product user list made by `make_account_users.py` with a fixed seed: 392 users, each with an email and an account. `fill.sample.json` fills blank `customer_id` in `crm_companies.csv` from it by email, trimmed and lowercased on both sides. Worked out by `answer_key_fill_id.py` in plain Python, not with Sift's code, which also writes `fill-id-key.json`.

| Check | Answer |
| --- | --- |
| CRM rows | 1,200 |
| Already have a customer ID, never touched | 1,088 |
| Would fill | 70 |
| Flagged, no match in the user list | 28 |
| Flagged, the email matches two different accounts | 8 |
| Flagged, the matching account is already on another CRM record | 6 |
| Share of rows that would change | 5.8%, within the 20% guardrail |
| Would fill without trimming and lowercasing | 0 |

`customer_id` is hands-off in the sample rules. The fill may still fill a blank one, and Sift checks before writing that no existing value changed.

## Other formats, the DuckDB engine and the changes file

No new numbers. Every number above must come out the same however the data
arrives:

- from the CSVs in this folder;
- from the same rows saved as Excel, JSON, JSON Lines and Parquet in
  `formats/` (made by `scripts/make-format-fixtures.mjs`, every value as text),
  including a match of the Excel CRM file to the Parquet product file;
- from the DuckDB engine reading the CSVs, the Parquet files, a DuckDB database
  table and a SELECT query on that table.

The DuckDB engine must also read every date to the same day as the in-memory
engine, and blank or unreadable dates the same way.

Applying the phone fix to `crm_companies.csv` also writes a changes file: a
header of `record_id,field,old,new,row`, then 260 rows, one per changed row, each with the
same record ID and new phone as the receipt.

## An outreach list before it goes into a sending tool

New files: `outreach_nationals.csv`, 800 invented prospects headed for a
sending tool, and `sending_tool_existing.csv`, 400 people already in that tool.
Made by `scripts/make_outreach_fixtures.py`. Worked out separately in plain
Python by `scripts/outreach_answers.py`, not with Sift's code. Rules:
`rules.contacts.json`.

### Profile and count

| Check | Answer |
| --- | --- |
| Rows, columns | 800, 7 |
| Blank email | 14 |
| Blank first_name | 11 |
| Emails already in standard form | 669 |
| Emails not in standard form | 117 |
| Of those, fixable | 96 |
| Of those, for review only | 21 |
| Duplicate rows on email, exact | 18 |
| Duplicate rows on email, trimmed and lowercased | 26 |

Standard form for an email: lowercase, no spaces, one @ and a dotted domain.
Fixable: capitals, stray spaces, a `mailto:` prefix, a name around the address
(`Jane Smith <jane@x.example>`), spaces around the @, a comma for a dot. For
review only, never guessed: no @, a domain with no dot, a space inside the
address, and a typo of a public mail domain such as `gmial.com`.

### The email fix

| Check | Answer |
| --- | --- |
| Rows the fix changes | 96 (12.0%, under the 20% limit) |
| Rows flagged, not changed | 21 |
| Changes file | header `lead_id,email`, 96 rows |
| After the fix: standard, not standard | 765, 21 |
| After the fix: duplicates, trimmed and lowercased | 27 |

One more duplicate after the fix is right: a `mailto:` address becomes the
same as an address already on the list.

### Holding rows back before the import

Emails compared trimmed and lowercased. A row is held if any of these is true;
a row can have more than one reason.

| Reason | Original list | After the email fix |
| --- | --- | --- |
| Blank email | 14 | 14 |
| Email not usable (for review only) | 21 | 21 |
| Already in the sending tool (`sending_tool_existing.csv`) | 56 | 56 |
| Lost in the CRM (`crm_companies.csv`, stage Lost) | 21 | 21 |
| Unsubscribed (`comms_contacts.csv`, subscribed no) | 16 | 16 |
| Same email as an earlier row on the list | 26 | 27 |
| Rows held, any reason | 148 | 149 |
| Rows ready to import | 652 | 651 |

Every row lands in exactly one of the two files, so held plus ready is always
800.

### Limits, and a check that can fail

`rules.contacts.json` sets limits as a share of rows. Over a limit fails;
exactly on it passes. Shares are worked out exactly and rounded half up to
four decimals (117 of 800 is exactly 0.14625, so 0.1463).

| Limit | Max | Original list | After the fix | Ready to import (651 rows) |
| --- | --- | --- | --- | --- |
| duplicates | 1% | 3.25% fail | 3.38% fail | 0% pass |
| missing.email | 2% | 1.75% pass | 1.75% pass | 0% pass |
| missing.first_name | 5% | 1.38% pass | 1.38% pass | 1.69% pass |
| not_standard.email | 5% | 14.63% fail | 2.63% pass | 0% pass |
| Overall | | fail | fail | pass |

Run against the original list and then the fixed list with the same history
file, the check reports not_standard.email going from 117 to 21 and duplicates
from 26 to 27.

## Sample and trace customers across files

The audit traces 20 new and 10 won customers through every tool (SEE-3,
ACT-3, KNOW-5). Worked out by `answer_key_sample.py` in plain Python, not with
Sift's code. "Today" is 2026-11-01, the seed is `audit-2026-11`.

A sample is repeatable: each eligible customer ID is ranked by the SHA-256 of
`<seed>:<id>`, lowest first. The same seed and files give the same customers,
whatever order the rows are in. A new seed gives a fresh sample.

| Group | Who is eligible | Eligible | Sampled |
| --- | --- | --- | --- |
| new | CRM stage New, created in the last 365 days | 82 | 20 |
| won | Product first order in the last 90 days | 135 | 10 |

The new sample, in rank order: CUS-00479 CUS-00831 CUS-00334 CUS-00010
CUS-00861 CUS-01025 CUS-01113 CUS-01092 CUS-00277 CUS-01028 CUS-00274
CUS-00770 CUS-00326 CUS-00615 CUS-01020 CUS-00540 CUS-01117 CUS-00971
CUS-00661 CUS-00751.

The won sample: CUS-00494 CUS-01110 CUS-00479 CUS-01134 CUS-00600 CUS-00249
CUS-00146 CUS-00997 CUS-00896 CUS-00008. CUS-00479 is in both samples.

Traced through four files, matched on the customer ID:

| Found in | new (of 20) | won (of 10) |
| --- | --- | --- |
| CRM (`crm_companies.csv`) | 20 | 10 |
| Product (`product_accounts.csv`) | 19 | 10 |
| Comms (`comms_contacts.csv`) | 18 | 9 |
| Orders (`orders.csv`) | 16 | 10 |

What the trace shows for the first of each:

| Customer | CRM | Product | Comms | Orders |
| --- | --- | --- | --- | --- |
| CUS-00479 | stage New, owner Chris Doyle, last activity 2026-08-22 | signed up 2026-07-17, first order 2026-08-26, 21 orders | subscribed, Event invite, last sent 2026-10-23 | 21 rows |
| CUS-00494 | stage Active, owner Pat Nolan, last activity 2026-09-16 | signed up 2026-04-21, first order 2026-10-04, 43 orders | subscribed, Newsletter, last sent 2026-07-11 | 43 rows |

Two findings an audit would write down: CUS-00479 is still New in the CRM after
21 orders, and one won customer has no comms record at all.

## More fixes: postcode, company name casing, mark duplicates

Worked out by `answer_key_more_fixes.py` in plain Python, not with Sift's code, which also writes `more-fixes-key.json`.

| Fix | Check | Answer |
| --- | --- | --- |
| postcode | Already standard | 1,060 |
| postcode | Fixable: lowercase or spacing only | 140 |
| postcode | Flagged | 0 |
| postcode | Share changed | 11.7%, within the 20% guardrail |
| company_name | Names in capitals | 80 |
| company_name | Re-cased | 80, every one listed in the key |
| company_name | Share changed | 6.7% |
| mark_duplicates | Rows marked, email trimmed and lowercased | 37 |
| mark_duplicates | First copies they point to | 37 |
| mark_duplicates | Share changed | 3.1% |

The company name fix re-cases only names in capitals. It keeps "&", a word with a digit, a word with no vowels (an acronym) and the rules' `keep_capitals` in capitals; legal endings become Ltd, Limited, PLC or LLP; and, of, the go lower case unless first. Marking duplicates adds a last column, `sift_duplicate_of`, with the first copy's record ID; undo takes it off byte for byte.

## Control and difference

Files in `test-data/difference/`, made by `make_lift_data.py` (a made-up company,
4,000 customers before the start, 200 more after). Every number is in
`difference-key.json`, from `answer_key_lift.py` in plain Python. The range maths
was checked against Newcombe's 1998 worked examples (56/70 vs 48/80 gives
0.0524 to 0.3339; 9/10 vs 3/10 gives 0.1705 to 0.8090).

- Seed `difference-2026-07`, share 0.15: 595 of 4,000 held out. Topping up from the
  4,200 December export adds 22 and keeps all 595.
- Quarter from 2026-07-01: 37.7% of 3,405 messaged ordered against 28.9% of
  595 held out. Difference 8.7 points, range 4.6 to 12.6. Revenue per customer
  75.26 against 53.06, difference 22.20, range 13.31 to 31.09.
- The 92 days before: 29.1% against 29.2%, range -4.2 to 3.7. Alike.
- 7 held-out customers got a message anyway. 79 orders are for customers not
  in the July file, 1 has an unreadable date, 1 an unreadable value.

## General jobs: any column, any layout

Small files, so every number can be checked by eye. Each fix keeps the dry
run, the share-of-rows limit, the receipt and a byte-for-byte undo.

### price_list.csv (12 products)

| Fix | Changes | Flagged | Already fine | Blank |
| --- | --- | --- | --- | --- |
| trim on product | 4 | 0 | 7 | 1 |
| case upper on supplier_status | 11 | 0 | 1 | 0 |
| map_values on category, HW and hardware dept to Hardware, Gardening Stuff to Garden | 4 | 4 (not in the table) | 4 | 0 |
| number on price, add +10% | 8 | 3 | 0 | 1 |
| number on price, round to 1 decimal place | 7 | 3 | 1 | 1 |

The three prices flagged by number: £4.99 (a currency symbol), abc (not a
number) and 7.1.2 (two decimal points). +10% gives 11.00, 4.95, 1375.55, 3.9,
13.580, -2.20, 65.99 and 1.09: exact decimals, rounded half up to each
price's own decimal places.

### bookings_export.csv (10 bookings)

| Fix | Changes | Flagged | Already fine | Blank |
| --- | --- | --- | --- | --- |
| date_format on arrival to DD/MM/YYYY, no order given | 3 | 4 | 2 | 1 |
| date_format on arrival to YYYY-MM-DD, order day_first | 5 | 3 | 1 | 1 |
| strip_currency on rate (the column mixes £ and $) | 1 | 8 | 1 | 0 |
| blank_to unknown on channel | 3 | 0 | 7 | 0 |
| set_if status to review where pending and 4 nights or more | 2 | 0 | 8 | 0 |

The four dates flagged with no order: 03/04/2026 (either way round),
2026-04-05T15:00 (a time of day), 05/05/26 (a two-digit year) and 2026-02-30
(no such day).

### supplier_rooms.csv into booking_form_template.csv (sift_reshape)

| Check | Answer |
| --- | --- |
| Rows in, rows out | 8, 8 |
| Pairs proposed from the names | 3 (Guest, No. of nights, Room), none high confidence |
| Blank guest name, a required field | 1, the one blocker |
| Nights that aren't a number | 1 |
| Room types outside Double, Single, Twin, Suite | 1 |
| Rates that aren't a plain number | 1 |
| Arrival dates that could be either way round | 1 |

### invoices.csv matched to payments.csv

Join: `invoice_no` to `invoice_no`, exactly. "Today" is 2026-11-01.

| Check | Answer |
| --- | --- |
| Invoices with a payment | 6 |
| Invoices with no payment | 6, worth 4,623.75 (one amount is blank and left out) |
| Of those, overdue | 3, worth 1,435.75 |
| Payments for no invoice | 2 (INV-1999, and inv-2005 written in lower case) |
| Still open though a payment exists | 1 (INV-2006, part paid) |
| Trimmed and lowercased: invoices with a payment | 7 |
| Trimmed and lowercased: overdue with no payment | 2, worth 795.75 |
| Open invoices (sift_count where) | 7, worth 6,123.75, average 1,020.63 |

The average is 6,123.75 over the 6 amounts given, 1,020.625, rounded half up.

## Due soon: renewals_due.csv (due_within_days)

"Today" is 2026-11-01. 8 members.

| Check | Answer |
| --- | --- |
| Renewal due in the next 30 days (0 to 30 days after today) | 3, fees 840.00 (M-01 on the day, M-07, M-02 on day 30) |
| Due within 0 days (today only) | 1 |
| Due within 31 days | 4 |
| Renewal date in the last 30 days (within_days, looking back) | 2 |

M-04 renewed yesterday, so it is past, not due. M-05 is blank and M-06
("soon") is not a date: neither counts.
