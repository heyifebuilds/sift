"""Answer key for the health measures, worked out in plain Python, not with
Sift's code. Prints one line per month. The definitions are the ones in
docs/briefs/2026-11-29-health-measures.md.

  python3 test-data/answer_key_measures.py
"""
import csv
import json
import statistics
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

HERE = Path(__file__).resolve().parent
AS_OF = date(2026, 11, 1)
ACTIVATION_WINDOW = 30
DORMANT_AFTER = 60


def months(start, end_excl):
    y, m = start.year, start.month
    while date(y, m, 1) < end_excl:
        yield date(y, m, 1)
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def next_month(d):
    return date(d.year + 1, 1, 1) if d.month == 12 else date(d.year, d.month + 1, 1)


def r(x, places):
    return Decimal(x).quantize(Decimal(1).scaleb(-places), ROUND_HALF_UP)


def main():
    accounts = list(csv.DictReader(open(HERE / "product_accounts.csv", newline="")))
    orders = list(csv.DictReader(open(HERE / "orders.csv", newline="")))
    signup = {a["account_id"]: date.fromisoformat(a["signup_date"]) for a in accounts}
    dates_by_acct = defaultdict(list)
    for o in orders:
        dates_by_acct[o["account_id"]].append(date.fromisoformat(o["order_date"]))
    first_order = {k: min(v) for k, v in dates_by_acct.items()}

    rows = []
    start = min(signup.values()).replace(day=1)
    for m in months(start, AS_OF.replace(day=1)):  # complete months only
        nm = next_month(m)
        in_m = [o for o in orders if m <= date.fromisoformat(o["order_date"]) < nm]
        active = {o["account_id"] for o in in_m}
        signed_by_end = [k for k, d in signup.items() if d < nm]
        cohort = [k for k, d in signup.items() if m <= d < nm]
        pence = sum(round(float(o["value"]) * 100) for o in in_m)
        line = {
            "month": m.strftime("%Y-%m"),
            "new_customers": len(cohort),
            "active": len(active),
            "onboarded": len(signed_by_end),
            "active_share": r(Decimal(len(active)) / len(signed_by_end) * 100, 1) if signed_by_end else None,
            "revenue": r(Decimal(pence) / 100, 2),
            "orders": len(in_m),
            "orders_per_active": r(Decimal(len(in_m)) / len(active), 2) if active else None,
        }
        # Activation: only once every sign-up in the month has had the full window.
        last_day = nm - timedelta(days=1)
        if (AS_OF - last_day).days >= ACTIVATION_WINDOW and cohort:
            gaps = [(first_order[k] - signup[k]).days for k in cohort if k in first_order]
            act = [g for g in gaps if 0 <= g <= ACTIVATION_WINDOW]
            line["activated"] = len(act)
            line["activation_rate"] = r(Decimal(len(act)) / len(cohort) * 100, 1)
            line["time_to_activation"] = r(Decimal(str(statistics.median(act))), 1) if act else None
        # Repeat: only once the next month is complete too.
        nm2 = next_month(nm)
        if nm2 <= AS_OF:
            again = {o["account_id"] for o in orders if nm <= date.fromisoformat(o["order_date"]) < nm2}
            line["repeated"] = len(active & again)
            line["repeat_rate"] = r(Decimal(len(active & again)) / len(active) * 100, 1) if active else None
        # Win-back: ordered before the month, but not in the 60 days before it.
        cutoff = m - timedelta(days=DORMANT_AFTER)
        dormant = [k for k, ds in dates_by_acct.items()
                   if any(d < m for d in ds) and not any(cutoff <= d < m for d in ds)]
        won = [k for k in dormant if k in active]
        line["dormant"] = len(dormant)
        line["won_back"] = len(won)
        line["win_back_rate"] = r(Decimal(len(won)) / len(dormant) * 100, 1) if dormant else None
        rows.append(line)

    for line in rows:
        print(line)
    # The same numbers as text, for the tests: exact decimals, rates as "x.x%".
    def text(k, v):
        if v is None:
            return None
        if k.endswith(("_share", "_rate")):
            return f"{v}%"
        return str(v) if isinstance(v, Decimal) else v
    out = {"as_of": AS_OF.isoformat(), "activation_window_days": ACTIVATION_WINDOW,
           "dormant_after_days": DORMANT_AFTER,
           "months": [{k: text(k, v) for k, v in line.items()} for line in rows]}
    (HERE / "measures-key.json").write_text(json.dumps(out, indent=1) + "\n")
    total = sum(Decimal(str(l["revenue"])) for l in rows)
    print("months:", len(rows), "| revenue across all months:", total, "| orders across all months:", sum(l["orders"] for l in rows))


if __name__ == "__main__":
    main()
