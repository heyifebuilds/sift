// Generates the PDF fixtures used by pdf.test.ts. These stand in for the real
// event-registration exports the feature targets. Regenerate with:
//   node src/lib/__fixtures__/pdf/generate.mjs
// (run from the repo root so node resolves pdf-lib from node_modules).
//
// Fixtures produced:
//   delegates-multipage.pdf — header + 28 rows over 2 pages, header reprinted
//     on page 2, "Page N of 2" footer. The happy path.
//   wrapped-cells.pdf       — a Company column whose text wraps to a 2nd line.
//   prose.pdf               — paragraphs, no table (single-column fallback).
//   scanned.pdf             — vector shapes only, no text layer (no-text error).
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = dirname(fileURLToPath(import.meta.url));
const SIZE = [612, 792]; // US Letter
// Column x-origins. Wide gaps between columns; the reconstructor keys off these.
const COLS = { name: 56, email: 210, company: 380, country: 508 };

// Deterministic synthetic delegates — anonymised, not real people.
const FIRST = ["Ada", "Grace", "Alan", "Katherine", "Edsger", "Barbara", "Linus", "Radia", "Dennis", "Margaret", "Ken", "Shafi", "Tim", "Anita", "Guido", "Frances", "Bjarne", "Karen", "James", "Sophie", "Ingrid", "Omar", "Priya", "Diego", "Mei", "Yusuf", "Nadia", "Tomas"];
const LAST = ["Lovelace", "Hopper", "Turing", "Johnson", "Dijkstra", "Liskov", "Torvalds", "Perlman", "Ritchie", "Hamilton", "Thompson", "Goldwasser", "Berners-Lee", "Borg", "Rossum", "Allen", "Stroustrup", "Sparck", "Gosling", "Wilson", "Daubechies", "Khan", "Nair", "Rivera", "Chen", "Demir", "Aziz", "Novak"];
const COMPANY = ["Northwind Events", "Globex", "Initech", "Umbrella Group", "Soylent Co", "Hooli", "Stark Industries", "Wayne Enterprises", "Acme Ltd", "Wonka Foods", "Cyberdyne", "Tyrell Corp", "Pied Piper", "Aperture Labs", "Massive Dynamic", "Vandelay", "Prestige Worldwide", "Gekko & Co", "Bluth Company", "Dunder Mifflin", "Vehement Capital", "Oscorp", "Nakatomi", "Weyland", "Sirius Cybernetics", "Encom", "Los Pollos", "Rich Industries"];
const COUNTRY = ["United Kingdom", "United States", "Germany", "France", "Canada", "Netherlands", "Spain", "Sweden", "Ireland", "Australia", "Japan", "Brazil", "India", "Portugal", "Norway", "Italy"];

const email = (f, l) => `${f}.${l}`.toLowerCase().replace(/[^a-z.]/g, "") + "@example.com";

function drawHeader(page, font, y) {
  const opt = { size: 11, font, color: rgb(0, 0, 0) };
  page.drawText("Name", { x: COLS.name, y, ...opt });
  page.drawText("Email", { x: COLS.email, y, ...opt });
  page.drawText("Company", { x: COLS.company, y, ...opt });
  page.drawText("Country", { x: COLS.country, y, ...opt });
}

async function delegatesMultipage() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const opt = { size: 11, font, color: rgb(0, 0, 0) };
  const perPage = 14;
  const total = 28;
  for (let p = 0; p < 2; p++) {
    const page = doc.addPage(SIZE);
    drawHeader(page, font, 740);
    let y = 715;
    for (let i = p * perPage; i < Math.min((p + 1) * perPage, total); i++) {
      const f = FIRST[i % FIRST.length];
      const l = LAST[i % LAST.length];
      page.drawText(`${f} ${l}`, { x: COLS.name, y, ...opt });
      page.drawText(email(f, l), { x: COLS.email, y, ...opt });
      page.drawText(COMPANY[i % COMPANY.length], { x: COLS.company, y, ...opt });
      page.drawText(COUNTRY[i % COUNTRY.length], { x: COLS.country, y, ...opt });
      y -= 22;
    }
    // Centered single-item footer — furniture the reconstructor should drop.
    page.drawText(`Page ${p + 1} of 2`, { x: 280, y: 40, size: 10, font, color: rgb(0, 0, 0) });
  }
  return doc.save();
}

async function wrappedCells() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const opt = { size: 11, font, color: rgb(0, 0, 0) };
  const page = doc.addPage(SIZE);
  drawHeader(page, font, 740);
  // Rows; two of them have a Company name that wraps onto a second line.
  const rows = [
    { f: "Ada", l: "Lovelace", co: ["International Business", "Machines Corporation"], country: "United Kingdom" },
    { f: "Grace", l: "Hopper", co: ["Northwind Events"], country: "United States" },
    { f: "Alan", l: "Turing", co: ["Advanced Micro", "Devices Incorporated"], country: "United Kingdom" },
    { f: "Katherine", l: "Johnson", co: ["Globex"], country: "United States" },
  ];
  let y = 712;
  for (const r of rows) {
    page.drawText(`${r.f} ${r.l}`, { x: COLS.name, y, ...opt });
    page.drawText(email(r.f, r.l), { x: COLS.email, y, ...opt });
    page.drawText(r.co[0], { x: COLS.company, y, ...opt });
    page.drawText(r.country, { x: COLS.country, y, ...opt });
    if (r.co[1]) {
      // Wrapped continuation: only the Company column, one line below.
      page.drawText(r.co[1], { x: COLS.company, y: y - 14, ...opt });
      y -= 36;
    } else {
      y -= 22;
    }
  }
  return doc.save();
}

async function prose() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const opt = { size: 11, font, color: rgb(0, 0, 0) };
  const page = doc.addPage(SIZE);
  const lines = [
    "Welcome to the annual conference. This document sets out the",
    "housekeeping notes for delegates attending in person this year.",
    "Registration opens at eight in the morning on the ground floor,",
    "and the opening keynote begins promptly at nine fifteen sharp.",
    "Please keep your badge visible at all times while on site, and",
    "note that catering cannot accommodate late dietary requests.",
  ];
  let y = 730;
  for (const line of lines) {
    page.drawText(line, { x: 56, y, ...opt }); // all lines share the left margin
    y -= 20;
  }
  return doc.save();
}

async function scanned() {
  // Vector shapes only — no text runs, so there is no text layer to extract.
  const doc = await PDFDocument.create();
  const page = doc.addPage(SIZE);
  for (let i = 0; i < 20; i++) {
    page.drawRectangle({ x: 56, y: 720 - i * 30, width: 400 - (i % 5) * 20, height: 12, color: rgb(0.8, 0.8, 0.8) });
  }
  return doc.save();
}

const fixtures = {
  "delegates-multipage.pdf": await delegatesMultipage(),
  "wrapped-cells.pdf": await wrappedCells(),
  "prose.pdf": await prose(),
  "scanned.pdf": await scanned(),
};

for (const [name, bytes] of Object.entries(fixtures)) {
  writeFileSync(join(OUT, name), bytes);
  console.log("wrote", name, `(${bytes.length} bytes)`);
}
