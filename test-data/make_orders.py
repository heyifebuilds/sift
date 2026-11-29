"""Make test-data/orders.csv: one fake order per row, from product_accounts.csv.

Every account's orders agree with its summary row: the order count, the first
and last order date, and the total value to the penny. The one exception: 12
accounts say one order but give two different dates, which can't be true. They
get an order on each date, so they disagree on order_count only. A fixed seed means the
file is the same every time this runs.

  python3 test-data/make_orders.py
"""
import csv
import random
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = 20261129


def main():
    rng = random.Random(SEED)
    accounts = list(csv.DictReader(open(HERE / "product_accounts.csv", newline="")))
    orders = []
    for a in accounts:
        n = int(a["order_count"])
        if n == 0:
            continue
        first = date.fromisoformat(a["first_order_date"])
        last = date.fromisoformat(a["last_order_date"])
        span = (last - first).days
        if n == 1 and first != last:
            # The summary contradicts itself: one order, two dates. The order
            # file is the record, so it gets an order on each date. These
            # accounts then disagree on order_count only, on purpose.
            n = 2
            days = [first, last]
        elif n == 1:
            days = [first]
        else:
            middle = [first + timedelta(days=rng.randint(0, span)) for _ in range(n - 2)]
            days = sorted([first, last] + middle)
        # Split the total into n positive amounts that add up to it exactly.
        total = round(float(a["total_value"]) * 100)
        weights = [rng.uniform(0.5, 1.5) for _ in range(n)]
        parts = [max(1, int(total * w / sum(weights))) for w in weights]
        parts[-1] += total - sum(parts)
        assert parts[-1] > 0 and sum(parts) == total, a["account_id"]
        for d, p in zip(days, parts):
            orders.append((d.isoformat(), a["account_id"], p))
    orders.sort()
    with open(HERE / "orders.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["order_id", "account_id", "order_date", "value"])
        for i, (d, acct, p) in enumerate(orders, 1):
            w.writerow([f"ORD-{i:06d}", acct, d, f"{p // 100}.{p % 100:02d}"])
    print(f"Wrote {len(orders)} orders for {len({o[1] for o in orders})} accounts")


if __name__ == "__main__":
    main()
