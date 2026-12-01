// Round 3 (browser): a date is never a phone, and a small column keeps its
// type with one odd value, so the odd value stays flagged.
import { describe, expect, it } from "vitest";
import { looksLikePhone, needsPhoneNormalize } from "./normalize";
import { profileDataset } from "./profile";
import { suggestFixesDeep } from "./suggest";
import type { Dataset } from "./types";

describe("dates are not phone numbers", () => {
  it.each(["2024-01-15", "15/01/2024", "01/15/2024", "2024.03.10"])("%s", (v) => {
    expect(looksLikePhone(v)).toBe(false);
    expect(needsPhoneNormalize(v)).toBe(false);
  });
  it.each(["555-123-4567", "+44 20 7946 0958", "(555) 987-6543"])("%s is still a phone", (v) => {
    expect(looksLikePhone(v)).toBe(true);
  });
  it("a date column with one bad value is a date column, and no phone fix is offered", () => {
    const ds = { columns: ["Signup Date"], rows: [["2024-01-15"], ["2024-02-03"], ["2024-01-15"], [""], ["2024-03-10"], ["not a date"]] } as Dataset;
    const profiles = profileDataset(ds);
    expect(profiles[0].inferredType).toBe("date");
    const s = suggestFixesDeep(ds, profiles);
    expect(s.some((x) => /phone/i.test(x.title))).toBe(false);
  });
});

describe("small columns keep their type with one odd value", () => {
  it("3 numbers and 'abc' is a number column", () => {
    const ds = { columns: ["Amount"], rows: [["1200.50"], ["300"], ["0.1"], ["abc"]] } as Dataset;
    expect(profileDataset(ds)[0].inferredType).toBe("number");
  });
  it("2 numbers and 2 words is still text", () => {
    const ds = { columns: ["x"], rows: [["1"], ["2"], ["a"], ["b"]] } as Dataset;
    expect(profileDataset(ds)[0].inferredType).toBe("text");
  });
});
