"""Answer key for the status fix, worked out in plain Python, not with Sift's
code. Applies status.sample.json's four rules, first match wins, to each row of
crm_companies.csv through its customer_id to product_accounts.csv account_id.

  python3 test-data/answer_key_status.py
"""
import csv
import json
from collections import Counter
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
AS_OF = date(2026, 11, 1)


def days_ago(iso):
    return (AS_OF - date.fromisoformat(iso)).days if iso.strip() else None


def status_for(p):
    """The sample rules, in order. None when no rule fits."""
    age = days_ago(p["last_order_date"])
    if age is not None and age > 180:
        return "Cancelled"
    if age is not None and age > 60:
        return "Paused"
    if age is not None and 0 <= age <= 60:
        return "Paying"
    if p["order_count"].strip() != "" and int(p["order_count"]) == 0:
        return "Trial"
    return None


def main():
    crm = list(csv.DictReader(open(HERE / "crm_companies.csv", newline="")))
    product = {p["account_id"]: p for p in csv.DictReader(open(HERE / "product_accounts.csv", newline=""))}
    new_status, flags, changes, moves = Counter(), Counter(), 0, Counter()
    for row in crm:
        cid = row["customer_id"].strip()
        if cid == "":
            flags["no customer ID"] += 1
            continue
        p = product.get(cid)
        if p is None:
            flags["no record in the source file"] += 1
            continue
        s = status_for(p)
        if s is None:
            flags["no rule fits"] += 1
            continue
        new_status[s] += 1
        if row["status"] != s:
            changes += 1
            moves[(row["status"] or "(blank)", s)] += 1
    out = {
        "rows": len(crm),
        "statuses": dict(sorted(new_status.items())),
        "changes": changes,
        "unchanged": sum(new_status.values()) - changes,
        "flags": dict(sorted(flags.items())),
        "share_changed": f"{round(changes / len(crm) * 1000) / 10:.1f}%",
        "moves": {f"{a} to {b}": n for (a, b), n in sorted(moves.items())},
    }
    print(json.dumps(out, indent=1))
    (HERE / "status-key.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
