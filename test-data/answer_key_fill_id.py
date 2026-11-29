"""Answer key for the fill_id fix, worked out in plain Python, not with Sift's
code. Fills blank customer_id in crm_companies.csv from account_users.csv by
email, trimmed and lowercased on both sides, following fill.sample.json.

  python3 test-data/answer_key_fill_id.py
"""
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    crm = list(csv.DictReader(open(HERE / "crm_companies.csv", newline="")))
    users = list(csv.DictReader(open(HERE / "account_users.csv", newline="")))
    norm = lambda s: s.strip().lower()
    by_email = defaultdict(set)
    for u in users:
        if u["email"].strip() and u["account_id"].strip():
            by_email[norm(u["email"])].add(u["account_id"].strip())
    existing = {r["customer_id"].strip() for r in crm if r["customer_id"].strip()}
    flags, filled, already = Counter(), 0, 0
    for r in crm:
        if r["customer_id"].strip():
            already += 1
            continue
        e = norm(r["email"])
        if not e:
            flags["nothing to match on"] += 1
        elif e not in by_email:
            flags["no match in the source file"] += 1
        elif len(by_email[e]) > 1:
            flags["matches more than one ID"] += 1
        elif next(iter(by_email[e])) in existing:
            flags["that ID is already on another record"] += 1
        else:
            filled += 1
    exact = defaultdict(set)
    for u in users:
        if u["email"] and u["account_id"].strip():
            exact[u["email"]].add(u["account_id"].strip())
    exact_fills = sum(1 for r in crm if not r["customer_id"].strip() and len(exact.get(r["email"], ())) == 1
                      and next(iter(exact[r["email"]])) not in existing)
    out = {
        "rows": len(crm), "users": len(users), "already_have_id": already, "would_fill": filled,
        "flags": dict(sorted(flags.items())), "flagged": sum(flags.values()),
        "share_changed": f"{round(filled / len(crm) * 1000) / 10:.1f}%",
        "fills_without_normalising": exact_fills,
    }
    print(json.dumps(out, indent=1))
    (HERE / "fill-id-key.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
