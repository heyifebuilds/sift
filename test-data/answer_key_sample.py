"""The sample-and-trace answer key, in plain Python, separately from Sift's code.

A sample is repeatable: each eligible customer ID is ranked by the SHA-256 of
"<seed>:<id>", and the lowest ranks are taken. The same seed and the same
files always give the same customers, whatever order the rows are in.

Run: python3 test-data/answer_key_sample.py
"""
import csv
import hashlib
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = "audit-2026-11"
AS_OF = date(2026, 11, 1)

def read(name):
    with open(HERE / name, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))

def age(v):
    v = v.strip()
    if len(v) != 10:
        return None
    try:
        return (AS_OF - date.fromisoformat(v)).days
    except ValueError:
        return None

def within(v, n):
    a = age(v)
    return a is not None and 0 <= a <= n

def rank(key):
    return hashlib.sha256(f"{SEED}:{key}".encode("utf-8")).hexdigest()

crm = read("crm_companies.csv")
product = read("product_accounts.csv")
comms = read("comms_contacts.csv")
orders = read("orders.csv")

groups = {
    "trial": sorted({r["customer_id"].strip() for r in crm
                   if r["customer_id"].strip() and r["status"] == "Trial" and within(r["created_date"], 365)}),
    "won": sorted({r["account_id"].strip() for r in product
                   if r["account_id"].strip() and within(r["first_order_date"], 90)}),
}
sizes = {"trial": 20, "won": 10}
traces = {
    "CRM": (crm, "customer_id", ["status", "owner", "last_activity_date"]),
    "product": (product, "account_id", ["signup_date", "first_order_date", "order_count"]),
    "comms": (comms, "customer_id", ["subscribed", "journey", "last_sent_date"]),
    "orders": (orders, "account_id", ["order_date"]),
}

def index(rows, key):
    out = {}
    for r in rows:
        k = r[key].strip()
        if k:
            out.setdefault(k, []).append(r)
    return out
idx = {label: index(rows, key) for label, (rows, key, _) in traces.items()}

for g, eligible in groups.items():
    picked = sorted(eligible, key=rank)[: sizes[g]]
    print(f"{g}: eligible {len(eligible)}, sampled {len(picked)}")
    print("  ids:", " ".join(picked))
    for label in traces:
        found = sum(1 for k in picked if k in idx[label])
        print(f"  {label}: found {found}, missing {len(picked) - found}")
    first = picked[0]
    print("  first:", first)
    for label, (rows, key, fields) in traces.items():
        hits = idx[label].get(first, [])
        vals = {}
        for f in fields:
            seen = []
            for r in hits:
                v = r[f]
                if v.strip() and v not in seen:
                    seen.append(v)
            vals[f] = seen[:5]
        print(f"    {label}: rows {len(hits)}", vals)
