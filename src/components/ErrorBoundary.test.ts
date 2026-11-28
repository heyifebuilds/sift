import { describe, expect, it } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

// The full fallback UI is verified in the browser preview; here we just lock the
// activation contract: a thrown render error flips the boundary into its error
// state (so it shows the fallback instead of a blank black screen).

describe("ErrorBoundary", () => {
  it("switches to the error state when a child throws", () => {
    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ hasError: true });
  });
});
