import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256Hex } from "./sha256";

const node = (s: string) => createHash("sha256").update(s).digest("hex");

describe("sha256Hex gives what Node gives", () => {
  it("on known values", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("around the block edges", () => {
    for (const n of [54, 55, 56, 57, 63, 64, 65, 119, 120, 121, 128, 1000]) {
      const s = "a".repeat(n);
      expect(sha256Hex(s)).toBe(node(s));
    }
  });
  it("on any text, accents and emoji included", () => {
    fc.assert(fc.property(fc.string({ unit: "grapheme", maxLength: 300 }), (s) => sha256Hex(s) === node(s)), { numRuns: 500 });
    expect(sha256Hex("Zoë 你好 🙂")).toBe(node("Zoë 你好 🙂"));
  });
});
