"""Make the fake outreach test files: a prospect list headed for a sending tool,
an export of who is already in that tool, using the CRM and comms files already
in test-data. Seeded, so the files are the same every run. Every person and
company is invented; every domain is .example except four planted typos of
public mail domains.

Run: python3 scripts/make_outreach_fixtures.py
"""
import csv
import random
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent / "test-data"
rng = random.Random(20261129)

FIRST = """amelia oliver isla george ava noah mia arthur ivy leo grace oscar freya harry lily jack
rosie charlie evie theo sophia alfie poppy finley ella henry daisy archie florence max willow
thomas ruby james phoebe william esme joshua matilda samuel elsie""".split()
LAST = """hughes patel walsh khan reid moss fraser booth lloyd quinn rowe dale hart sharp
bishop carr doyle french gill haynes irwin jarvis kemp lowe marsh nash owens pike rhodes
sutton tate vaughan webb yates ashby bray coles dunn ellis frost""".split()
WORDS = """north south east west bridge mill stone river oak ash elm harbour castle vale moor
park field brook lane cross""".split()
KINDS = """biotech cosmetics apparel foods packaging print candles plastics hosiery textiles
supplies engineering""".split()

companies = []
seen = set()
while len(companies) < 120:
    name = f"{rng.choice(WORDS).title()}{rng.choice(WORDS)} {rng.choice(KINDS).title()}"
    dom = name.lower().replace(" ", "") + ".example"
    if dom in seen:
        continue
    seen.add(dom)
    companies.append((name, dom))

TITLES = ["Head of Procurement", "Operations Manager", "Purchasing Manager", "Finance Director",
          "Managing Director", "Supply Chain Lead", "Office Manager", "Buyer"]

people = rng.sample([(f, l) for f in FIRST for l in LAST], 800)
rows = []
for i, (f, l) in enumerate(people):
    cname, dom = rng.choice(companies)
    rows.append({
        "lead_id": f"LEAD-{i + 1:04d}",
        "first_name": f.title(),
        "last_name": l.title(),
        "email": f"{f}.{l}@{dom}",
        "job_title": rng.choice(TITLES),
        "company_name": cname,
        "company_domain": dom,
    })

# Emails from the CRM and comms files, so the list overlaps them. Only emails
# that appear once in their file, already trimmed and lowercase.
def read(name):
    with open(HERE / name, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))

crm = read("crm_companies.csv")
comms = read("comms_contacts.csv")
def once(records, col):
    count = {}
    for r in records:
        count[r[col]] = count.get(r[col], 0) + 1
    return {e for e, n in count.items() if n == 1 and e and e == e.strip().lower()}
crm_once = once(crm, "email")
comms_once = once(comms, "contact_email")
crm_cancelled = sorted(r["email"] for r in crm if r["email"] in crm_once and r["status"] == "Cancelled")
crm_paying = sorted(r["email"] for r in crm if r["email"] in crm_once and r["status"] == "Paying")
unsub = sorted(r["contact_email"] for r in comms
               if r["contact_email"] in comms_once and r["subscribed"] == "no" and r["contact_email"] not in set(crm_cancelled) and r["contact_email"] not in set(crm_paying))

order = list(range(800))
rng.shuffle(order)
take = lambda n: [order.pop() for _ in range(n)]

# Rows that will stay standard and unique: the overlap targets come from these.
for i, e in zip(take(20), rng.sample(crm_cancelled, 20)):
    rows[i]["email"] = e
for i, e in zip(take(10), rng.sample(crm_paying, 10)):
    rows[i]["email"] = e
for i, e in zip(take(12), rng.sample(unsub, 12)):
    rows[i]["email"] = e
in_tool = take(55)

# Duplicates of an earlier row's email: 18 exact, 12 with different capitals.
def dup_rows(n):
    out = []
    while len(out) < n:
        i = order.pop()
        earlier = [j for j in range(i) if rows[j]["email"].count("@") == 1 and j not in out]
        if earlier:
            out.append((i, rng.choice(earlier)))
        else:
            order.insert(0, i)
    return out
for i, j in dup_rows(18):
    rows[i]["email"] = rows[j]["email"]
case_dups = dup_rows(12)

# Fixable shapes.
def caps(e):
    local, dom = e.split("@")
    return ".".join(p.title() for p in local.split(".")) + "@" + dom.title()
for i, j in case_dups:
    rows[i]["email"] = caps(rows[j]["email"])
for i in take(28):
    rows[i]["email"] = caps(rows[i]["email"])
for i in take(25):
    rows[i]["email"] = rng.choice([" ", "  ", ""]) + rows[i]["email"] + rng.choice([" ", "\t", "  "])
for i in take(10):
    rows[i]["email"] = "mailto:" + rows[i]["email"]
for i in take(8):
    rows[i]["email"] = f"{rows[i]['first_name']} {rows[i]['last_name']} <{rows[i]['email']}>"
for i in take(7):
    rows[i]["email"] = rows[i]["email"].replace("@", " @ ")
for i in take(6):
    local, dom = rows[i]["email"].split("@")
    rows[i]["email"] = local + "@" + dom.replace(".example", ",example")

# Flag-only shapes: Sift must not guess these.
for i in take(9):
    rows[i]["email"] = rows[i]["email"].replace("@", ".")
for i in take(5):
    rows[i]["email"] = rows[i]["email"].replace(".example", "")
for i, typo in zip(take(4), ["gmial.com", "hotmial.com", "gamil.com", "outlok.com"]):
    rows[i]["email"] = rows[i]["email"].split("@")[0] + "@" + typo
for i in take(3):
    rows[i]["email"] = rows[i]["email"].replace(".", " ", 1)
for i in take(14):
    rows[i]["email"] = ""
for i in take(11):
    rows[i]["first_name"] = ""

with open(HERE / "outreach_prospects.csv", "w", newline="", encoding="utf-8") as fh:
    w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()), lineterminator="\n")
    w.writeheader()
    w.writerows(rows)

# Who is already in the sending tool: 55 people from the list (15 written with
# capitals) and 345 who are not on it.
tool = []
for k, i in enumerate(in_tool):
    e = rows[i]["email"]
    tool.append({"email": caps(e) if k < 15 else e, "campaign": rng.choice(["Q3 new business", "Autumn follow-up"]),
                 "lead_status": rng.choice(["Contacted", "Replied", "Bounced", "Not contacted"])})
listed = {r["email"].strip().lower() for r in rows}
others = [(f, l) for f in FIRST for l in LAST if (f, l) not in set(people)]
for f, l in rng.sample(others, 345):
    e = f"{f}.{l}@{rng.choice(companies)[1]}"
    assert e not in listed
    tool.append({"email": e, "campaign": rng.choice(["Q3 new business", "Autumn follow-up"]),
                 "lead_status": rng.choice(["Contacted", "Replied", "Bounced", "Not contacted"])})
rng.shuffle(tool)
with open(HERE / "sending_tool_existing.csv", "w", newline="", encoding="utf-8") as fh:
    w = csv.DictWriter(fh, fieldnames=["email", "campaign", "lead_status"], lineterminator="\n")
    w.writeheader()
    w.writerows(tool)
print("wrote outreach_prospects.csv (800 rows) and sending_tool_existing.csv", len(tool), "rows")
