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

New files: `outreach_prospects.csv`, 800 invented prospects headed for a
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

An audit traces 20 new and 10 won customers through every tool. Worked out by `answer_key_sample.py` in plain Python, not with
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
| map_values on category, CW and cookware dept to Cookware, Gardening Stuff to Garden | 4 | 4 (not in the table) | 4 | 0 |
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

## Guide files: jobs, column fixes, formats and tools

Small files behind the guides on siftdata.app. Each has its own test in
`src/agent/guides-*.test.ts`, with answers worked out by hand first.

### Matching jobs

### stock_on_hand.csv matched to stock_sales.csv

Join: `sku` to `sku`, exactly. "Today" is 2026-11-30, so 90 days back is 2026-09-01 (still recent).

| Check | Answer |
| --- | --- |
| Products with a sale on file | 9 of 12 (3 SKUs on several sales rows) |
| SKUs sold that are not on the stock list | 1 (SKU-199) |
| qty_on_hand above 0, no sale in 90 days (including never sold) | 6, worth 1,427.00 (one stock_value is blank and left out) |
| Never sold (no match) | 3, worth 275.00 (one blank) |

SKU-105 sold exactly 90 days back (2026-09-01) and is not stale; SKU-106 sold 91 days back and is. SKU-108 has no recent sale but 0 on hand, so it is left out.

### software_seats.csv matched to app_logins.csv

Join: `seat_email` to `user_email`. "Today" is 2026-11-30, so 60 days back is 2026-10-01 (still recent).

| Check | Answer |
| --- | --- |
| Trimmed and lowercased: seats with a login | 9 of 12; 1 login with no seat |
| Trimmed and lowercased: no login in 60 days (including never) | 6, 96.00 a month (one monthly_cost blank) |
| Trimmed and lowercased: never logged in | 3, 42.00 a month (one blank) |
| Exactly: seats with a login | 8; 2 logins with no seat (Jon.Mock@Example.com, old.contractor) |
| Exactly: no login in 60 days | 7, 108.00 a month |
| Exactly: never logged in | 4, 54.00 a month |

### workshop_registrations.csv matched to workshop_checkins.csv

Join: `email` to `email`. No dates.

| Check | Answer |
| --- | --- |
| Trimmed and lowercased: matched / registered only / checked in only | 8 / 5 / 2 |
| Booked, no check-in (no-shows) | 5 rows, 4 people (one person registered twice) |
| Booked and checked in | 7 rows, 7 people, of 11 people booked |
| Check-ins with no registration (walk-ins) | 2 |
| Cancelled but checked in | 1 |
| Exactly (" Cat.Example@example.com" misses): no-shows | 6 rows, 5 people |
| Exactly: walk-ins | 3 |

### payroll_staff.csv matched to timesheets_november.csv

Join: `employee_id` to `employee_id`, exactly. "Today" is 2026-11-30, so within 6 days is 2026-11-24 to 2026-11-30 (only the week ending 2026-11-29).

| Check | Answer |
| --- | --- |
| Payroll IDs in the timesheets / payroll only / timesheets only | 8 / 4 / 1 (E15) |
| Active, no timesheet at all | 3 (E03, E06, E10), 4,650.00 monthly pay (E10 blank, left out) |
| Active, no timesheet for the last week (including none) | 5 (adds E02, E08), 8,550.00 (one blank) |
| Timesheet rows for an ID not on payroll | 1 |

Leavers E04 and E11 are left out by status.

### donations_export.csv matched to itself

Join: `donor_id` to `donor_id`, exactly, the same file on both sides. "Today" is 2026-12-31, so within 364 days is exactly 2026, and more than 364 but no more than 729 days is exactly 2025.

| Check | Answer |
| --- | --- |
| Gifts dated 2025 | 12 gifts, 9 donors, 1,085.00 (one amount blank) |
| Gifts dated 2025 whose donor gave nothing in 2026 (LYBUNT) | 9 gifts, 6 donors (D02, D03, D06, D08, D10, D11), 725.00 (one blank) |

Boundaries: 2025-01-01 (D06) and 2025-12-31 (D03) count as last year; 2024-12-31 (D05) does not; D04's gift on 2026-01-01 counts as this year.

### retail_accounts.csv matched to retail_orders.csv

Join: `account_id` to `account_id`, exactly. "Today" is 2026-11-30, so 60 days back is 2026-10-01 (still recent).

| Check | Answer |
| --- | --- |
| Accounts with orders / accounts only / orders only | 11 / 1 (W05) / 1 (W20) |
| Trade, ordered before, no order in 60 days | 5 (W02, W03, W06, W09, W11), total_spent 11,815.75 (W09 blank, left out) |
| Trade, never ordered | 1 (W05) |

W04's last order is exactly 60 days back and is not counted; W03's is 61 days back and is. W07 is retail and left out.

### Layouts and lettings

### bank_statement_nov.csv reshaped into xero_statement_template.csv

Mapping agreed: Date to Date, Amount to Amount, Counterparty to Payee, Details to Description, Ref to Reference. Rules: `rules.bank-statement.json` (no record ID, share-of-rows limit 0.9). Tested in `src/agent/guides-layout-jobs.test.ts`.

| Check | Answer |
| --- | --- |
| Lines in, lines out | 16, 16 |
| Proposed from the names | Date and Amount (high); Payee, Description, Reference unpaired |
| Source columns left out | Type, Balance |
| Blank Date (required, a blocker) | 1 (pending card payment) |
| Blank Amount (required, a blocker) | 1 (opening balance line) |
| Amounts not a plain number | 2 (-£24.00, £640.00) |
| Dates that could be either way round | 1 (05/11/2026) |
| date_format to DD/MM/YYYY, day first: change / already right / blank / flagged | 14 / 1 / 1 / 0 (87.5% of rows) |
| strip_currency on Amount: change / flagged / already plain / blank | 5 / 1 / 9 / 1 |
| Flag reason | has a currency symbol but is not a plain amount (-£24.00: a minus before the £) |

### supplier_products.csv reshaped into shopify_product_template.csv

Template: 12 of Shopify's product CSV columns (names checked against help.shopify.com) and 10 made-up products. Mapping agreed: Title from Product name, Description, Vendor from Brand, Type from Category, SKU from Item code, Price from RRP, Inventory quantity from Stock, Status fixed "draft", Published on online store fixed "false", URL handle, Tags and Compare-at price blank. Rules: `rules.shopify-products.json` (record ID SKU, limit 0.9).

| Check | Answer |
| --- | --- |
| Products in, out | 12, 12 |
| Proposed from the names | Description (high), Price to Trade price (low, wrong: RRP is the shop price) |
| Source column left out | Trade price |
| Blank Title (required, the one blocker) | 1 |
| Price values not a plain number | 11 (10 with £, 1 POA) |
| Inventory quantity not a number | 2 (10+, n/a) |
| strip_currency on Price: change / already plain / flagged | 10 / 1 / 1 (FP-JG-03, POA, "not an amount") |
| Left after the price fix | blank title 1, Price not a number 1, stock not a number 2 |

### card_spend_october.csv, map_values with accounts_categories

Rules: `rules.card-spend.json` (record ID txn_id; txn_id and amount hands-off; limit 0.6; lookup table of 8 entries to Travel, Meals, Software, Office supplies).

| Check | Answer |
| --- | --- |
| Rows | 20 |
| Would change | 11 (55%) |
| Already one of the targets | 5 |
| Flagged, not in the table | 3 (CS-13 travel, CS-14 Postage, CS-15 Misc) |
| Blank | 1 (CS-16) |

### shop_transactions_nov.csv, review marked where refund >= 100 or order >= 1,000

Condition: any of (type = refund and amount >= 100), (type = order and amount >= 1000). Rules: `rules.shop-review.json` (record ID txn_id; txn_id, type, amount hands-off; limit 0.4).

| Check | Answer |
| --- | --- |
| Rows meeting it (sift_count) | 7 of 18 (T-04, T-05, T-07, T-10, T-11, T-14, T-18) |
| Sum of amount over them | 5,465.00 (average 780.71) |
| set_if review = check: change / already check / blank left / flagged | 6 / 1 / 11 / 0 (33.3%) |
| Edge cases | 100.00 counts (gte), 99.99 does not, blank amount not met |

### lettings_tenants.csv matched to lettings_rent_payments_nov.csv

Join: `tenancy_ref` to `reference`. No as-of date needed.

| Check | Exact | Trimmed and lowercased |
| --- | --- | --- |
| Tenancies with a payment | 7 | 8 |
| Tenancies with no payment | 5 | 4 |
| Payment references with no tenancy (distinct) | 2 | 1 |
| Payment rows with a blank reference | 1 | 1 |
| References on several payment rows | 1 (TEN-105) | 1 |
| Active tenants with no payment | 5, rent 6,195.00 | 4, rent 5,145.00 |
| Payment rows with no tenancy | 3, worth 4,075.00 | 2, worth 3,025.00 |
| Ended tenancy with a payment | 1 (TEN-106) | 1 |

### lettings_tenancies_ending.csv, ending in the next 60 days with no renewal

"Today" is **2026-11-30**. `due_within_days` 60 = end_date from 2026-11-30 to 2027-01-29 inclusive.

| Check | Answer |
| --- | --- |
| Rows | 14 |
| End date due within 60 days | 9 |
| ...and renewed_on blank | 6 (TEN-201, 203, 204, 207, 209, 214), 42.9% |
| Monthly rent on those 6 | 6,900.00 (average 1,150.00) |
| End dates not readable (TBC) | 1, counted as not met, with a warning |
| Edges | 2026-11-30 counts (0 days), 2027-01-29 counts (60), 2027-01-30 does not, 2026-11-29 does not, blank end date not met |

### Fixes for any column

### expense_claims.csv (12 expense claims, one currency)

Tested in src/agent/guides-column-fixes.test.ts, with the existing
bookings_export.csv and price_list.csv checks the column-fix guides quote.

| Fix | Changes | Flagged | Already fine | Blank |
| --- | --- | --- | --- | --- |
| strip_currency on amount | 6 | 3 | 2 | 1 |

The six changes: £45.00 to 45.00, £12.50 to 12.50, £1,250.00 to 1250.00,
1,200.00 to 1200.00 (no symbol, comma only), £ 9.99 to 9.99 and £310 to 310.
The three flagged: TBC (not an amount), £2,50.00 (a comma in the wrong place)
and -£15.00 (a minus sign before the £). 6 of 12 is 50%: a 0.6 limit lets it
through, the usual 0.2 stops it.

### Column-fix guides on the existing fixtures

| Check | Answer |
| --- | --- |
| bookings_export date_format to YYYY-MM-DD, day_first: share changed | 50%, stopped at a 0.2 limit, applied with maxShareChanged 0.5 |
| bookings_export date_format to YYYY-MM-DD, no order | 4 change, 4 flagged, 1 already fine, 1 blank |
| bookings_export blank_to unknown on channel: share changed | 30%, stopped at 0.2, applied with maxShareChanged 0.3 |
| bookings_export set_if review where pending and nights 4 or more: share changed | 20%, within a 0.2 limit (stops only when over) |
| bookings_export set_if phone where channel blank and status pending | 2 (BK-1006, BK-1008) |
| price_list map_values with Tableware and Appliances mapped to themselves | 4 change, 0 flagged, 8 already fine |
| price_list map_values (3-entry table): share changed | 33.3%, within a 0.4 limit |

### Other formats

### Two Excel stock sheets

`stock_on_record.csv` (20 SKUs, the system's stock list) and
`stock_count_warehouse.csv` (18 rows from a stock count), each also saved as
Excel in `formats/` with quantities and costs in number cells (made by
`scripts/make-guide-format-fixtures.mjs`). SKU-1008 was counted in two bays.
One counted row says `sku-1014 ` (lower case, a space after it). SKU-1099 was
counted but is not on record. Matched on `sku`, record left, count right.

| Check | Answer |
|---|---|
| SKUs in both, compared exactly | 15 |
| On record only | 5 (SKU-1005, 1014, 1018, 1019, 1020) |
| qty_on_record of those 5 | 95 (5 values, none skipped) |
| Counted only | 2 (sku-1014 , SKU-1099) |
| Count sheet: rows, distinct SKUs, SKUs on several rows | 18, 17, 1 |
| Trimmed and lowercased: in both, record only, count only | 16, 4, 1 |
| qty_on_record not counted, trimmed and lowercased | 65 |

The Excel files and the CSVs give the same answer. Both engines.

### A CSV against an Excel sheet

`formats/purchase_orders.xlsx` (12 purchase orders; PO numbers and amounts are
number cells; the same rows in `purchase_orders.csv`) against
`goods_received.csv` (10 deliveries). PO 40203 arrived in two deliveries; one
delivery is for PO 40299, which is not on the sheet. Matched on `po_number`.

| Check | Answer |
|---|---|
| POs with a delivery | 8 of 12 |
| POs with no delivery | 4 (40204, 40207, 40210, 40212) |
| Their amount | 4,485.75, average 1,121.44 |
| Deliveries for a PO not on the sheet | 1 (distinct keys 9, rows 10, 1 key on two rows) |

Both engines.

### COUNTIFS and SUMIFS on one file

`regional_sales_lines.csv`, 24 sales lines. One region is written `north`.
Amounts include one blank, one `n/a`, and one `1,085.50` with a thousands comma
(read as a number).

| Check | Answer |
|---|---|
| region eq North and status eq paid | 8 of 24 (33.3%) |
| Their amount | 1,910.98 from 6 values, 2 skipped, average 318.50 |
| region in North, north and status eq paid | 9 rows, 1,974.98, 7 values, 2 skipped, average 282.14 |
| status eq refunded | 5 rows, 713.48 |

Both engines.

### A Parquet and a JSON file profiled

`support_tickets.csv`, 20 tickets, also as `formats/support_tickets.parquet`
(ticket_id INTEGER, opened DATE, the rest VARCHAR) and
`formats/support_tickets.json` (ticket_id a JSON number). Profile with
topValues 5.

| Check | Answer |
|---|---|
| Rows, columns | 20, 7 |
| Blanks | 1, in priority |
| status | closed 12, open 6, pending 2 |
| channel | chat 8, email 8, phone 3; 4 distinct, 1 on one row only |
| category | billing 8, delivery 4, login 4, refund 3; 5 distinct, 1 on one row only |
| priority | low 7, medium 7, high 5 |
| ticket_id | 20 distinct, all on one row, none shown |
| opened | first value 2026-11-02 on 2 rows |
| customer_email | 18 distinct, 16 on one row; values withheld |

Parquet, JSON and CSV give the same profile; the DuckDB engine gives the same
values for the Parquet file.

### A database table

`saas_subscriptions.csv`, 20 accounts, loaded in the test into a DuckDB file
table `subscriptions` with typed columns (mrr DECIMAL(10,2), started DATE).

| Check | Answer |
|---|---|
| status eq active and plan eq Pro | 7 of 20 (35.0%) |
| Their mrr | 594.00 from 6 values, 1 blank, average 99.00 |
| status eq active | 13, mrr 1,378.00 from 12 values, average 114.83 |
| The same count on the CSV | identical to the table |
| A query that is not one SELECT, a connection string in the call, a Postgres source without SIFT_ALLOW_DATABASES=1 | all refused |

### Other tools

### Guides: control, measures, sample (no new files)

The control and difference, summary figures and sample guides reuse the answers
above ("Control and difference", "Summary figures", "Sample and trace customers").
`src/agent/guides-tools.test.ts` checks every number those pages quote again,
including the 95% range before the start (-4.2 to 3.7) and the extra
customers who ordered: 298, range 158 to 429 (the difference times 3,405, rounded).

### landed_crm_contacts.csv and landed_crm_reexport.csv (did the import land)

25 fake CRM records (`record_id`, `company_name`, `phone`, `owner`), fixed with
the phone fix and `rules.companies.json`, then checked against a hand-made
re-export from the CRM: rows in reverse order, columns moved, a
`last_modified` column added, CRM-011 gone.

| Check | Answer |
| --- | --- |
| Rows | 25 |
| Phones already standard | 19 |
| Would change | 5 (CRM-003, 007, 011, 016, 022) |
| Flagged | 1 (CRM-019, only 8 digits) |
| Share changed | 20.0%, exactly on the 20% guardrail, so it applies |
| Changes file | header `record_id,field,old,new,row`, 5 rows |
| Landed check: checked | 5 |
| Landed | 2 (CRM-003, CRM-022) |
| Still the old value | 1 (CRM-007) |
| Changed by someone since | 1 (CRM-016) |
| Not in the export | 1 (CRM-011) |
| Against the fixed file itself | all 5 landed |

### nightly_signups_night1.csv and nightly_signups_night2.csv (command-line check)

20 fake sign-ups each, checked with `rules.contacts.json` from the command
line, the second night saved over the same path as the first so the history
file compares them. Shares worked out exactly with Python's fractions.

| Limit | Max | Night 1 | Night 2 |
| --- | --- | --- | --- |
| duplicates | 1% | 1, 5.0% fail | 0, 0.0% pass |
| missing.email | 2% | 1, 5.0% fail | 0, 0.0% pass |
| missing.first_name | 5% | 1, 5.0% pass (exactly on it) | 0, 0.0% pass |
| not_standard.email | 5% | 2, 10.0% fail | 1, 5.0% pass (exactly on it) |
| Result, exit code | | fail, 1 | pass, 0 |

Night 2's history line: duplicates 1 to 0, missing.email 1 to 0,
missing.first_name 1 to 0, not_standard.email 2 to 1. A file that isn't
there exits with 2.

### gym_members.csv matched to gym_visits.csv (no visit in 30 days)

16 fake members, 20 visits. Join: `member_id` to `member_id`, exactly.
"Today" is 2026-11-01, so "in the last 30 days" is 2026-10-02 to 2026-11-01.

| Check | Answer |
| --- | --- |
| Members, visits | 16, 20 |
| Members with a visit / no visit / visits for no member | 13 / 3 / 1 (M-099) |
| Match rate | 81.3% |
| Active members | 13 |
| Active, no visit in the last 30 days | 7: M-002, 003, 005, 009, 011, 013, 015 |
| Their monthly_fee | 254.98, average 36.43 |
| Of those, never visited | 2 (M-003, M-015) |
| Members on several visit rows | 5 |
| Unreadable visit dates | 1 (31/09/2026, no such day; not a visit) |
| Written with sift_prepare_import: ready / held | 7 / 9 (7 visited in 30 days, 3 not Active, M-014 both) |

Edge days: M-004's only visit is 2026-10-02, exactly 30 days, so recent;
M-005's is 2026-10-01, 31 days, so not.

### Safety, setup and memberships

### Lapsed memberships (club_memberships.csv)

New files: `club_memberships.csv`, 24 invented club members (member_id,
first_name, plan, annual_fee, end_date, renewed_on, follow_up), and
`rules.memberships.json` (row_id_field member_id, as_of 2026-11-01, hands-off
member_id, end_date, renewed_on, share-of-rows limit 0.5, first run report
only). Written by hand; answers worked out by hand and checked with Python's
csv, datetime and decimal modules, not with Sift's code. As of 2026-11-01.
Tested in `src/agent/guides-general.test.ts`, both engines for the counts.

| Check | Answer |
| --- | --- |
| Rows | 24 |
| end_date within the last 30 days (2026-10-02 to 2026-11-01) | 13 |
| ... and renewed_on blank (lapsed) | 8 of 24, 33.3% |
| Lapsed annual_fee total | 860.00 over 7 values, 1 blank skipped, average 122.86 |
| end_date more than 30 days before, renewed_on blank | 3 |
| end_date due within the next 30 days (to 2026-12-01) | 4 |
| ... and renewed_on blank | 3, fees 450.00 |
| end_date not a readable date ("TBC") | 1, counted in no date condition, warned |
| Blank end_date | 1 |
| set_if follow_up = Lapsed on the lapsed condition | 8 would change, 0 flagged, 33.3%, conditionMet 8, unreadableDates 1 |
| After apply | 24 rows in, 24 out, 8 changed; changes file IDs M-1001, M-1003, M-1005, M-1007, M-1011, M-1012, M-1015, M-1019 |
| Undo | Original back, byte for byte |

Edges: M-1003 ends 2026-10-02 (30 days before, counts); M-1004 ends
2026-10-01 (31 days, older than 30). M-1023 ends 2026-12-01 (30 days after,
due); M-1024 ends 2026-12-02 (31 days, not due). M-1020 ends 2026-11-15 but
renewed early, so it is due but not counted as not yet renewed.

### The safety model on the phone fix (crm_companies.csv)

Rules: `rules.companies.json`. Numbers from "After the phone fix" above,
re-run in `src/agent/guides-general.test.ts`.

| Check | Answer |
| --- | --- |
| Dry run | 260 would change, 15 flagged, 925 fine, 21.7%, limit 20% would stop, nothing written |
| Apply with no dryRunId | Stopped: first run is report only |
| Apply with the dryRunId | Stopped: over the 20% limit |
| Apply with maxShareChanged 0.25 | Applied: 1,200 in, 1,200 out, 260 changed, 15 flagged, limit raised for this job |
| Changes file | Header record_id, field, old, new, row; 260 rows |
| Landed check against the fixed copy | 260 of 260 landed |
| Landed check against the original | 0 landed, 260 still old |
| Undo | 260 restored, matches the original byte for byte |
| Masked receipt (maskReceipt) | No values, salted hashes; landed check 260 landed; undo refuses |
| trim on customer_id (hands-off) | Refused at the dry run |

## Row rules: deals_pipeline.csv

Rules: `test-data/rules.deals.json`. Made by `make_deals.py`; counted
separately by `answer_key_row_rules.py`, which writes `row-rules-key.json`.
Checked in `src/agent/rowrules.test.ts` on both engines.

| Rule | Rows breaking it | Limit | Result |
| --- | --- | --- | --- |
| won deals have a close date | 8 (1.6%) | none, so 0 | fail |
| value above zero | 27 (5.4%) | 5% | fail |
| renewal comes after start | 5 (1.0%) | 2% | pass |
| open deals started in the last year | 147 (29.4%) | 50% | pass |

Of 500 rows: 11 stage values are `won` or `Won ` (not Won, and warned about),
23 start dates read `tbc` (unreadable, warned about), 5 values are `n/a`.
