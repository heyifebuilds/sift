"""Answer key for the row rules in rules.deals.json, worked out in plain Python,
not with Sift's code. For each rule, counts the rows of deals_pipeline.csv
that break it, and the rows that only look like they meet a stage test.

  python3 test-data/answer_key_row_rules.py
"""
import csv
import json
import re
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
AS_OF = date(2026, 11, 1)


def blank(v):
    return v.strip() == ""


def day(v):
    """A date cell as a date. None when blank or not a date (this file only
    writes ISO dates, so anything else is unreadable)."""
    v = v.strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        return None
    return date.fromisoformat(v)


def number(v):
    v = v.strip()
    return float(v) if re.fullmatch(r"-?\d+(\.\d+)?", v) else None


def won_has_close(r):
    return r["stage"] != "Won" or not blank(r["close_date"])


def value_above_zero(r):
    n = number(r["value"])
    return n is not None and n > 0


def renewal_after_start(r):
    if r["stage"] != "Won":
        return True
    s, e = day(r["start_date"]), day(r["renewal_date"])
    return s is not None and e is not None and (e - s).days > 0


def open_started_in_year(r):
    if r["stage"] in ("Won", "Lost"):
        return True
    s = day(r["start_date"])
    return s is not None and 0 <= (AS_OF - s).days <= 365


RULES = {
    "won deals have a close date": won_has_close,
    "value above zero": value_above_zero,
    "renewal comes after start": renewal_after_start,
    "open deals started in the last year": open_started_in_year,
}


def main():
    rows = list(csv.DictReader(open(HERE / "deals_pipeline.csv", newline="")))
    key = {
        "rows": len(rows),
        "breaks": {name: sum(1 for r in rows if not ok(r)) for name, ok in RULES.items()},
        # Stage values that equal "Won" only once case and spaces are ignored.
        "near_won": sum(1 for r in rows if r["stage"] != "Won" and r["stage"].strip().lower() == "won"),
        "unreadable_start_dates": sum(1 for r in rows if not blank(r["start_date"]) and day(r["start_date"]) is None),
        "unreadable_values": sum(1 for r in rows if not blank(r["value"]) and number(r["value"]) is None),
    }
    (HERE / "row-rules-key.json").write_text(json.dumps(key, indent=2) + "\n")
    print(json.dumps(key, indent=2))


if __name__ == "__main__":
    main()
