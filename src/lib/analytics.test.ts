import { describe, expect, it } from "vitest";
import { rowBucket } from "./analytics";

describe("rowBucket", () => {
  it("bands row counts around the candidate free-line thresholds", () => {
    expect(rowBucket(0)).toBe("0-1k");
    expect(rowBucket(999)).toBe("0-1k");
    expect(rowBucket(1_000)).toBe("1k-5k");
    expect(rowBucket(4_999)).toBe("1k-5k");
    expect(rowBucket(5_000)).toBe("5k-10k");
    expect(rowBucket(9_999)).toBe("5k-10k");
    expect(rowBucket(10_000)).toBe("10k-50k");
    expect(rowBucket(49_999)).toBe("10k-50k");
    expect(rowBucket(50_000)).toBe("50k-100k");
    expect(rowBucket(99_999)).toBe("50k-100k");
    expect(rowBucket(100_000)).toBe("100k+");
    expect(rowBucket(2_500_000)).toBe("100k+");
  });

  it("has no gaps: every boundary lands in exactly one band", () => {
    // The 5k and 10k edges are the ones a free line would sit on, so pin them:
    // a file exactly on the line reads as the larger band, never the smaller.
    expect(rowBucket(5_000)).not.toBe("1k-5k");
    expect(rowBucket(10_000)).not.toBe("5k-10k");
  });
});
