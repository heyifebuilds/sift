// Sample and trace: pick customers repeatably and follow each one through
// every file. Numbers from test-data/ANSWERS.md, worked out in plain Python.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Papa from "papaparse";
import { at } from "./answerkey.testutil";
import { sampleAndTrace, type SampleRequest } from "./sample";

const dir = mkdtempSync(join(tmpdir(), "sift-sample-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const NEW_IDS = "CUS-00479 CUS-00831 CUS-00334 CUS-00010 CUS-00861 CUS-01025 CUS-01113 CUS-01092 CUS-00277 CUS-01028 CUS-00274 CUS-00770 CUS-00326 CUS-00615 CUS-01020 CUS-00540 CUS-01117 CUS-00971 CUS-00661 CUS-00751".split(" ");
const WON_IDS = "CUS-00494 CUS-01110 CUS-00479 CUS-01134 CUS-00600 CUS-00249 CUS-00146 CUS-00997 CUS-00896 CUS-00008".split(" ");

const request = (over: Partial<SampleRequest> = {}): SampleRequest => ({
  seed: "audit-2026-11",
  asOf: "2026-11-01",
  groups: [
    { name: "trial", file: at("crm_companies.csv"), key: "customer_id", size: 20,
      where: { all: [{ field: "left.status", op: "eq", value: "Trial" }, { field: "left.created_date", op: "within_days", value: 365 }] } },
    { name: "won", file: at("product_accounts.csv"), key: "account_id", size: 10,
      where: { field: "left.first_order_date", op: "within_days", value: 90 } },
  ],
  trace: [
    { label: "CRM", file: at("crm_companies.csv"), key: "customer_id", fields: ["status", "owner", "last_activity_date"] },
    { label: "product", file: at("product_accounts.csv"), key: "account_id", fields: ["signup_date", "first_order_date", "order_count"] },
    { label: "comms", file: at("comms_contacts.csv"), key: "customer_id", fields: ["subscribed", "journey", "last_sent_date"] },
    { label: "orders", file: at("orders.csv"), key: "account_id", fields: ["order_date"] },
  ],
  ...over,
});

describe("picking the sample", () => {
  it("eligible counts and the exact customers, in rank order", async () => {
    const r = await sampleAndTrace(request());
    expect(r.groups.map((g) => [g.name, g.eligible, g.sampled])).toEqual([["trial", 82, 20], ["won", 135, 10]]);
    expect(r.groups[0].ids).toEqual(NEW_IDS);
    expect(r.groups[1].ids).toEqual(WON_IDS);
    expect(r.inMoreThanOneGroup).toEqual(["CUS-00479"]);
  });
  it("the same seed gives the same customers whatever order the rows are in", async () => {
    const text = readFileSync(at("crm_companies.csv"), "utf8").trim().split("\n");
    const shuffled = join(dir, "crm_shuffled.csv");
    writeFileSync(shuffled, [text[0], ...text.slice(1).reverse()].join("\n") + "\n");
    const req = request();
    req.groups[0].file = shuffled;
    expect((await sampleAndTrace(req)).groups[0].ids).toEqual(NEW_IDS);
  });
  it("a new seed gives a fresh sample", async () => {
    const r = await sampleAndTrace(request({ seed: "audit-2026-12" }));
    expect(r.groups[0].ids).not.toEqual(NEW_IDS);
    expect(r.groups[0].sampled).toBe(20);
  });
});

describe("tracing each customer", () => {
  it("found and missing per file, per group", async () => {
    const r = await sampleAndTrace(request());
    expect(r.summary.trial).toEqual({ CRM: { found: 20, missing: 0 }, product: { found: 19, missing: 1 }, comms: { found: 18, missing: 2 }, orders: { found: 16, missing: 4 } });
    expect(r.summary.won).toEqual({ CRM: { found: 10, missing: 0 }, product: { found: 10, missing: 0 }, comms: { found: 9, missing: 1 }, orders: { found: 10, missing: 0 } });
  });
  it("what the trace shows for the first of each group", async () => {
    const r = await sampleAndTrace(request());
    const first = r.records.find((x) => x.group === "trial" && x.id === "CUS-00479")!;
    expect(first.traces.CRM).toEqual({ found: true, rows: 1, values: { status: ["Trial"], owner: ["Chris Doyle"], last_activity_date: ["2026-08-22"] } });
    expect(first.traces.product.values).toEqual({ signup_date: ["2026-07-17"], first_order_date: ["2026-08-26"], order_count: ["21"] });
    expect(first.traces.comms.values).toEqual({ subscribed: ["yes"], journey: ["Reorder alert"], last_sent_date: ["2026-10-23"] });
    expect(first.traces.orders.rows).toBe(21);
    expect(first.traces.orders.values.order_date).toEqual(["2026-08-26", "2026-08-27", "2026-09-03", "2026-09-04", "2026-09-07"]);
    const won = r.records.find((x) => x.group === "won" && x.id === "CUS-00494")!;
    expect(won.traces.CRM.values).toEqual({ status: ["Paying"], owner: ["Pat Nolan"], last_activity_date: ["2026-09-16"] });
    expect(won.traces.orders.rows).toBe(43);
  });
  it("names where each customer is missing", async () => {
    const r = await sampleAndTrace(request());
    const missingComms = r.records.filter((x) => x.group === "won" && x.missingFrom.includes("comms"));
    expect(missingComms).toHaveLength(1);
    expect(r.records.filter((x) => x.group === "trial" && x.missingFrom.includes("orders"))).toHaveLength(4);
  });
  it("writes the trace as evidence, one row per customer, file and field", async () => {
    const crm = join(dir, "crm.csv");
    copyFileSync(at("crm_companies.csv"), crm);
    const req = request({ write: true });
    req.groups[0].file = crm;
    const r = await sampleAndTrace(req);
    const rows = Papa.parse<Record<string, string>>(readFileSync(r.samplePath!, "utf8"), { header: true, skipEmptyLines: true }).data;
    expect(Object.keys(rows[0])).toEqual(["group", "id", "source", "found", "rows", "field", "values"]);
    expect(rows.filter((x) => x.group === "trial" && x.source === "orders" && x.found === "no")).toHaveLength(4);
    expect(r.filesWritten).toEqual([r.samplePath]);
  });
});

describe("guardrails", () => {
  it("refuses personal fields unless asked, so names and emails stay out of the model", async () => {
    const req = request();
    req.trace[0].fields = ["status", "email"];
    await expect(sampleAndTrace(req)).rejects.toThrow(/email.*allowPersonalFields/);
    req.allowPersonalFields = true;
    const r = await sampleAndTrace(req);
    expect(r.records[0].traces.CRM.values.email).toBeDefined();
    expect(r.warnings.join(" ")).toMatch(/personal/);
  });
  it("caps the sample at 100 customers", async () => {
    const req = request();
    req.groups[0].size = 101;
    await expect(sampleAndTrace(req)).rejects.toThrow(/100/);
  });
  it("a group's condition can only use its own file", async () => {
    const req = request();
    req.groups[1].where = { field: "right.status", op: "eq", value: "Paying" };
    await expect(sampleAndTrace(req)).rejects.toThrow(/left\./);
  });
  it("a date condition needs today's date", async () => {
    await expect(sampleAndTrace(request({ asOf: undefined }))).rejects.toThrow(/asOf/);
  });
});
