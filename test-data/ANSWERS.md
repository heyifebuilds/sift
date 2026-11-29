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

## Other formats, the DuckDB engine and the changes file (slice 9)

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
header of `record_id,phone`, then 260 rows, one per changed row, each with the
same record ID and new phone as the receipt.
