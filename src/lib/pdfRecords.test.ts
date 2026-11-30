import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extractFromItems, toTextItem, type PdfTextItem } from "./pdf";
import { extractPatterns, parseLabelLine, type PdfLine } from "./pdfRecords";

// Build a synthetic text run. y grows upward (PDF space), matching pdf.js.
const item = (str: string, x: number, y: number, width = str.length * 6, height = 10): PdfTextItem => ({
  str,
  x,
  y,
  width,
  height,
});
const line = (items: PdfTextItem[]): PdfLine => ({
  text: items.map((i) => i.str.trim()).join(" "),
  items,
  page: 0,
  y: items[0].y,
  x: items[0].x,
});

/** Stack lines top-down from y=740 with a line step, plus extra space where
 *  a line is null (a blank gap between records). */
function stack(lines: (string | [string, string] | null)[], step = 14, labelX = 50, valueX = 150): PdfTextItem[] {
  const out: PdfTextItem[] = [];
  let y = 740;
  for (const l of lines) {
    if (l === null) {
      y -= step * 1.5;
      continue;
    }
    if (typeof l === "string") out.push(item(l, labelX, y));
    else out.push(item(l[0], labelX, y), item(l[1], valueX, y));
    y -= step;
  }
  return out;
}

describe("extractPatterns", () => {
  it("pulls out email, phone, website and postcode, exactly as written", () => {
    expect(extractPatterns("ada@northwind.example.com").hits.map((h) => [h.column, h.value])).toEqual([
      ["Email", "ada@northwind.example.com"],
    ]);
    const addr = extractPatterns("12 Albion Street, Leeds LS1 6HX");
    expect(addr.hits.map((h) => h.value)).toEqual(["LS1 6HX"]);
    expect(addr.rest).toBe("12 Albion Street Leeds"); // decides; never written to a cell
    expect(extractPatterns("London SW1A  1AA").hits[0].value).toBe("SW1A  1AA"); // spacing kept
    const tel = extractPatterns("Tel +44 117 496 0202");
    expect(tel.hits.map((h) => [h.column, h.value])).toEqual([["Phone", "+44 117 496 0202"]]);
    expect(tel.rest).toBe(""); // the "Tel" hint is dropped
    expect(extractPatterns("www.hooli.example.com").hits.map((h) => h.column)).toEqual(["Website"]);
    expect(extractPatterns("Austin, TX 78701").hits.map((h) => [h.column, h.value])).toEqual([["Postcode", "78701"]]);
  });

  it("does not read an email's domain as a website", () => {
    const r = extractPatterns("Email: ada@globex.com");
    expect(r.hits.map((h) => h.column)).toEqual(["Email"]);
  });

  it("does not take dates, years, amounts or bare numbers as phone numbers", () => {
    expect(extractPatterns("Invoice date 2026-11-30").hits).toEqual([]);
    expect(extractPatterns("Total 1,250.00").hits).toEqual([]);
    expect(extractPatterns("Founded 1998").hits).toEqual([]);
    expect(extractPatterns("Order 48213377").hits).toEqual([]); // no +, ( or leading 0
  });

  it("does not take a bare domain as a website", () => {
    expect(extractPatterns("Booking.com Ltd").hits).toEqual([]);
    expect(extractPatterns("acme.co").hits).toEqual([]);
    expect(extractPatterns("https://acme.co/quote").hits.map((h) => h.value)).toEqual(["https://acme.co/quote"]);
  });
});

describe("parseLabelLine", () => {
  it("reads the colon form, whether the value is its own run or not", () => {
    expect(parseLabelLine(line([item("Company: Globex", 50, 700)]), 6)?.label).toBe("Company");
    const split = parseLabelLine(line([item("Job Title:", 50, 700), item("Events Lead", 150, 700)]), 6);
    expect(split).toMatchObject({ label: "Job Title", value: "Events Lead", valueX: 150 });
  });

  it("reads a label, a wide gap, then a value", () => {
    expect(parseLabelLine(line([item("Phone", 50, 700, 30), item("020 7946 0101", 150, 700)]), 6)).toMatchObject({
      label: "Phone",
      value: "020 7946 0101",
    });
  });

  it("rejects table rows, URLs and times", () => {
    const row = line([item("Ada", 50, 700, 20), item("ada@x.com", 150, 700, 50), item("Globex", 300, 700, 36)]);
    expect(parseLabelLine(row, 6)).toBeNull(); // two wide gaps: a table row
    expect(parseLabelLine(line([item("https://example.com", 50, 700)]), 6)).toBeNull();
    expect(parseLabelLine(line([item("Doors open 9:30", 50, 700)]), 6)).toBeNull();
  });
});

describe("extractFromItems: labelled records", () => {
  it("pivots repeated Label: value blocks into one row per block", () => {
    const items = stack([
      "Attendee list",
      null,
      "Name: Ada Lovelace",
      "Email: ada@x.com",
      "Company: Northwind",
      null,
      "Name: Grace Hopper",
      "Email: grace@x.com",
      "Company: Globex",
      null,
      "Name: Alan Turing",
      "Company: Initech", // missing email: left blank, not shifted
    ]);
    const { dataset, meta, rawLines } = extractFromItems([items]);
    expect(meta.mode).toBe("records");
    expect(meta.labels).toEqual(["Name", "Email", "Company"]);
    expect(dataset.columns).toEqual(["Name", "Email", "Company"]);
    expect(dataset.rows).toEqual([
      ["Ada Lovelace", "ada@x.com", "Northwind"],
      ["Grace Hopper", "grace@x.com", "Globex"],
      ["Alan Turing", "", "Initech"],
    ]);
    // The raw lines are kept so the preview can switch back to them.
    expect(rawLines?.rows[0]).toEqual(["Attendee list"]);
  });

  it("splits on a repeated label when records have no gap between them", () => {
    const items = stack(["Name: Ada", "Phone: 020 7946 0101", "Name: Grace", "Phone: 0117 496 0202"]);
    const { dataset } = extractFromItems([items]);
    expect(dataset.rows).toEqual([
      ["Ada", "020 7946 0101"],
      ["Grace", "0117 496 0202"],
    ]);
  });

  it("beats the table path when label/value pairs look like a two-column table", () => {
    const items = stack([
      ["Name", "Ada Lovelace"],
      ["Email", "ada@x.com"],
      null,
      ["Name", "Grace Hopper"],
      ["Email", "grace@x.com"],
      null,
      ["Name", "Alan Turing"],
      ["Email", "alan@x.com"],
    ]);
    const { dataset, meta } = extractFromItems([items]);
    expect(meta.mode).toBe("records");
    expect(dataset.columns).toEqual(["Name", "Email"]);
    expect(dataset.rows).toHaveLength(3);
  });

  it("keeps each wrapped line of a value exactly, in its own column", () => {
    const items = [
      item("Company:", 50, 740), item("Northwind", 150, 740),
      item("Address:", 50, 726), item("12 Albion Street", 150, 726),
      item("Leeds LS1 6HX", 150, 712), // wrapped, indented to the value column
      item("Company:", 50, 690), item("Globex", 150, 690),
      item("Address:", 50, 676), item("4 Quay Road", 150, 676),
    ];
    const { dataset } = extractFromItems([items]);
    expect(dataset.columns).toEqual(["Company", "Address", "Address (line 2)"]);
    expect(dataset.rows).toEqual([
      ["Northwind", "12 Albion Street", "Leeds LS1 6HX"],
      ["Globex", "4 Quay Road", ""],
    ]);
  });

  it("reads a value stacked on the line under its label", () => {
    const items = stack(["Email:", "ada@x.com", "Phone:", "020 7946 0101", null, "Email:", "grace@x.com", "Phone:", "0117 496 0202"]);
    const { dataset } = extractFromItems([items]);
    expect(dataset.columns).toEqual(["Email", "Phone"]);
    expect(dataset.rows[1]).toEqual(["grace@x.com", "0117 496 0202"]);
  });
});

describe("extractFromItems: a single record", () => {
  // A trader's quote or job sheet: one record of labelled fields, no repeats.
  const pairs: [string, string][] = [
    ["Quote No:", "Q-1042"],
    ["Date:", "12/11/2026"],
    ["Customer:", "Jane Doe"],
    ["Address:", "4 Quay Road"],
    ["", "Bristol BS1 4DJ"], // wrapped, indented to the value column
    ["Phone:", "0117 496 0202"],
    ["Phone:", "07700 900123"],
    ["Email:", "jane.doe@example.com"],
    ["Job:", "Replace combi boiler"],
    ["Total:", "£2,450.00"],
  ];
  const quote: PdfTextItem[] = [item("Hartley Plumbing & Heating", 50, 760)];
  pairs.forEach(([label, value], i) => {
    const y = 730 - i * 14;
    if (label) quote.push(item(label, 50, y));
    quote.push(item(value, 150, y));
  });

  it("reads every labelled field into one row", () => {
    const { dataset, meta } = extractFromItems([quote]);
    expect(meta.mode).toBe("records");
    // The trader's name heading has no label, so it is kept as Text.
    expect(dataset.columns).toEqual([
      "Text", "Quote No", "Date", "Customer", "Address", "Address (line 2)", "Phone", "Phone 2", "Email", "Job", "Total",
    ]);
    expect(dataset.rows).toEqual([
      [
        "Hartley Plumbing & Heating",
        "Q-1042",
        "12/11/2026",
        "Jane Doe",
        "4 Quay Road",
        "Bristol BS1 4DJ",
        "0117 496 0202",
        "07700 900123",
        "jane.doe@example.com",
        "Replace combi boiler",
        "£2,450.00",
      ],
    ]);
  });

  it("needs at least three distinct labels", () => {
    const { meta } = extractFromItems([stack(["Ref: 12", "Thanks for your business.", "Total: £40"])]);
    expect(meta.mode).not.toBe("records");
  });
});

describe("extractFromItems: pattern records", () => {
  it("groups lines by spacing and pulls contact details into columns", () => {
    const items = stack([
      "Supplier contacts",
      null,
      "Ada Lovelace",
      "Northwind Events",
      "ada@northwind.com",
      "Tel 020 7946 0101",
      null,
      "Grace Hopper",
      "Globex",
      "grace@globex.com",
      "www.globex.com",
    ]);
    const { dataset, meta } = extractFromItems([items]);
    expect(meta.mode).toBe("patterns");
    expect(dataset.columns).toEqual(["Text 1", "Text 2", "Email", "Phone", "Website"]);
    expect(dataset.rows).toEqual([
      ["Ada Lovelace", "Northwind Events", "ada@northwind.com", "020 7946 0101", ""],
      ["Grace Hopper", "Globex", "grace@globex.com", "", "www.globex.com"],
    ]);
  });

  it("treats each line as a record when nothing separates them", () => {
    const items = stack(["Ada Lovelace ada@x.com", "Grace Hopper grace@x.com", "Alan Turing alan@x.com"]);
    const { dataset, meta } = extractFromItems([items]);
    expect(meta.mode).toBe("patterns");
    // The line has other words, so it is also kept whole and exact as Text.
    expect(dataset.rows).toEqual([
      ["Ada Lovelace ada@x.com", "ada@x.com"],
      ["Grace Hopper grace@x.com", "grace@x.com"],
      ["Alan Turing alan@x.com", "alan@x.com"],
    ]);
  });

  it("falls back to raw lines when there is nothing to pull out", () => {
    const items = stack(["Welcome to the summit.", "Doors open at nine.", null, "Lunch is served at one."]);
    const { meta, dataset } = extractFromItems([items]);
    expect(meta.mode).toBe("lines");
    expect(meta.fallbackSingleColumn).toBe(true);
    expect(dataset.columns).toEqual(["Text"]);
  });
});

describe("never guess a field", () => {
  it("leaves Phone blank and flags a number next to Fax, Ref or other words", () => {
    const items = stack([
      "Ada Lovelace",
      "Fax 020 7946 0999",
      "ada@x.com",
      null,
      "Grace Hopper",
      "Ref 07700 900123",
      "grace@x.com",
    ]);
    const { dataset, meta } = extractFromItems([items]);
    expect(meta.mode).toBe("patterns");
    expect(dataset.columns).not.toContain("Phone");
    // The line is still there, exactly, as text...
    expect(dataset.rows[0]).toContain("Fax 020 7946 0999");
    // ...and flagged with the reason.
    expect(meta.flags.map((f) => f.text)).toEqual(["Fax 020 7946 0999", "Ref 07700 900123"]);
    expect(meta.flags[0].reason).toMatch(/could be a phone.*Fax/);
  });

  it("takes a phone when its only other word is a phone hint", () => {
    const { dataset } = extractFromItems([stack(["Ada", "Mobile: 07700 900123", null, "Grace", "Tel 0117 496 0202"])]);
    expect(dataset.columns).toEqual(["Text", "Phone"]);
    expect(dataset.rows.map((r) => r[1])).toEqual(["07700 900123", "0117 496 0202"]);
  });

  it("flags a heading between two records with no space, instead of picking one", () => {
    const items = stack([
      "Name: Ada",
      "Email: ada@x.com",
      "Speaker", // Ada's role, or a heading for the next record? Unclear.
      "Name: Grace",
      "Email: grace@x.com",
    ]);
    const { dataset, meta } = extractFromItems([items]);
    expect(dataset.columns).toEqual(["Name", "Email"]);
    expect(dataset.rows.flat()).not.toContain("Speaker");
    expect(meta.flags).toEqual([
      { page: 1, text: "Speaker", reason: "Sits between two records with no space between them, so it could belong to either." },
    ]);
  });

  it("does not read a single record from label-like text without colons", () => {
    // Short text, a gap, a value: could be labels, could be a two-column note.
    // Nothing repeats to confirm it, so it is not read as labelled fields.
    const items = stack([["Customer", "Jane Doe"], ["Job", "Boiler"], ["Total", "£2,450.00"]]);
    expect(extractFromItems([items]).meta.mode).not.toBe("records");
  });

  it("copies labelled values exactly, without rewording", () => {
    const { dataset } = extractFromItems([
      stack(["Customer: jane DOE", "Postcode: sw1a 1aa", "Phone: 0117-496-0202", "Notes: call after 5pm; side gate"]),
    ]);
    expect(dataset.rows[0]).toEqual(["jane DOE", "sw1a 1aa", "0117-496-0202", "call after 5pm; side gate"]);
  });
});

// Real generated PDFs (src/lib/__fixtures__/pdf/generate-records.mjs) through pdf.js.
async function extractFixture(name: string): Promise<PdfTextItem[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(readFileSync(fileURLToPath(new URL(`./__fixtures__/pdf/${name}.pdf`, import.meta.url))));
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages: PdfTextItem[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    pages.push(content.items.map(toTextItem).filter((i): i is PdfTextItem => i != null && i.str.trim() !== ""));
  }
  await doc.destroy();
  return pages;
}

describe("fixture: attendee-directory.pdf", () => {
  it("builds one row per attendee from labelled blocks across pages", async () => {
    const { dataset, meta } = extractFromItems(await extractFixture("attendee-directory"));
    expect(meta.mode).toBe("records");
    expect(dataset.columns).toEqual(["Text", "Company", "Job Title", "Email", "Phone", "Address", "Address (line 2)"]);
    expect(dataset.rows).toHaveLength(12);
    expect(dataset.rows[0]).toEqual([
      "Ada Lovelace",
      "Northwind Events",
      "Head of Partnerships",
      "ada.lovelace@northwindevents.example.com",
      "020 7946 0101",
      "12 Albion Street",
      "Leeds LS1 6HX",
    ]);
    // Title, intro and page footers are not records.
    const flat = dataset.rows.flat();
    expect(flat.some((c) => /Attendee Directory|opted in|Page \d/.test(c))).toBe(false);
    // ...but they are reported, with a reason, not silently dropped.
    expect(meta.flags.map((f) => f.text)).toEqual([
      "Northern Events Summit 2026: Attendee Directory",
      "Shared with attendees who opted in to the directory.",
      "Page 1 of 3",
      "Page 2 of 3",
      "Page 3 of 3",
    ]);
  });
});

describe("fixture: contact-list-freeform.pdf", () => {
  it("groups stacked lines into contacts and extracts their details", async () => {
    const { dataset, meta } = extractFromItems(await extractFixture("contact-list-freeform"));
    expect(meta.mode).toBe("patterns");
    // Bare domains like "northwind.example.com" are not taken as websites (they
    // stay as text); only the www. one is.
    expect(dataset.columns).toEqual(["Text 1", "Text 2", "Text 3", "Text 4", "Email", "Phone", "Website", "Postcode"]);
    expect(dataset.rows).toHaveLength(10);
    expect(dataset.rows[0][3]).toBe("northwind.example.com");
    expect(dataset.rows[4][6]).toBe("www.hooli.example.com");
    expect(dataset.rows[1]).toEqual([
      "Grace Hopper",
      "Globex",
      "4 Quay Road, Bristol BS1 4DJ",
      "",
      "grace.hopper@globex.example.com",
      "+44 117 496 0202",
      "",
      "BS1 4DJ",
    ]);
    expect(dataset.rows.flat()).not.toContain("Supplier contacts");
    expect(meta.flags).toEqual([
      { page: 1, text: "Supplier contacts", reason: "Comes before the first record (looks like a title or intro)." },
    ]);
  });
});
