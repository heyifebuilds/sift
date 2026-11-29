#!/usr/bin/env python3
"""Fake data for lift against a hold-out. Run once; the CSVs are committed.

  python3 make_lift_data.py

A made-up company, not anyone's real numbers. 4,000 customers signed up
before the hold-out started on 2026-07-01, and 200 more during the quarter.
The hold-out is about 15% of customers, chosen the way sift_holdout chooses:
a customer is held out when the SHA-256 of "<seed>:<id>", read as a fraction,
is below the share.

Planted: before the start, both groups order at about 30%. In the quarter,
messaged customers order at about 38% and the hold-out at about 28%. Seven
held-out customers were messaged anyway. Some rows are broken on purpose.
"""
import csv
import hashlib
import random
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = "lift-2026-07"
SHARE = 0.15
START = date(2026, 7, 1)
END = date(2026, 10, 1)
BEFORE = date(2026, 4, 1)


def held_out(cid, seed=SEED, share=SHARE):
    return int(hashlib.sha256(f"{seed}:{cid}".encode()).hexdigest()[:13], 16) / 16**13 < share


def day_between(rng, a, b):
    return a + timedelta(days=rng.randrange((b - a).days))


def main():
    rng = random.Random(20261129)
    customers = []
    for n in range(1, 4001):
        customers.append((f"CUS-L{n:04d}", day_between(rng, date(2024, 1, 1), date(2026, 4, 1))))
    late = [(f"CUS-L{n:04d}", day_between(rng, START, END)) for n in range(4001, 4201)]

    orders, sends = [], []

    def place(cid, a, b, k):
        for _ in range(k):
            orders.append([cid, day_between(rng, a, b).isoformat(), f"{rng.uniform(20, 180):.2f}"])

    leaks = 0
    for cid, signed in customers:
        h = held_out(cid)
        if rng.random() < 0.30:
            place(cid, max(BEFORE, signed), START, rng.randint(1, 3))
        if rng.random() < (0.28 if h else 0.38):
            place(cid, START, END, rng.randint(1, 3))
        if not h:
            for _ in range(rng.randint(1, 3)):
                sends.append([cid, rng.choice(["Reorder nudge", "Win-back", "Newsletter"]), day_between(rng, START, END).isoformat()])
        elif leaks < 7:
            sends.append([cid, "Newsletter", day_between(rng, START, END).isoformat()])
            leaks += 1
    for cid, signed in late:
        if rng.random() < 0.4:
            place(cid, signed, END, 1)

    rng.shuffle(orders)
    rows = [[f"ORD-L{n:06d}", *o] for n, o in enumerate(orders, 1)]
    # Broken on purpose: an unknown customer, an unreadable date, an unreadable value.
    rows += [["ORD-LX00001", "CUS-ZZZZ", "2026-08-01", "50.00"],
             ["ORD-LX00002", "CUS-L0002", "early August", "50.00"],
             ["ORD-LX00003", "CUS-L0003", "2026-08-02", "fifty"]]

    with open(HERE / "lift_customers.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["customer_id", "signup_date"])
        for cid, signed in customers:
            w.writerow([cid, signed.isoformat()])
        w.writerow(["", "2025-01-01"])            # blank ID
        w.writerow(["CUS-L0010", "2024-06-01"])   # repeated ID
    with open(HERE / "lift_customers_dec.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["customer_id", "signup_date"])
        for cid, signed in customers + late:
            w.writerow([cid, signed.isoformat()])
    with open(HERE / "lift_orders.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["order_id", "customer_id", "order_date", "value"])
        w.writerows(rows)
    with open(HERE / "lift_sends.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["customer_id", "journey", "sent_date"])
        w.writerows(sorted(sends, key=lambda s: (s[2], s[0])))
    print(f"{len(customers)} customers, {len(late)} late, {len(rows)} orders, {len(sends)} sends, {leaks} leaks")


if __name__ == "__main__":
    main()
