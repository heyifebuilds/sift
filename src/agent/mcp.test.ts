// Slice 6: the MCP wrapper. Drives the server the way an agent would and checks
// the slice 3 numbers from test-data/ANSWERS.md come back through it.
import { afterAll, describe, expect, it } from "vitest";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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

  it("the tool list stays small: every session pays for it", () => {
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    const chars = list.result.tools.reduce((n: number, t: any) => n + t.description.length + JSON.stringify(t.inputSchema).length, 0);
    // 0.14.0 sent 31,700 characters here (33,800 with the ledger on, about
    // 9,500 tokens). Shorter descriptions and one full database source shape
    // brought it to about 27,900. Was 48,700 before the repeated blocks were cut.
    expect(chars).toBeLessThan(28_500);
  });

  it("the tool list spells out a database source once, and calls are still checked against the full shape", () => {
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    const text = JSON.stringify(list.result.tools);
    expect(text.match(/"connection"/g)).toHaveLength(1);
    const reply = handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "sift_count", arguments: { source: { type: "duckdb", path: "/x.duckdb", tabel: "crm" } } } }) as any;
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toMatch(/tabel \(did you mean table\?\)/);
  });

  it("every tool description tells the agent when to pick Sift", () => {
    const list = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any;
    for (const t of list.result.tools) {
      expect(t.description).toMatch(/over a few hundred rows/);
      expect(t.description).toMatch(/count that will be quoted/);
      expect(t.description).toMatch(/any check on a change to customer data/);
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

describe("new general tools through MCP", () => {
  const dir = mkdtempSync(join(tmpdir(), "sift-mcp-general-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const tool = async (id: number, name: string, args: Record<string, unknown>) =>
    ((await handleMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })) as any).result;

  it("sift_count takes where and sum", async () => {
    const r = await tool(90, "sift_count", { file: at("product_accounts.csv"), where: { field: "order_count", op: "gt", value: 0 }, sum: "total_value" });
    expect(r.structuredContent.where).toMatchObject({ count: 860, of: 1150, sum: { total: 5702327.58 } });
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
