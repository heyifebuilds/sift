"""Answer key for the open asks from the audit runs, worked out in plain
Python, not with Sift's code. Writes test-data/open-asks-key.json.

  python3 test-data/answer_key_open_asks.py

1. Status moves by kind: each change in status-key.json's moves is a real
   move (from an allowed status), a cleared invalid value (from anything
   else) or a filled blank. Allowed statuses come from allowed_stages in
   rules.companies.json.
2. A match of crm_companies.csv customer_id to orders.csv account_id, with
   rows counted, distinct customers counted, and customers whose key is on
   more than one orders row. Exact keys, and trimmed and lowercased keys.
3. The most common values in three CRM columns: only values on two or more
   rows, most first, ties in UTF-8 byte order; email is a personal field.
"""
import csv
import json
from collections import Counter, defaultdict
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
AS_OF = date(2026, 11, 1)


def rows(name):
    with open(HERE / name, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def blank(v):
    return v.strip() == ""


key = {}

# 1. Status moves by kind.
allowed = set(json.load(open(ROOT / "rules.companies.json"))["allowed_stages"])
status_key = json.load(open(HERE / "status-key.json"))
kinds = Counter()
for move, n in status_key["moves"].items():
    frm = move.split(" to ")[0]
    kind = "filled_blank" if frm == "(blank)" else "move" if frm in allowed else "cleared_invalid"
    kinds[kind] += n
key["status_move_kinds"] = {k: kinds[k] for k in ("move", "cleared_invalid", "filled_blank")}
key["status_flagged_total"] = sum(status_key["flags"].values())

# 2. The match.
crm = rows("crm_companies.csv")
orders = rows("orders.csv")


def norm(v, steps):
    for s in steps:
        v = v.strip() if s == "trim" else v.lower()
    return v


def match(steps):
    left = [None if blank(r["customer_id"]) else norm(r["customer_id"], steps) for r in crm]
    by_right = defaultdict(list)
    for o in orders:
        if not blank(o["account_id"]):
            by_right[norm(o["account_id"], steps)].append(o)
    left_keys = {k for k in left if k is not None}
    matched = len(left_keys & set(by_right))

    def recent(o):
        try:
            age = (AS_OF - date.fromisoformat(o["order_date"].strip())).days
        except ValueError:
            return False
        return 0 <= age <= 90

    count, customers = 0, set()
    for r, k in zip(crm, left):
        if k is not None and any(recent(o) for o in by_right.get(k, [])):
            count += 1
            customers.add(k)
    repeats = sum(1 for k in left_keys if len(by_right.get(k, [])) > 1)
    paying_rows = [k for r, k in zip(crm, left) if r["status"] == "Paying"]
    return {
        "matched": matched,
        "left_distinct": len(left_keys),
        "ordered_in_90_days": {"rows": count, "customers": len(customers), "customers_of": len(left_keys), "other_side_repeats": repeats},
        "status_paying": {"rows": len(paying_rows), "customers": len({k for k in paying_rows if k is not None}), "other_side_repeats": 0},
    }


key["match_exact"] = match([])
key["match_trim_lowercase"] = match(["trim", "lowercase"])

# 3. Top values.
def top(column, n=5):
    counts = Counter(r[column] for r in crm if not blank(r[column]))
    shown = sorted(((v, c) for v, c in counts.items() if c >= 2), key=lambda vc: (-vc[1], vc[0].encode("utf-8")))[:n]
    return {
        "distinct": len(counts),
        "onlyOnce": sum(1 for c in counts.values() if c == 1),
        "top": [{"value": v if len(v) <= 60 else v[:60] + "…", "rows": c} for v, c in shown],
    }


key["top_values"] = {"status": top("status"), "owner": top("owner")}
email = top("email")
key["top_values"]["email"] = {"distinct": email["distinct"], "onlyOnce": email["onlyOnce"], "top": [], "withheld": True}

out = HERE / "open-asks-key.json"
out.write_text(json.dumps(key, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(json.dumps(key, indent=2, ensure_ascii=False))
