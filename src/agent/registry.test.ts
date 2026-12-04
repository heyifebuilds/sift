// The MCP registry entry (server.json) against the package it points at. The
// registry checks that the npm package's mcpName equals the server name, so a
// drift here would fail the listing after a release is already live.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (p: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../${p}`, import.meta.url)), "utf8"));
const server = read("server.json");
const pkg = read("packages/siftdata/package.json");

describe("server.json", () => {
  it("is named as the package's mcpName, under the repository owner's namespace", () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.name).toMatch(/^io\.github\.heyifebuilds\//);
  });
  it("points at the npm package, at the package's version, over stdio", () => {
    expect(server.packages).toEqual([{ registryType: "npm", identifier: pkg.name, version: pkg.version, transport: { type: "stdio" } }]);
    expect(server.version).toBe(pkg.version);
  });
  it("keeps its description within the registry's 100 characters", () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
  });
});
