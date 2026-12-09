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
| Blank status | 9 |
| Invalid status (not Trial, Paying, Paused or Cancelled) | 9 |
| Phone not in standard form (+44 then 10 digits) | 275 |
| Of those, could be put in standard form (`fixable` in the profile) | 260 |
| Of those, too short to be a phone number, for review only (`flagOnly`) | 15 |
| Phone already in standard form | 925 |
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
| Status is Paying, has a product account, but no order in the last 90 days or ever | 64 |

## crm_companies.csv matched to comms_contacts.csv

Join: `customer_id` to `customer_id`.

| Check | Answer |
| --- | --- |
| Comms rows | 975 |
| Comms customer IDs not in the CRM | 75 |
| Sent to in the last 30 days, CRM status is Cancelled | 23 |
| Sent to in the last 30 days, unsubscribed | 12 |

## Sum and average

A match check can add up one column over the rows it counts. The column must be on the side being counted. Values are added in whole pence and the average is rounded half up to the penny. Worked out separately in plain Python over the same files, not with Sift's code.

Join: `crm_companies.csv` `customer_id` to `product_accounts.csv` `account_id`. Rows counted: product. Column: `total_value`.

| Rows | Count | Sum | Average |
| --- | --- | --- | --- |
| Every product row | 1,150 | 5,702,327.58 | 4,958.55 |
| Ordered at least once (`order_count` above 0) | 860 | 5,702,327.58 | 6,630.61 |
| Not in the CRM | 140 | 723,259.49 | 5,166.14 |
| CRM status is Cancelled, ordered in the last 90 days | 39 | 247,532.91 | 6,347.00 |
| Never ordered | 290 | 0.00 | 0.00 |

Messy values: a blank, `n/a` or any value that isn't a number is skipped and counted as skipped, never as 0. `1,200.50`, `£1,200.50` and `-12.5` are numbers. With no numbers to add, the sum is 0 and the average is empty.

## Days between two dates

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

## orders.csv

`orders.csv` has one fake order per row, made by `make_orders.py` with a fixed seed. It agrees with `product_accounts.csv` on every account's first and last order date and total value, to the penny.

| Check | Answer |
| --- | --- |
| Orders | 26,241 |
| Accounts with orders | 860 |
| Accounts whose summary says 1 order but gives two different dates | 12 |
| Accounts where `orders.csv` and `order_count` disagree | 12, the same ones: each has an order on both dates |
| Revenue across every order | 5,702,327.58, the same as the total of `total_value` |

The 12 are on purpose. A summary table that has drifted from the order records is a real audit finding.

## Other formats and the DuckDB engine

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
| Of those, could be put in standard form (`fixable` in the profile) | 96 |
| Of those, for review only (`flagOnly`) | 21 |
| Duplicate rows on email, exact | 18 |
| Duplicate rows on email, trimmed and lowercased | 26 |

Standard form for an email: lowercase, no spaces, one @ and a dotted domain.
Could be put in standard form: capitals, stray spaces, a `mailto:` prefix, a
name around the address (`Jane Smith <jane@x.example>`), spaces around the @,
a comma for a dot. Sift counts these and never rewrites them. For review
only, never guessed: no @, a domain with no dot, a space inside the address,
and a typo of a public mail domain such as `gmial.com`.

### Holding rows back before the import

Emails compared trimmed and lowercased. A row is held if any of these is true;
a row can have more than one reason.

| Reason | Rows |
| --- | --- |
| Blank email | 14 |
| Email not usable (for review only) | 21 |
| Already in the sending tool (`sending_tool_existing.csv`) | 56 |
| Cancelled in the CRM (`crm_companies.csv`, status Cancelled) | 21 |
| Unsubscribed (`comms_contacts.csv`, subscribed no) | 16 |
| Same email as an earlier row on the list | 26 |
| Rows held, any reason | 148 |
| Rows ready to import | 652 |

Every row lands in exactly one of the two files, so held plus ready is always
800.

### Limits, and a check that can fail

`rules.contacts.json` sets limits as a share of rows. Over a limit fails;
exactly on it passes. Shares are worked out exactly and rounded half up to
four decimals (117 of 800 is exactly 0.14625, so 0.1463).

| Limit | Max | The list |
| --- | --- | --- |
| duplicates | 1% | 3.25% fail |
| missing.email | 2% | 1.75% pass |
| missing.first_name | 5% | 1.38% pass |
| not_standard.email | 5% | 14.63% fail |
| Overall | | fail |

## Sample and trace customers across files

An audit traces 20 trial and 10 won customers through every tool. Worked out by `answer_key_sample.py` in plain Python, not with
Sift's code. "Today" is 2026-11-01, the seed is `audit-2026-11`.

A sample is repeatable: each eligible customer ID is ranked by the SHA-256 of
`<seed>:<id>`, lowest first. The same seed and files give the same customers,
whatever order the rows are in. A new seed gives a fresh sample.

| Group | Who is eligible | Eligible | Sampled |
| --- | --- | --- | --- |
| trial | CRM status Trial, created in the last 365 days | 82 | 20 |
| won | Product first order in the last 90 days | 135 | 10 |

The trial sample, in rank order: CUS-00479 CUS-00831 CUS-00334 CUS-00010
CUS-00861 CUS-01025 CUS-01113 CUS-01092 CUS-00277 CUS-01028 CUS-00274
CUS-00770 CUS-00326 CUS-00615 CUS-01020 CUS-00540 CUS-01117 CUS-00971
CUS-00661 CUS-00751.

The won sample: CUS-00494 CUS-01110 CUS-00479 CUS-01134 CUS-00600 CUS-00249
CUS-00146 CUS-00997 CUS-00896 CUS-00008. CUS-00479 is in both samples.

Traced through four files, matched on the customer ID:

| Found in | trial (of 20) | won (of 10) |
| --- | --- | --- |
| CRM (`crm_companies.csv`) | 20 | 10 |
| Product (`product_accounts.csv`) | 19 | 10 |
| Comms (`comms_contacts.csv`) | 18 | 9 |
| Orders (`orders.csv`) | 16 | 10 |

What the trace shows for the first of each:

| Customer | CRM | Product | Comms | Orders |
| --- | --- | --- | --- | --- |
| CUS-00479 | status Trial, owner Chris Doyle, last activity 2026-08-22 | signed up 2026-07-17, first order 2026-08-26, 21 orders | subscribed, Event invite, last sent 2026-10-23 | 21 rows |
| CUS-00494 | status Paying, owner Pat Nolan, last activity 2026-09-16 | signed up 2026-04-21, first order 2026-10-04, 43 orders | subscribed, Newsletter, last sent 2026-07-11 | 43 rows |

Two findings an audit would write down: CUS-00479 is still Trial in the CRM after
21 orders, and one won customer has no comms record at all.

## invoices.csv matched to payments.csv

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

## Guide files: jobs, formats and tools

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

### Counts and lettings

Tested in `src/agent/guides-layout-jobs.test.ts`, both engines.

### shop_transactions_nov.csv, refunds of 100 or more and orders of 1,000 or more

Condition: any of (type = refund and amount >= 100), (type = order and amount >= 1000).

| Check | Answer |
| --- | --- |
| Rows meeting it (sift_count) | 7 of 18 (T-04, T-05, T-07, T-10, T-11, T-14, T-18) |
| Sum of amount over them | 5,465.00 (average 780.71) |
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

### Guides: sample (no new files)

The sample guide reuses the answers above ("Sample and trace customers").
`src/agent/guides-tools.test.ts` checks every number it quotes again.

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

### Memberships

### Lapsed memberships (club_memberships.csv)

New files: `club_memberships.csv`, 24 invented club members (member_id,
first_name, plan, annual_fee, end_date, renewed_on, follow_up), and
`rules.memberships.json` (row_id_field member_id, as_of 2026-11-01, hands-off
member_id, end_date, renewed_on). Written by hand; answers worked out by hand
and checked with Python's csv, datetime and decimal modules, not with Sift's code. As of 2026-11-01.
Tested in `src/agent/guides-general.test.ts`, both engines.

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

Edges: M-1003 ends 2026-10-02 (30 days before, counts); M-1004 ends
2026-10-01 (31 days, older than 30). M-1023 ends 2026-12-01 (30 days after,
due); M-1024 ends 2026-12-02 (31 days, not due). M-1020 ends 2026-11-15 but
renewed early, so it is due but not counted as not yet renewed.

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

## Review a change: landed_crm_contacts.csv to landed_crm_reexport.csv

25 made-up CRM records, exported before and after an import of phone changes.
The second export has the rows in reverse order, the columns moved and a
`last_modified` column added. The import carried 5 phone changes: 3 records changed, 1
record still holds its old phone, and 1 record (CRM-011) is missing from the
second export. Reviewed with `rules.companies.json`, record ID `record_id`,
and only `phone` expected to change. Tested in `src/agent/change.test.ts`.

| Check | Answer |
| --- | --- |
| Rows before, after | 25, 24 |
| Changed, unchanged | 3, 21 |
| Added, removed | 0, 1 (CRM-011) |
| Fields changed | phone on 3 records, each one value replaced by another |
| Result | Fail: a record is gone, and the work was not meant to remove any |
