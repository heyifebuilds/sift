"""Work out the outreach answer key in plain Python, separately from Sift's
code. Prints the numbers that go in test-data/ANSWERS.md.

Run: python3 scripts/outreach_answers.py
"""
import csv
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent / "test-data"
def read(name):
    with open(HERE / name, newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))

lst = read("outreach_prospects.csv")
tool = read("sending_tool_existing.csv")
crm = read("crm_companies.csv")
comms = read("comms_contacts.csv")

VALID = re.compile(r"^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$")
TYPOS = {"gmial.com", "gamil.com", "gmai.com", "gmail.co", "hotmial.com", "hotmal.com", "outlok.com", "yaho.com", "yahooo.com"}
blank = lambda v: v.strip() == ""

def repair(s):
    s = re.sub(r"\s+", " ", s.strip())
    if "@" not in s:
        s = re.sub(r"\s+at\s+", "@", s, flags=re.I)
        s = re.sub(r"\s+dot\s+", ".", s, flags=re.I)
    s = re.sub(r"@{2,}", "@", s)
    s = re.sub(r"\s*@\s*", "@", s)
    s = s.replace(",", ".")
    s = re.sub(r"\s*\.\s*", ".", s)
    return s.strip()

def judge(v):
    c = v.strip()
    if c.lower().startswith("mailto:"):
        c = c[7:].strip()
    m = re.match(r"^.*<([^<>]+@[^<>]+)>\s*$", c)
    if m:
        c = m.group(1).strip()
    if not VALID.match(c):
        r = repair(c)
        if VALID.match(r):
            c = r
    c = c.lower()
    if not VALID.match(c) or c.split("@")[1] in TYPOS:
        return "flag", None
    return ("standard", None) if c == v else ("fixable", c)

def email_counts(rows):
    out = {"standard": 0, "fixable": 0, "flag": 0, "blank": 0}
    for r in rows:
        v = r["email"]
        out["blank" if blank(v) else judge(v)[0]] += 1
    return out

norm = lambda v: re.sub(r"\s+", " ", v).strip().lower()
def dups(rows, f):
    seen, d = set(), 0
    for r in rows:
        k = f(r["email"])
        if blank(k):
            continue
        if k in seen:
            d += 1
        else:
            seen.add(k)
    return d, len(seen)

n = len(lst)
ec = email_counts(lst)
print("rows", n, "columns", len(lst[0]))
print("blank email", sum(blank(r["email"]) for r in lst), "blank first_name", sum(blank(r["first_name"]) for r in lst))
print("email", ec, "not standard", ec["fixable"] + ec["flag"])
print("duplicates exact", dups(lst, lambda v: v), "trim+lowercase", dups(lst, norm))

# Overlap: keys trimmed and lowercased (match's trim is a plain trim).
key = lambda v: v.strip().lower()
in_tool = {key(r["email"]) for r in tool if not blank(r["email"])}
cancelled = {key(r["email"]) for r in crm if r["status"] == "Cancelled" and not blank(r["email"])}
unsub = {key(r["contact_email"]) for r in comms if r["subscribed"] == "no" and not blank(r["contact_email"])}
reasons = {"blank": 0, "invalid": 0, "tool": 0, "cancelled": 0, "unsub": 0, "dup": 0}
held = 0
seen = set()
first_held = []
for r in lst:
    k = key(r["email"])
    rs = []
    if blank(r["email"]):
        rs.append("blank")
    else:
        if judge(r["email"])[0] == "flag": rs.append("invalid")
        if k in in_tool: rs.append("tool")
        if k in cancelled: rs.append("cancelled")
        if k in unsub: rs.append("unsub")
        if k in seen: rs.append("dup")
        seen.add(k)
    for x in rs:
        reasons[x] += 1
    if rs:
        held += 1
print("overlap reasons", reasons, "held", held, "ready", n - held)

# The email fix, then the file again.
fixed = []
for r in lst:
    r2 = dict(r)
    if not blank(r["email"]):
        s, c = judge(r["email"])
        if s == "fixable":
            r2["email"] = c
    fixed.append(r2)
fc = email_counts(fixed)
print("after fix", fc, "duplicates exact", dups(fixed, lambda v: v), "trim+lowercase", dups(fixed, norm))

# The whole pre-import run: fix emails, hold back overlaps, check what is left.
def overlap(rows):
    seen, ready, held = set(), [], 0
    for r in rows:
        k = key(r["email"])
        bad = blank(r["email"]) or judge(r["email"])[0] == "flag" or k in in_tool or k in cancelled or k in unsub or k in seen
        if not blank(r["email"]):
            seen.add(k)
        if bad:
            held += 1
        else:
            ready.append(r)
    return held, ready
held_f, ready_f = overlap(fixed)
print("overlap on fixed file: held", held_f, "ready", len(ready_f))
fr = {"blank": 0, "invalid": 0, "tool": 0, "cancelled": 0, "unsub": 0, "dup": 0}
seen = set()
for r in fixed:
    k = key(r["email"])
    if blank(r["email"]):
        fr["blank"] += 1
        continue
    if judge(r["email"])[0] == "flag": fr["invalid"] += 1
    if k in in_tool: fr["tool"] += 1
    if k in cancelled: fr["cancelled"] += 1
    if k in unsub: fr["unsub"] += 1
    if k in seen: fr["dup"] += 1
    seen.add(k)
print("overlap reasons on fixed file", fr)

from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction
def half_up(count, rows, places=4):
    # Exact share, rounded half up, the answer key's rounding everywhere.
    f = Fraction(count, rows)
    return float((Decimal(f.numerator) / Decimal(f.denominator)).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP))

def limits(rows):
    m = len(rows)
    d = dups(rows, norm)[0]
    e = email_counts(rows)
    out = {
        "duplicates": d,
        "missing.email": sum(blank(r["email"]) for r in rows),
        "missing.first_name": sum(blank(r["first_name"]) for r in rows),
        "not_standard.email": e["fixable"] + e["flag"],
    }
    cap = {"duplicates": Fraction(1, 100), "missing.email": Fraction(2, 100), "missing.first_name": Fraction(5, 100), "not_standard.email": Fraction(5, 100)}
    return {k: (v, half_up(v, m), "pass" if Fraction(v, m) <= cap[k] else "fail") for k, v in out.items()}
print("limits on the list", limits(lst))
print("limits on the fixed list", limits(fixed))
print("limits on the import file", len(ready_f), limits(ready_f), "first_name blank", sum(blank(r["first_name"]) for r in ready_f), "flagged emails", email_counts(ready_f)["flag"])
