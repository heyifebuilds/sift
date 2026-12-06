// Slice 6: the MCP wrapper. Drives the server the way an agent would and checks
// the slice 3 numbers from test-data/ANSWERS.md come back through it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleMessage } from "./mcp";

const at = (f: string) => fileURLToPath(new URL(`../../test-data/${f}`, import.meta.url));
const RULES = fileURLToPath(new URL("../../rules.companies.json", import.meta.url));
let nextId = 1;
const call = (name: string, args: Record<string, unknown>) => {
  const reply = handleMessage({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }) as {
    result: { content: Array<{ text: string }>; structuredContent?: Record<string, any>; isError: boolean };
  };
  return reply.result;
};

describe("MCP handshake", () => {
  it("initialises and lists the eleven tools", () => {
    const init = handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) as any;
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.tools).toBeDefined();
    expect(handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    expect(list.result.tools.map((t: any) => t.name)).toEqual([
      "sift_profile", "sift_count", "sift_match", "sift_prepare_import", "sift_reshape", "sift_check", "sift_sample",
      "sift_fix_dry_run", "sift_fix_apply", "sift_fix_undo", "sift_check_landed",
    ]);
  });

  it("the three optional tools are off until SIFT_EXTRA_TOOLS=1", () => {
    const names = () => (handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any).result.tools.map((t: any) => t.name);
    expect(names()).not.toContain("sift_compare");
    const off = call("sift_summary", {});
    expect(off.isError).toBe(true);
    expect(off.content[0].text).toMatch(/optional tools .* are off.*SIFT_EXTRA_TOOLS=1/);
    process.env.SIFT_EXTRA_TOOLS = "1";
    try {
      expect(names().slice(-3)).toEqual(["sift_summary", "sift_control", "sift_compare"]);
      expect(names()).toHaveLength(14);
    } finally {
      delete process.env.SIFT_EXTRA_TOOLS;
    }
  });

  it("the tool list stays small: every session pays for it", () => {
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    const chars = list.result.tools.reduce((n: number, t: any) => n + t.description.length + JSON.stringify(t.inputSchema).length, 0);
    // About 9,500 tokens. Was 48,700 characters before the repeated blocks were cut.
    expect(chars).toBeLessThan(40_000);
  });

  it("every tool description tells the agent when to pick Sift", () => {
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    for (const t of list.result.tools) {
      expect(t.description).toMatch(/over a few hundred rows/);
      expect(t.description).toMatch(/count that will be quoted/);
      expect(t.description).toMatch(/any change to customer data/);
      expect(t.inputSchema.type).toBe("object");
    }
  });

  it("unknown methods and tools are errors, not crashes", () => {
    expect((handleMessage({ jsonrpc: "2.0", id: 9, method: "nope" }) as any).error.code).toBe(-32601);
    expect((handleMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "nope" } }) as any).error.code).toBe(-32602);
  });
});

describe("slice 3 through MCP: the agent gets the right numbers", () => {
  it("CRM to product", () => {
    const r = call("sift_match", {
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("product_accounts.csv"), key: "account_id" },
      rules: RULES,
      checks: [
        { name: "never ordered", rows: "right", where: { field: "right.order_count", op: "eq", value: 0 } },
        { name: "never ordered, in CRM", rows: "right", where: { all: [{ field: "right.order_count", op: "eq", value: 0 }, { matched: true }] } },
        { name: "paying, stale", rows: "left", where: { all: [
          { field: "left.status", op: "eq", value: "Paying" },
          { any: [{ field: "right.last_order_date", op: "blank" }, { field: "right.last_order_date", op: "older_than_days", value: 90 }] },
        ] } },
      ],
    });
    expect(r.isError).toBe(false);
    const m = r.structuredContent!;
    expect(m.right.rows).toBe(1150);
    expect(m.left.distinctKeys).toBe(1051);
    expect([m.matched, m.leftOnly, m.rightOnly, m.matchRatePct]).toEqual([1010, 41, 140, "96.1%"]);
    expect(m.checks.map((c: any) => c.count)).toEqual([290, 250, 64]);
    expect(JSON.parse(r.content[0].text)).toEqual(m);
  });

  it("CRM to comms", () => {
    const r = call("sift_match", {
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("comms_contacts.csv"), key: "customer_id" },
      rules: RULES,
      checks: [
        { name: "sent 30d, Cancelled", rows: "right", where: { all: [{ field: "right.last_sent_date", op: "within_days", value: 30 }, { field: "left.status", op: "eq", value: "Cancelled" }] } },
        { name: "sent 30d, unsubscribed", rows: "right", where: { all: [{ field: "right.last_sent_date", op: "within_days", value: 30 }, { field: "right.subscribed", op: "eq", value: "no" }] } },
      ],
    });
    const m = r.structuredContent!;
    expect(m.right.rows).toBe(975);
    expect(m.rightOnly).toBe(75);
    expect(m.checks.map((c: any) => c.count)).toEqual([23, 12]);
  });

  it("sum and average on a check", () => {
    const r = call("sift_match", {
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("product_accounts.csv"), key: "account_id" },
      rules: RULES,
      checks: [{ name: "not in the CRM", rows: "right", sum: "right.total_value", where: { matched: false } }],
    });
    expect(r.isError).toBe(false);
    expect(r.structuredContent!.checks[0].sum).toEqual({
      field: "right.total_value", total: 723259.49, average: 5166.14, values: 140, skipped: 0,
    });
  });

  it("days between sign-up and first order", () => {
    const gap = ["right.signup_date", "right.first_order_date"];
    const r = call("sift_match", {
      left: { file: at("crm_companies.csv"), key: "customer_id" },
      right: { file: at("product_accounts.csv"), key: "account_id" },
      rules: RULES,
      checks: [
        { name: "activated in 30 days", rows: "right", where: { all: [
          { field: "right.signup_date", op: "older_than_days", value: 30 },
          { days_between: gap, op: "gte", value: 0 },
          { days_between: gap, op: "lte", value: 30 },
        ] } },
        { name: "gaps", rows: "right", days: gap, where: { field: "right.account_id", op: "not_blank" } },
      ],
    });
    expect(r.isError).toBe(false);
    expect(r.structuredContent!.checks[0].count).toBe(172);
    expect(r.structuredContent!.checks[1].days.median).toBe(130);
  });

  it("a bad field comes back as a readable tool error", () => {
    const r = call("sift_match", {
      left: { file: at("crm_companies.csv"), key: "cust_id" },
      right: { file: at("comms_contacts.csv"), key: "customer_id" },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/no column called cust_id/);
  });
});

describe("the other tools through MCP", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-"));
  const file = join(dir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), file);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("profile and count", () => {
    const p = call("sift_profile", { file, rules: RULES }).structuredContent!;
    expect([p.rows, p.formats.phone.fixable, p.formats.phone.flagOnly]).toEqual([1200, 260, 15]);
    const c = call("sift_count", { file, rules: RULES }).structuredContent!;
    expect([c.duplicates.exact.duplicateRows, c.duplicates.normalised.duplicateRows, c.invalid.status.invalid]).toEqual([27, 37, 9]);
  });

  it("dry run, stop at the guardrail, apply with the raised limit, undo", () => {
    const d = call("sift_fix_dry_run", { file, fix: "phone", rules: RULES }).structuredContent!;
    expect([d.wouldChange, d.flagged]).toEqual([260, 15]);
    const stopped = call("sift_fix_apply", { file, fix: "phone", rules: RULES, dryRunId: d.dryRunId }).structuredContent!;
    expect(stopped.status).toBe("stopped");
    expect(stopped.reason).toMatch(/21\.7%/);
    const applied = call("sift_fix_apply", { file, fix: "phone", rules: RULES, dryRunId: d.dryRunId, maxShareChanged: 0.25 }).structuredContent!;
    expect(applied.status).toBe("applied");
    expect(applied.receiptId).toMatch(/^rcpt_/);
    const u = call("sift_fix_undo", { receipt: applied.receiptPath }).structuredContent!;
    expect(u.matchesOriginal).toBe(true);
    expect(readFileSync(u.restoredPath).equals(readFileSync(at("crm_companies.csv")))).toBe(true);
  });
});

describe("other formats and the DuckDB engine through MCP", () => {
  it("profiles a Parquet file", async () => {
    const reply = (await handleMessage({ jsonrpc: "2.0", id: 50, method: "tools/call", params: { name: "sift_profile", arguments: { file: at("formats/crm_companies.parquet"), rules: RULES } } })) as any;
    expect(reply.result.isError).toBe(false);
    expect(reply.result.structuredContent.rows).toBe(1200);
    expect(reply.result.structuredContent.formats.phone.fixable).toBe(260);
  });
  it("counts with the DuckDB engine and says so", async () => {
    const reply = (await handleMessage({ jsonrpc: "2.0", id: 51, method: "tools/call", params: { name: "sift_count", arguments: { file: at("crm_companies.csv"), rules: RULES, engine: "duckdb" } } })) as any;
    const c = reply.result.structuredContent;
    expect(c.engine).toBe("duckdb");
    expect([c.duplicates.exact.duplicateRows, c.duplicates.normalised.duplicateRows, c.invalid.status.invalid]).toEqual([27, 37, 9]);
  });
  it("matches an Excel file to a JSON file", async () => {
    const reply = (await handleMessage({ jsonrpc: "2.0", id: 52, method: "tools/call", params: { name: "sift_match", arguments: {
      left: { file: at("formats/crm_companies.xlsx"), key: "customer_id" },
      right: { file: at("formats/product_accounts.json"), key: "account_id" },
    } } })) as any;
    const m = reply.result.structuredContent;
    expect([m.matched, m.leftOnly, m.rightOnly, m.matchRatePct]).toEqual([1010, 41, 140, "96.1%"]);
  });
  it("refuses to fix a file that is not a CSV, and says why", async () => {
    const reply = (await handleMessage({ jsonrpc: "2.0", id: 53, method: "tools/call", params: { name: "sift_fix_dry_run", arguments: { file: at("formats/crm_companies.xlsx"), fix: "phone", rules: RULES } } })) as any;
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/CSV/);
  });
});

describe("preparing an import and checking limits through MCP", () => {
  const CONTACTS = fileURLToPath(new URL("../../rules.contacts.json", import.meta.url));
  const tool = async (name: string, args: Record<string, unknown>) =>
    ((await handleMessage({ jsonrpc: "2.0", id: 60, method: "tools/call", params: { name, arguments: args } })) as any).result;
  it("sift_prepare_import counts the reasons", async () => {
    const r = await tool("sift_prepare_import", {
      list: { file: at("outreach_prospects.csv"), key: "email" },
      against: [
        { label: "already in the sending tool", file: at("sending_tool_existing.csv"), key: "email" },
        { label: "Cancelled in the CRM", file: at("crm_companies.csv"), key: "email", where: { field: "right.status", op: "eq", value: "Cancelled" } },
        { label: "unsubscribed", file: at("comms_contacts.csv"), key: "contact_email", where: { field: "right.subscribed", op: "eq", value: "no" } },
      ],
      rules: CONTACTS,
    });
    expect(r.isError).toBe(false);
    expect([r.structuredContent.held, r.structuredContent.ready]).toEqual([148, 652]);
    expect(r.structuredContent.filesWritten).toEqual([]);
  });
  it("sift_check fails the list and names the limits", async () => {
    const r = await tool("sift_check", { file: at("outreach_prospects.csv"), rules: CONTACTS });
    expect(r.structuredContent.status).toBe("fail");
    expect(r.structuredContent.failed).toEqual(["duplicates", "not_standard.email"]);
  });
  it("sift_check explains a rules file with no limits", async () => {
    const r = await tool("sift_check", { file: at("crm_companies.csv"), rules: RULES });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/no limits/);
  });
});

describe("sift_summary through MCP", () => {
  beforeAll(() => { process.env.SIFT_EXTRA_TOOLS = "1"; });
  afterAll(() => { delete process.env.SIFT_EXTRA_TOOLS; });
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-measures-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const DEFS = fileURLToPath(new URL("../../measures.sample.json", import.meta.url));
  const history = join(dir, "measures-history.jsonl");

  it("hands back the latest 13 months by default, and records the run", () => {
    const r = call("sift_summary", { definitions: DEFS, history });
    expect(r.isError).toBe(false);
    const m = r.structuredContent!;
    expect(m.monthsTotal).toBe(34);
    expect(m.months.length).toBe(13);
    expect(m.months[12]).toMatchObject({ month: "2026-10", active: 222, activeSharePct: "19.3%", repeated: null });
    expect(m.months[11]).toMatchObject({ month: "2026-09", activationRatePct: "74.1%", repeatRatePct: "44.4%", winBackRatePct: "8.4%" });
    expect(m.history).toMatchObject({ recorded: true, changes: [] });
    expect(m.totals).toEqual({ orders: 26241, accountsWithOrders: 860, revenue: 5702327.58 });
    expect(m.summaryCheck).toMatchObject({ disagree: { order_count: 12 }, accounts: { total: 12 } });
    // Account IDs only in the summary check, where they are the finding.
    const { summaryCheck: _, ...rest } = m;
    expect(JSON.stringify(rest)).not.toContain("CUS-");
  });

  it("the same run again records nothing; months: 0 hands back all of them", () => {
    const r = call("sift_summary", { definitions: DEFS, history, months: 0 });
    expect(r.structuredContent!.months.length).toBe(34);
    expect(r.structuredContent!.history.recorded).toBe(false);
  });

  it("new definitions come back as a readable refusal", () => {
    const defs = JSON.parse(readFileSync(DEFS, "utf8"));
    const p = join(dir, "defs-90.json");
    const testData = fileURLToPath(new URL("../../", import.meta.url));
    defs.accounts.file = join(testData, defs.accounts.file);
    defs.orders.file = join(testData, defs.orders.file);
    defs.dormant_after_days = 90;
    writeFileSync(p, JSON.stringify(defs));
    const r = call("sift_summary", { definitions: p, history });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/different definitions/);
  });
});

describe("fix mode through MCP", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-fixmode-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const crm = join(dir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), crm);
  const sr = JSON.parse(readFileSync(fileURLToPath(new URL("../../status.sample.json", import.meta.url)), "utf8"));
  sr.source.file = at("product_accounts.csv");
  const status = join(dir, "status.json");
  writeFileSync(status, JSON.stringify(sr));

  it("status: dry run, apply with the limit raised, then check it landed", () => {
    const d = call("sift_fix_dry_run", { file: crm, fix: "status", fixRules: status, rules: RULES });
    expect(d.isError).toBe(false);
    expect(d.structuredContent!).toMatchObject({ wouldChange: 597, flagged: 153 });
    const a = call("sift_fix_apply", { file: crm, fix: "status", fixRules: status, rules: RULES, dryRunId: d.structuredContent!.dryRunId, maxShareChanged: 0.5 });
    expect(a.structuredContent!).toMatchObject({ status: "applied", rowsChanged: 597 });
    const l = call("sift_check_landed", { receipt: a.structuredContent!.receiptPath, export: a.structuredContent!.outputPath });
    expect(l.structuredContent!).toMatchObject({ landed: 597, allLanded: true });
  });

  it("status without its rules file is a readable error", () => {
    const r = call("sift_fix_dry_run", { file: crm, fix: "status", rules: RULES });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/needs fixRules/);
  });
});

describe("sift_sample through MCP", () => {
  it("samples and traces, and refuses personal fields", async () => {
    const tool = async (args: Record<string, unknown>) =>
      ((await handleMessage({ jsonrpc: "2.0", id: 70, method: "tools/call", params: { name: "sift_sample", arguments: args } })) as any).result;
    const args = {
      seed: "audit-2026-11", asOf: "2026-11-01",
      groups: [{ name: "won", file: at("product_accounts.csv"), key: "account_id", size: 10, where: { field: "left.first_order_date", op: "within_days", value: 90 } }],
      trace: [{ label: "comms", file: at("comms_contacts.csv"), key: "customer_id", fields: ["journey"] }],
    };
    const r = await tool(args);
    expect(r.isError).toBe(false);
    expect(r.structuredContent.groups[0]).toMatchObject({ eligible: 135, sampled: 10 });
    expect(r.structuredContent.summary.won.comms).toEqual({ found: 9, missing: 1 });
    const bad = await tool({ ...args, trace: [{ label: "comms", file: at("comms_contacts.csv"), key: "customer_id", fields: ["contact_email"] }] });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/personal/);
  });
});

describe("more fixes through MCP", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-more-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const crm = join(dir, "crm_companies.csv");
  copyFileSync(at("crm_companies.csv"), crm);

  it("postcode and company_name dry runs, and mark_duplicates applied then undone", () => {
    expect(call("sift_fix_dry_run", { file: crm, fix: "postcode", rules: RULES }).structuredContent!.wouldChange).toBe(140);
    expect(call("sift_fix_dry_run", { file: crm, fix: "company_name", rules: RULES }).structuredContent!.wouldChange).toBe(80);
    const d = call("sift_fix_dry_run", { file: crm, fix: "mark_duplicates", rules: RULES }).structuredContent!;
    expect(d).toMatchObject({ wouldMark: 37, column: "sift_duplicate_of" });
    const a = call("sift_fix_apply", { file: crm, fix: "mark_duplicates", rules: RULES, dryRunId: d.dryRunId }).structuredContent!;
    expect(a).toMatchObject({ status: "applied", rowsChanged: 37 });
    const u = call("sift_fix_undo", { receipt: a.receiptPath }).structuredContent!;
    expect(u.matchesOriginal).toBe(true);
  });
});

describe("control and difference through MCP", () => {
  beforeAll(() => { process.env.SIFT_EXTRA_TOOLS = "1"; });
  afterAll(() => { delete process.env.SIFT_EXTRA_TOOLS; });
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-difference-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const difference = (f: string) => at(`difference/${f}`);

  it("picks the control, then reads 8.7 points of difference against it", () => {
    const h = call("sift_control", { file: difference("lift_customers.csv"), key: "customer_id", share: 0.15, seed: "difference-2026-07", outputDir: dir }).structuredContent!;
    expect(h).toMatchObject({ eligible: 4000, heldOut: 595 });
    expect(readFileSync(h.controlPath, "utf8")).toBe(readFileSync(difference("lift_control.csv"), "utf8"));
    const r = call("sift_compare", {
      control: { file: h.controlPath },
      customers: { file: difference("lift_customers.csv"), key: "customer_id", signupDate: "signup_date" },
      orders: { file: difference("lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
      sends: { file: difference("lift_sends.csv"), key: "customer_id", date: "sent_date" },
      start: "2026-07-01", end: "2026-10-01", outcome: "ordered", label: "T-001", history: join(dir, "difference.jsonl"),
    }).structuredContent!;
    expect(r).toMatchObject({ verdict: "higher", groups: { messaged: 3405, control: 595 }, leaks: { controlMessaged: 7 }, history: { recorded: true } });
    expect(r.words).toContain("8.7 points higher (range 4.6 to 12.6)");
    expect(JSON.stringify(r)).not.toMatch(/CUS-L/);
  });

  it("refuses a misspelt argument instead of dropping it, and names a missing one", () => {
    const args = {
      control: { file: difference("lift_control.csv") }, customers: { file: difference("lift_customers.csv"), key: "customer_id", signup: "signup_date" },
      orders: { file: difference("lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
      start: "2026-07-01", end: "2026-10-01", outcome: "ordered",
    };
    const bad = call("sift_compare", args);
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/customers has signup \(did you mean signupDate\?\), which Sift doesn't know\. It takes file, key, signupDate\./);
    const { orders: _, ...noOrders } = args;
    const missing = call("sift_compare", { ...noOrders, customers: { file: difference("lift_customers.csv"), key: "customer_id" } });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toMatch(/orders is required: \{file, key, date, value\}/);
  });

  it("refuses an outcome it doesn't know", () => {
    const r = handleMessage({ jsonrpc: "2.0", id: 80, method: "tools/call", params: { name: "sift_compare", arguments: {
      control: { file: difference("lift_control.csv") }, customers: { file: difference("lift_customers.csv"), key: "customer_id" },
      orders: { file: difference("lift_orders.csv"), key: "customer_id", date: "order_date", value: "value" },
      start: "2026-07-01", end: "2026-10-01", outcome: "clicks" } } }) as any;
    expect(r.result.isError).toBe(true);
  });
});

describe("new general tools through MCP", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-general-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const tool = async (id: number, name: string, args: Record<string, unknown>) =>
    ((await handleMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })) as any).result;

  it("sift_count takes where and sum", async () => {
    const r = await tool(90, "sift_count", { file: at("product_accounts.csv"), where: { field: "order_count", op: "gt", value: 0 }, sum: "total_value" });
    expect(r.structuredContent.where).toMatchObject({ count: 860, of: 1150, sum: { total: 5702327.58 } });
  });

  it("sift_reshape proposes, then writes only the agreed mapping", async () => {
    const file = join(dir, "supplier_rooms.csv");
    copyFileSync(at("supplier_rooms.csv"), file);
    const proposed = await tool(91, "sift_reshape", { file, template: at("booking_form_template.csv") });
    expect(proposed.structuredContent.status).toBe("proposed");
    expect(proposed.structuredContent.filesWritten).toEqual([]);
    const mapping = { ...proposed.structuredContent.mappingToConfirm, "Booking Reference": "Ref", "Arrival Date": "Check-in", "Nightly Rate": "Price per night", "Booking Channel": { value: "Agent" } };
    const written = await tool(92, "sift_reshape", { file, template: at("booking_form_template.csv"), mapping });
    expect(written.structuredContent).toMatchObject({ status: "written", rowsOut: 8, readiness: { ready: false, blockers: 1 } });
  });

  it("the general fixes take column and params; status refuses them", async () => {
    const rules = join(dir, "rules.json");
    writeFileSync(rules, JSON.stringify({ guardrails: { stop_if_share_of_rows_changed_over: 0.5 } }));
    const d = await tool(93, "sift_fix_dry_run", { file: at("price_list.csv"), rules, fix: "case", column: "supplier_status", params: { style: "upper" } });
    expect(d.structuredContent.wouldChange).toBe(11);
    const bad = await tool(94, "sift_fix_dry_run", { file: at("price_list.csv"), rules, fix: "mark_duplicates", column: "sku" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/not column or params/);
  });
});

describe("wrongly shaped arguments", () => {
  const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;
  it("names the missing field instead of failing inside the tool", () => {
    const r = call("sift_count", { file: at("crm_companies.csv"), duplicates: { on: ["email"] } });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("duplicates needs fields. You sent: on.");
  });
  it("says what kind of value a field takes", () => {
    const r = call("sift_count", { file: at("crm_companies.csv"), missing: "email" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("missing should be a list.");
  });
});
