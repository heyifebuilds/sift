import { afterEach, describe, expect, it, vi } from "vitest";
import { submitFeedback } from "./feedback";

// Regression guard: feedback must never be sent without an explicit,
// non-empty message AND email. submitFeedback must not touch the network
// when either is missing, so nothing can leave the browser by accident.

afterEach(() => {
  vi.restoreAllMocks();
});

describe("submitFeedback", () => {
  it("does not call the network when the message is empty", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await submitFeedback("", "user@example.com");
    expect(res.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not call the network when the email is empty", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await submitFeedback("Great tool", "   ");
    expect(res.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
