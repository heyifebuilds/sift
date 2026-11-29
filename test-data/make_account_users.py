"""Make test-data/account_users.csv: a fake product user list, one row per user,
with the user's email and the product account they belong to.

Built to test filling blank customer IDs in crm_companies.csv by email. Of the
112 CRM rows with no customer ID (all have an email, none shared):
  70 match one user, whose account the CRM doesn't have yet: should fill
   8 match two users in two different accounts: ambiguous, flag
   6 match one user whose account another CRM row already has: flag
  28 match nothing: flag
Matching emails are written with changed case and stray spaces, so a match
only works once both sides are trimmed and lowercased. Then 300 more users
with emails no CRM row has. A fixed seed means the same file every time.

  python3 test-data/make_account_users.py
"""
import csv
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEED = 20261130


def scuff(email, rng):
    """The same address as a person might type it: odd case, stray spaces."""
    e = "".join(ch.upper() if rng.random() < 0.3 else ch for ch in email)
    return (" " if rng.random() < 0.5 else "") + e + (" " if rng.random() < 0.5 else "")


def main():
    rng = random.Random(SEED)
    crm = list(csv.DictReader(open(HERE / "crm_companies.csv", newline="")))
    product = [p["account_id"] for p in csv.DictReader(open(HERE / "product_accounts.csv", newline=""))]
    in_crm = sorted({r["customer_id"].strip() for r in crm if r["customer_id"].strip()})
    free = [a for a in product if a not in set(in_crm)]
    rng.shuffle(free)
    blank = [r for r in crm if not r["customer_id"].strip()]
    rng.shuffle(blank)

    users = []
    fill, ambiguous, taken = blank[:70], blank[70:78], blank[78:84]
    for r in fill:
        users.append((scuff(r["email"].strip(), rng), free.pop()))
    for r in ambiguous:
        users.append((scuff(r["email"].strip(), rng), free.pop()))
        users.append((scuff(r["email"].strip(), rng), free.pop()))
    for r in taken:
        users.append((scuff(r["email"].strip(), rng), rng.choice(in_crm)))
    for i in range(300):
        users.append((f"user{i:03d}@elsewhere.example", rng.choice(product)))
    rng.shuffle(users)
    with open(HERE / "account_users.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["user_id", "email", "account_id"])
        for i, (email, acct) in enumerate(users, 1):
            w.writerow([f"USR-{i:05d}", email, acct])
    print(f"Wrote {len(users)} users")


if __name__ == "__main__":
    main()
