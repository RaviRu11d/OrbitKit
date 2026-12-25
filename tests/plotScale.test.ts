import { describe, expect, it } from "vitest";
import {
  computeScaledBounds,
  errorBarEndpoints,
  formatLogTickValue,
  generateAxisTicks,
  isValidForScale,
  padRange,
  padScaledBounds,
  scaleValue,
  unscaleValue,
} from "../src/utils/plotScale";

describe("isValidForScale", () => {
  it("accepts all finite values on a linear scale", () => {
    expect(isValidForScale(-5, "linear")).toBe(true);
    expect(isValidForScale(0, "linear")).toBe(true);
    expect(isValidForScale(2.5, "linear")).toBe(true);
  });

  it("rejects non-finite values on a linear scale", () => {
    expect(isValidForScale(Number.NaN, "linear")).toBe(false);
    expect(isValidForScale(Number.POSITIVE_INFINITY, "linear")).toBe(false);
    expect(isValidForScale(Number.NEGATIVE_INFINITY, "linear")).toBe(false);
  });

  it("accepts only positive finite values on a log scale", () => {
    expect(isValidForScale(1e-9, "log")).toBe(true);
    expect(isValidForScale(1, "log")).toBe(true);
    expect(isValidForScale(0, "log")).toBe(false);
    expect(isValidForScale(-3, "log")).toBe(false);
    expect(isValidForScale(Number.NaN, "log")).toBe(false);
    expect(isValidForScale(Number.POSITIVE_INFINITY, "log")).toBe(false);
  });
});

describe("scaleValue / unscaleValue", () => {
  it("passes linear values through unchanged", () => {
    expect(scaleValue(42, "linear")).toBe(42);
    expect(unscaleValue(42, "linear")).toBe(42);
    expect(scaleValue(-7.5, "linear")).toBe(-7.5);
  });

  it("maps log values to base-10 exponents", () => {
    expect(scaleValue(1000, "log")).toBeCloseTo(3);
    expect(scaleValue(0.01, "log")).toBeCloseTo(-2);
    expect(scaleValue(1, "log")).toBe(0);
  });

  it("round-trips positive values through log scaling", () => {
    for (const v of [1e-8, 0.37, 12.5, 9.8e6]) {
      const rt = unscaleValue(scaleValue(v, "log"), "log");
      expect(Math.abs(rt / v - 1)).toBeLessThan(1e-9);
    }
  });

  it("returns NaN for non-positive or non-finite log inputs", () => {
    expect(Number.isNaN(scaleValue(0, "log"))).toBe(true);
    expect(Number.isNaN(scaleValue(-4, "log"))).toBe(true);
    expect(Number.isNaN(scaleValue(Number.NaN, "log"))).toBe(true);
    expect(Number.isNaN(unscaleValue(Number.NaN, "log"))).toBe(true);
  });

  it("clamps extreme log exponents so unscaled values stay finite", () => {
    const huge = unscaleValue(500, "log");
    const tiny = unscaleValue(-500, "log");
    expect(Number.isFinite(huge)).toBe(true);
    expect(Number.isFinite(tiny)).toBe(true);
    expect(huge).toBeGreaterThan(0);
    expect(tiny).toBeGreaterThan(0);
  });
});

describe("formatLogTickValue", () => {
  it("formats exact decades as plain decimals or exponent notation", () => {
    expect(formatLogTickValue(1)).toBe("1");
    expect(formatLogTickValue(10)).toBe("10");
    expect(formatLogTickValue(100)).toBe("100");
    expect(formatLogTickValue(0.1)).toBe("0.1");
    expect(formatLogTickValue(0.01)).toBe("0.01");
    expect(formatLogTickValue(1000)).toBe("1e3");
    expect(formatLogTickValue(0.001)).toBe("1e-3");
  });

  it("formats sub-decade ticks compactly", () => {
    expect(formatLogTickValue(2)).toBe("2");
    expect(formatLogTickValue(5)).toBe("5");
    expect(formatLogTickValue(2.5)).toBe("2.5");
  });

  it("returns an empty string for non-positive values", () => {
    expect(formatLogTickValue(0)).toBe("");
    expect(formatLogTickValue(-10)).toBe("");
  });
});

describe("generateAxisTicks", () => {
  it("returns clean ticks for a linear scale", () => {
    const ticks = generateAxisTicks(0, 10, "linear", 6);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) {
      expect(tick.value).toBeGreaterThanOrEqual(0);
      expect(tick.value).toBeLessThanOrEqual(10);
      expect(typeof tick.label).toBe("string");
    }
  });

  it("includes 2x and 5x decade multiples inside a sub-decade log range", () => {
    const ticks = generateAxisTicks(2, 8, "log", 6);
    const values = ticks.map((tick) => tick.value);
    expect(values).toContain(2);
    expect(values).toContain(5);
    expect(values.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThan(values[i - 1]);
    }
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(2);
      expect(value).toBeLessThanOrEqual(8);
    }
  });

  it("falls back to integer ticks when zoomed inside a single decade step", () => {
    const ticks = generateAxisTicks(0.3, 0.7, "log", 6);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const tick of ticks) {
      expect(tick.value).toBeGreaterThanOrEqual(0.3 - 1e-12);
      expect(tick.value).toBeLessThanOrEqual(0.7 + 1e-12);
    }
    expect(ticks.map((tick) => tick.value)).toContain(0.5);
  });

  it("uses decade ticks when at least two decades are visible", () => {
    const ticks = generateAxisTicks(1, 1000, "log", 6);
    const values = ticks.map((tick) => tick.value);
    expect(values).toEqual([1, 10, 100, 1000]);
  });

  it("returns no ticks for invalid log ranges", () => {
    expect(generateAxisTicks(0, 10, "log")).toEqual([]);
    expect(generateAxisTicks(-5, 10, "log")).toEqual([]);
    expect(generateAxisTicks(5, 5, "log")).toEqual([]);
    expect(generateAxisTicks(10, 1, "log")).toEqual([]);
  });
});

describe("padRange", () => {
  it("pads a linear range symmetrically by fraction", () => {
    expect(padRange(0, 10, "linear", 0.05)).toEqual([-0.5, 10.5]);
  });

  it("keeps a padded log range positive", () => {
    const [lo, hi] = padRange(1, 100, "log", 0.05)!;
    expect(lo).toBeGreaterThan(0);
    expect(hi).toBeGreaterThan(lo);
    expect(lo).toBeCloseTo(Math.pow(10, -0.1));
    expect(hi).toBeCloseTo(Math.pow(10, 2.1));
  });

  it("expands a single-value log range in log space", () => {
    const [lo, hi] = padRange(10, 10, "log")!;
    expect(lo).toBeLessThan(10);
    expect(hi).toBeGreaterThan(10);
    expect(lo).toBeCloseTo(Math.pow(10, 0.5));
    expect(hi).toBeCloseTo(Math.pow(10, 1.5));
  });

  it("rejects inverted or log-invalid ranges", () => {
    expect(padRange(5, 1, "linear")).toBeNull();
    expect(padRange(-1, 5, "log")).toBeNull();
    expect(padRange(0, 5, "log")).toBeNull();
  });
});

describe("errorBarEndpoints", () => {
  it("returns symmetric endpoints for positive linear errors", () => {
    expect(errorBarEndpoints(10, 2, "linear")).toEqual({ low: 8, high: 12 });
  });

  it("rejects non-positive or non-finite errors", () => {
    expect(errorBarEndpoints(10, 0, "linear")).toBeNull();
    expect(errorBarEndpoints(10, -1, "linear")).toBeNull();
    expect(errorBarEndpoints(10, Number.NaN, "linear")).toBeNull();
    expect(errorBarEndpoints(10, Number.POSITIVE_INFINITY, "linear")).toBeNull();
  });

  it("clamps log lower ends to the provided floor", () => {
    const ends = errorBarEndpoints(10, 20, "log", 0.5);
    expect(ends).not.toBeNull();
    expect(ends!.low).toBe(0.5);
    expect(ends!.high).toBe(30);
  });

  it("falls back to a tiny positive floor when none is given", () => {
    const ends = errorBarEndpoints(1, 5, "log");
    expect(ends).not.toBeNull();
    expect(ends!.low).toBeGreaterThan(0);
    expect(ends!.low).toBeLessThan(1);
    expect(ends!.high).toBe(6);
  });

  it("rejects invalid y values on a log scale", () => {
    expect(errorBarEndpoints(0, 1, "log")).toBeNull();
    expect(errorBarEndpoints(-2, 1, "log")).toBeNull();
  });
});

describe("computeScaledBounds / padRange bounds helpers", () => {
  it("computes linear bounds with padding", () => {
    const bounds = computeScaledBounds([1, 2, 3], [4, 5, 6], { padFraction: 0.05 });
    expect(bounds).not.toBeNull();
    expect(bounds!.xMin).toBeCloseTo(0.9);
    expect(bounds!.xMax).toBeCloseTo(3.1);
    expect(bounds!.yMin).toBeCloseTo(3.9);
    expect(bounds!.yMax).toBeCloseTo(6.1);
  });

  it("returns null for empty or all-invalid input", () => {
    expect(computeScaledBounds([], [], {})).toBeNull();
    expect(computeScaledBounds([0, 0], [0, 0], { xScale: "log", yScale: "log" })).toBeNull();
  });

  it("skips non-positive values when a log scale is active", () => {
    const bounds = computeScaledBounds([0, 1, 100], [1, 2, 3], { xScale: "log" });
    expect(bounds).not.toBeNull();
    expect(bounds!.xMin).toBeGreaterThan(0);
    expect(bounds!.xMin).toBeLessThan(1);
    expect(bounds!.xMax).toBeGreaterThan(100);
  });

  it("keeps log Y bounds positive when error bars dip below zero", () => {
    const bounds = computeScaledBounds(
      [1, 2], [10, 100],
      { yScale: "log", errs: [20, 50], padFraction: 0.05 },
    );
    expect(bounds).not.toBeNull();
    expect(bounds!.yMin).toBeGreaterThan(1);
    expect(bounds!.yMax).toBeGreaterThan(100);
  });

  it("is not contaminated by tiny positive X values on log Y", () => {
    const bounds = computeScaledBounds(
      [1e-9, 1e-8], [10, 100],
      { yScale: "log", errs: [20, 50], padFraction: 0.05 },
    );
    expect(bounds).not.toBeNull();
    expect(bounds!.yMin).toBeGreaterThan(1);
  });

  it("expands log Y bounds to include sub-1 error floors", () => {
    const bounds = computeScaledBounds(
      [1], [0.8],
      { yScale: "log", errs: [0.5], padFraction: 0.05 },
    );
    expect(bounds).not.toBeNull();
    expect(bounds!.yMin).toBeGreaterThan(0);
    expect(bounds!.yMin).toBeLessThan(0.8);
    expect(bounds!.yMax).toBeGreaterThan(0.8);
  });
});