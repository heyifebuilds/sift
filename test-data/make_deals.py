"""Make deals_pipeline.csv: 500 fake deals for small shops, with rule breaks
planted on purpose for the row rules in rules.deals.json. Seeded, so the file
is the same on every run. The counts are worked out separately, in
answer_key_row_rules.py, never from this script's own bookkeeping.

  python3 test-data/make_deals.py
"""
import csv
import random
from datetime import date, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
AS_OF = date(2026, 11, 1)
SHOPS = ["Bakery", "Florist", "Pottery", "Bookshop", "Cafe", "Deli", "Yarn Shop", "Tea Room"]
TOWNS = ["Ashford", "Bexley", "Carlow", "Dunmore", "Eastleigh", "Fenwick", "Garston", "Hollins"]
OWNERS = ["Ada", "Ben", "Cleo", "Dev"]


def main():
    rnd = random.Random(7)
    rows = []
    for i in range(1, 501):
        stage = rnd.choices(["New", "Qualified", "Won", "Lost"], [3, 3, 3, 2])[0]
        start = AS_OF - timedelta(days=rnd.randint(0, 700))
        close = start + timedelta(days=rnd.randint(5, 120)) if stage in ("Won", "Lost") else None
        renewal = start + timedelta(days=rnd.randint(200, 500)) if stage == "Won" else None
        value = str(rnd.randint(1, 60) * 50)
        row = {
            "deal_id": f"D{i:04d}",
            "company": f"{rnd.choice(TOWNS)} {rnd.choice(SHOPS)}",
            "stage": stage,
            "value": value,
            "start_date": start.isoformat(),
            "close_date": close.isoformat() if close else "",
            "renewal_date": renewal.isoformat() if renewal else "",
            "owner": rnd.choice(OWNERS),
        }
        # Planted breaks and near misses, each on its own share of rows.
        r = rnd.random()
        if r < 0.04 and stage == "Won":
            row["close_date"] = ""                      # won with no close date
        elif r < 0.07:
            row["value"] = rnd.choice(["", "0", "-50", "n/a"])  # not above zero
        elif r < 0.09 and stage == "Won":
            row["renewal_date"] = (start - timedelta(days=rnd.randint(1, 30))).isoformat()  # renewal before start
        elif r < 0.10 and stage == "Won":
            row["renewal_date"] = row["start_date"]     # renewal on the start day: not after
        elif r < 0.12:
            row["start_date"] = "tbc"                   # not a readable date
        elif r < 0.14:
            row["stage"] = rnd.choice(["won", "Won "])  # looks like Won, isn't
            if rnd.random() < 0.5:
                row["close_date"] = ""
        rows.append(row)
    with open(HERE / "deals_pipeline.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()), lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    print(f"wrote {len(rows)} rows to deals_pipeline.csv")


if __name__ == "__main__":
    main()
