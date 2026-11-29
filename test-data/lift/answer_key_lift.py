#!/usr/bin/env python3
"""Answer key for sift_holdout and sift_lift, worked out in plain Python
straight from the CSVs, without Sift's code. Writes lift-key.json and the
hold-out list lift_holdout.csv.

  python3 answer_key_lift.py

The rules it follows (the same as the docs):
- Held out when SHA-256("<seed>:<id>"), its first 13 hex digits read as a
  fraction of 16**13, is below the share. IDs are trimmed; blanks skipped.
- Customers: distinct IDs. With a sign-up column, only those signed up
  before the start, and an unreadable sign-up date is left out and counted.
- Orders count when the customer is in the population, the date reads and the
  value reads. Dates are taken in the window start <= day < end.
- Ordered: share of customers with at least one order. Range: Newcombe's,
  from Wilson intervals, z = 1.959963984540054.
- Revenue and orders: the average per customer, zeros included. Range:
  difference +/- z * sqrt(var1/n1 + var2/n2), sample variances.
- Before: the same, over the same number of days just before the start.
- Leaks: held-out customers with a send dated in the window.
"""
import csv
import hashlib
import json
import math
import re
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
Z = 1.959963984540054
SEED, SHARE = "lift-2026-07", 0.15
START, END = "2026-07-01", "2026-10-01"


def frac(seed, cid):
    return int(hashlib.sha256(f"{seed}:{cid}".encode()).hexdigest()[:13], 16) / 16**13


def rows(name):
    with open(HERE / name, newline="") as f:
        return list(csv.DictReader(f))


def ids_of(name, col="customer_id"):
    out = []
    for r in rows(name):
        v = r[col].strip()
        if v and v not in out:
            out.append(v)
    return out


def fingerprint(ids):
    return hashlib.sha256("\n".join(sorted(ids)).encode()).hexdigest()


def iso(v):
    v = v.strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", v):
        return None
    try:
        date.fromisoformat(v)
    except ValueError:
        return None
    return v


def pence(v):
    m = re.fullmatch(r"(\d+)(?:\.(\d{1,2}))?", v.strip())
    if not m:
        return None
    return int(m.group(1)) * 100 + int((m.group(2) or "0").ljust(2, "0"))


def wilson(x, n):
    p = x / n
    d = 1 + Z * Z / n
    c = (p + Z * Z / (2 * n)) / d
    h = Z * math.sqrt(p * (1 - p) / n + Z * Z / (4 * n * n)) / d
    return c - h, c + h


def newcombe(x1, n1, x2, n2):
    p1, p2 = x1 / n1, x2 / n2
    l1, u1 = wilson(x1, n1)
    l2, u2 = wilson(x2, n2)
    d = p1 - p2
    return d, d - math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)


def mean_var(xs):
    n = len(xs)
    m = sum(xs) / n
    return m, sum((x - m) ** 2 for x in xs) / (n - 1)


def welch(a, b):
    m1, v1 = mean_var(a)
    m2, v2 = mean_var(b)
    d = m1 - m2
    se = math.sqrt(v1 / len(a) + v2 / len(b))
    return m1, m2, d, d - Z * se, d + Z * se


def r4(x):
    return round(x, 4)


def main():
    key = {}

    # sift_holdout on the July customers file.
    eligible = ids_of("lift_customers.csv")
    held = sorted(c for c in eligible if frac(SEED, c) < SHARE)
    with open(HERE / "lift_holdout.csv", "w", newline="") as f:
        f.write("customer_id\n" + "".join(c + "\n" for c in held))
    key["pick"] = {"eligible": len(eligible), "heldOut": len(held), "messaged": len(eligible) - len(held),
                   "fingerprint": fingerprint(held)}

    # Topping up from the December export: new customers by the same rule.
    dec = ids_of("lift_customers_dec.csv")
    added = sorted(c for c in dec if c not in held and frac(SEED, c) < SHARE)
    key["topUp"] = {"eligible": len(dec), "kept": len(held), "added": len(added), "heldOut": len(held) + len(added),
                    "fingerprint": fingerprint(held + added)}

    # sift_lift, population signed up before the start.
    signup = {}
    bad_signup = set()
    for r in rows("lift_customers.csv"):
        c = r["customer_id"].strip()
        if not c:
            continue
        d = iso(r["signup_date"])
        if d is None:
            bad_signup.add(c)
        elif c not in signup or d < signup[c]:
            signup[c] = d
    pop = sorted(c for c, d in signup.items() if d < START)
    hold = set(held)
    groups = {"messaged": [c for c in pop if c not in hold], "holdout": [c for c in pop if c in hold]}

    days = (date.fromisoformat(END) - date.fromisoformat(START)).days
    before_start = (date.fromisoformat(START) - timedelta(days=days)).isoformat()
    skipped = {"unknownCustomer": 0, "badDate": 0, "badValue": 0}
    per = {"in": {}, "before": {}}
    for r in rows("lift_orders.csv"):
        c = r["customer_id"].strip()
        if c not in signup or signup[c] >= START:
            if c not in signup and c not in bad_signup:
                skipped["unknownCustomer"] += 1
            continue
        d = iso(r["order_date"])
        if d is None:
            skipped["badDate"] += 1
            continue
        p = pence(r["value"])
        if p is None:
            skipped["badValue"] += 1
            continue
        w = "in" if START <= d < END else "before" if before_start <= d < START else None
        if w:
            o = per[w].setdefault(c, [0, 0])
            o[0] += 1
            o[1] += p

    def outcome(kind, window):
        res = {}
        vals = {}
        for g, cs in groups.items():
            got = [per[window].get(c, [0, 0]) for c in cs]
            if kind == "ordered":
                vals[g] = sum(1 for o in got if o[0] > 0)
            elif kind == "orders":
                vals[g] = [o[0] for o in got]
            else:
                vals[g] = [o[1] / 100 for o in got]
        n1, n2 = len(groups["messaged"]), len(groups["holdout"])
        if kind == "ordered":
            d, lo, hi = newcombe(vals["messaged"], n1, vals["holdout"], n2)
            res = {"messaged": r4(vals["messaged"] / n1), "holdout": r4(vals["holdout"] / n2),
                   "messagedCount": vals["messaged"], "holdoutCount": vals["holdout"]}
        else:
            m1, m2, d, lo, hi = welch(vals["messaged"], vals["holdout"])
            res = {"messaged": r4(m1), "holdout": r4(m2)}
        res.update({"lift": r4(d), "low": r4(lo), "high": r4(hi)})
        return res

    leaked = sorted({r["customer_id"].strip() for r in rows("lift_sends.csv")
                     if r["customer_id"].strip() in hold and r["customer_id"].strip() in set(groups["holdout"])
                     and iso(r["sent_date"]) and START <= r["sent_date"] < END})
    reached = {r["customer_id"].strip() for r in rows("lift_sends.csv")
               if iso(r["sent_date"]) and START <= r["sent_date"] < END}
    key["lift"] = {
        "start": START, "end": END, "beforeStart": before_start,
        "messaged": len(groups["messaged"]), "holdout": len(groups["holdout"]),
        "signedUpAfterStart": sum(1 for d in signup.values() if d >= START),
        "skipped": skipped,
        "leaked": len(leaked),
        "messagedReached": sum(1 for c in groups["messaged"] if c in reached),
        "ordered": {"in": outcome("ordered", "in"), "before": outcome("ordered", "before")},
        "revenue": {"in": outcome("revenue", "in"), "before": outcome("revenue", "before")},
        "orders": {"in": outcome("orders", "in"), "before": outcome("orders", "before")},
    }
    (HERE / "lift-key.json").write_text(json.dumps(key, indent=2) + "\n")
    print(json.dumps(key, indent=2))


if __name__ == "__main__":
    main()
