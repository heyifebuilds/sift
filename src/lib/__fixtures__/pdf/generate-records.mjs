// Generates the record-style PDF fixtures used by pdf.test.ts: PDFs that are
// not a table, but repeated contact blocks. Kept apart from generate.mjs so
// regenerating these never rewrites the table fixtures. Regenerate with:
//   node src/lib/__fixtures__/pdf/generate-records.mjs
// (run from the repo root so node resolves pdf-lib from node_modules).
//
// Fixtures produced:
//   attendee-directory.pdf: 12 attendees over 3 pages. Each block is a bold
//     name heading, then "Label:" / value pairs drawn as separate runs, with a
//     two-line address wrapped under the value column. Title, intro line and a
//     "Page N of 3" footer are furniture.
//   contact-list-freeform.pdf: 10 contacts over 2 pages as stacked lines with no labels,
//     separated by blank space: name, organisation, an address line ending in a
//     postcode, email, phone, and sometimes a website. A title on top.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = dirname(fileURLToPath(import.meta.url));
const SIZE = [612, 792];

// Deterministic synthetic people, not real.
const PEOPLE = [
  ["Ada Lovelace", "Northwind Events", "Head of Partnerships", "12 Albion Street", "Leeds LS1 6HX", "020 7946 0101", "northwind.example.com"],
  ["Grace Hopper", "Globex", "Events Lead", "4 Quay Road", "Bristol BS1 4DJ", "+44 117 496 0202", ""],
  ["Alan Turing", "Initech", "Operations Manager", "88 Deansgate", "Manchester M3 2BW", "0161 496 0303", "initech.example.com"],
  ["Katherine Johnson", "Umbrella Group", "Marketing Director", "1 Castle Wynd", "Edinburgh EH1 2NG", "0131 496 0404", ""],
  ["Edsger Dijkstra", "Hooli", "Sponsorship Manager", "55 Bold Street", "Liverpool L1 4EZ", "0151 496 0505", "www.hooli.example.com"],
  ["Barbara Liskov", "Acme Ltd", "Community Manager", "9 Broad Street", "Birmingham B1 2HF", "0121 496 0606", ""],
  ["Radia Perlman", "Wonka Foods", "Chief Executive", "23 Grey Street", "Newcastle NE1 6EE", "0191 496 0707", "wonka.example.com"],
  ["Dennis Ritchie", "Cyberdyne", "Venue Coordinator", "7 Park Row", "Nottingham NG1 6GR", "0115 496 0808", ""],
  ["Margaret Hamilton", "Tyrell Corp", "Finance Lead", "14 High Street", "Oxford OX1 4AH", "01865 496 0909", "tyrell.example.com"],
  ["Shafi Goldwasser", "Pied Piper", "Head of Sales", "3 King's Parade", "Cambridge CB2 1SJ", "01223 496 1010", ""],
  ["Tim Berners-Lee", "Aperture Labs", "Partnerships Lead", "40 Queen Street", "Cardiff CF10 2GP", "029 2049 1111", "aperture.example.com"],
  ["Anita Borg", "Massive Dynamic", "Programme Manager", "18 Union Street", "Aberdeen AB11 6BA", "01224 496 1212", ""],
];
const email = (name, org) =>
  `${name.split(" ")[0]}.${name.split(" ").slice(-1)[0]}`.toLowerCase().replace(/[^a-z.]/g, "") +
  "@" +
  org.toLowerCase().replace(/[^a-z]/g, "") +
  ".example.com";

async function attendeeDirectory() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const opt = { size: 10, font, color: rgb(0, 0, 0) };
  const LABEL_X = 56;
  const VALUE_X = 150;
  const perPage = 5;
  for (let p = 0; p < 3; p++) {
    const page = doc.addPage(SIZE);
    let y = 750;
    if (p === 0) {
      page.drawText("Northern Events Summit 2026: Attendee Directory", { x: LABEL_X, y, size: 15, font: bold });
      y -= 22;
      page.drawText("Shared with attendees who opted in to the directory.", { x: LABEL_X, y, ...opt });
      y -= 34;
    }
    for (const [name, org, title, street, town, phone] of PEOPLE.slice(p * perPage, (p + 1) * perPage)) {
      page.drawText(name, { x: LABEL_X, y, size: 11, font: bold });
      y -= 15;
      const pairs = [
        ["Company:", org],
        ["Job Title:", title],
        ["Email:", email(name, org)],
        ["Phone:", phone],
        ["Address:", street],
      ];
      for (const [label, value] of pairs) {
        page.drawText(label, { x: LABEL_X, y, ...opt });
        page.drawText(value, { x: VALUE_X, y, ...opt });
        y -= 14;
      }
      page.drawText(town, { x: VALUE_X, y, ...opt }); // address wraps under the value column
      y -= 30;
    }
    page.drawText(`Page ${p + 1} of 3`, { x: 280, y: 36, size: 9, font });
  }
  return doc.save();
}

async function contactListFreeform() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const opt = { size: 10, font, color: rgb(0, 0, 0) };
  let page = doc.addPage(SIZE);
  let y = 755;
  page.drawText("Supplier contacts", { x: 56, y, size: 14, font: bold });
  y -= 30;
  for (const [i, [name, org, , street, town, phone, site]] of PEOPLE.slice(0, 10).entries()) {
    if (i === 5) {
      page = doc.addPage(SIZE);
      y = 755;
    }
    const lines = [name, org, `${street}, ${town}`, email(name, org), `Tel ${phone}`];
    if (site) lines.push(site);
    for (const line of lines) {
      page.drawText(line, { x: 56, y, ...(line === name ? { size: 10, font: bold } : opt) });
      y -= 12.5;
    }
    y -= 12; // blank gap between contacts
  }
  return doc.save();
}

const fixtures = {
  "attendee-directory.pdf": await attendeeDirectory(),
  "contact-list-freeform.pdf": await contactListFreeform(),
};
for (const [name, bytes] of Object.entries(fixtures)) {
  writeFileSync(join(OUT, name), bytes);
  console.log("wrote", name, `(${bytes.length} bytes)`);
}
