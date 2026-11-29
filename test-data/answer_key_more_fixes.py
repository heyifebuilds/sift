"""Answer key for the postcode, company name and mark-duplicates fixes, worked
out in plain Python, not with Sift's code. Writes more-fixes-key.json.

  python3 test-data/answer_key_more_fixes.py
"""
import csv
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
LEGAL = {"LTD": "Ltd", "LIMITED": "Limited", "PLC": "PLC", "LLP": "LLP", "CIC": "CIC", "INC": "Inc"}
SMALL = {"and", "of", "the", "for", "in", "at", "on", "to"}


def recase_word(w, first, keep):
    if w in keep or w == "&":
        return w
    if w in LEGAL:
        return LEGAL[w]
    if re.search(r"\d", w) or not re.search(r"[AEIOUY]", w):
        return w  # an acronym or a code: keep its capitals
    if not first and w.lower() in SMALL:
        return w.lower()
    return re.sub(r"(^|[-'])([a-z])", lambda m: m.group(1) + m.group(2).upper(), w.lower())


def recase(name, keep=()):
    words = list(re.finditer(r"\S+", name))
    out, last = [], 0
    for i, m in enumerate(words):
        out.append(name[last:m.start()])
        out.append(recase_word(m.group(0), i == 0, set(keep)))
        last = m.end()
    out.append(name[last:])
    return "".join(out)


def main():
    crm = list(csv.DictReader(open(HERE / "crm_companies.csv", newline="")))
    std = re.compile(r"^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$")
    loose = re.compile(r"^[A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2}$")
    pc = {"standard": 0, "fixable": 0, "flag": 0, "blank": 0}
    for r in crm:
        v = r["postcode"].strip()
        pc["blank" if not v else "standard" if std.match(v) else "fixable" if loose.match(v) else "flag"] += 1
    caps = [r["company_name"] for r in crm
            if re.search("[A-Za-z]", r["company_name"]) and r["company_name"].strip() == r["company_name"].strip().upper()]
    recased = {n: recase(n) for n in caps}
    seen, marks = {}, []
    for r in crm:
        e = r["email"].strip().lower()
        if not e:
            continue
        if e in seen:
            marks.append([r["record_id"], seen[e]])
        else:
            seen[e] = r["record_id"]
    out = {
        "postcode": pc,
        "company_name": {"all_capitals": len(caps), "would_change": sum(1 for a, b in recased.items() if a != b),
                         "examples": dict(list(sorted(recased.items()))[:5]), "recased": recased},
        "duplicates": {"marked": len(marks), "first": marks[:3], "first_copies": len({b for _, b in marks}),
                       "pairs": dict(marks)},
    }
    print(json.dumps(out, indent=1))
    (HERE / "more-fixes-key.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
