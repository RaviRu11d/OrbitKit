import { describe, expect, it } from "vitest";
import {
  applyStretch,
  computeLimits,
  linearToGray,
  minmaxLimits,
  percentileLimits,
  zscaleLimits,
  type StretchMode,
} from "../src/utils/stretch";

describe("linearToGray", () => {
  it("maps min to 0 and max to 255", () => {
    const out = linearToGray(new Float32Array([0, 255]), 0, 255);
    expect(out).toHaveLength(8);
    expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 255]);
    expect([out[4], out[5], out[6], out[7]]).toEqual([255, 255, 255, 255]);
  });

  it("rounds the midpoint to 128", () => {
    // 255 * 127 / 254 = 127.5, which rounds to 128.
    const out = linearToGray(new Float32Array([127]), 0, 254);
    expect(out[1]).toBe(128);
  });

  it("clamps below min to 0 and above max to 255", () => {
    const out = linearToGray(new Float32Array([-10, 300]), 0, 255);
    expect(out[1]).toBe(0);
    expect(out[5]).toBe(255);
    expect(out[3]).toBe(255); // alpha stays 255 for finite values
    expect(out[7]).toBe(255);
  });

  it("makes NaN fully transparent", () => {
    const out = linearToGray(new Float32Array([Number.NaN]), 0, 255);
    expect([out[0], out[1], out[2], out[3]]).toEqual([0, 0, 0, 0]);
  });

  it("makes infinities fully transparent", () => {
    const out = linearToGray(new Float32Array([Infinity, -Infinity]), 0, 255);
    expect(out[3]).toBe(0);
    expect(out[7]).toBe(0);
  });

  it("renders mid-gray when max equals min", () => {
    const out = linearToGray(new Float32Array([5, 5, 9]), 5, 5);
    expect(out[1]).toBe(128);
    expect(out[5]).toBe(128);
    expect(out[9]).toBe(128);
    expect(out[3]).toBe(255);
  });

  it("renders mid-gray when max is below min", () => {
    const out = linearToGray(new Float32Array([1]), 10, 0);
    expect(out[1]).toBe(128);
  });

  it("returns four bytes per input sample", () => {
    expect(linearToGray(new Float32Array(123), 0, 1)).toHaveLength(123 * 4);
  });
});

const ALL_MODES: StretchMode[] = ["linear", "sqrt", "log", "asinh"];

describe("applyStretch", () => {
  it.each(ALL_MODES)("%s mode maps 0 -> 0 and 1 -> 1", (mode) => {
    expect(applyStretch(0, mode)).toBe(0);
    expect(applyStretch(1, mode)).toBe(1);
  });

  it.each(ALL_MODES)("%s mode clamps out-of-range inputs", (mode) => {
    expect(applyStretch(-0.5, mode)).toBe(0);
    expect(applyStretch(1.5, mode)).toBe(1);
  });

  it.each(ALL_MODES)("%s mode maps NaN to 0", (mode) => {
    expect(applyStretch(Number.NaN, mode)).toBe(0);
  });

  it("non-linear modes brighten t = 0.1 above the identity", () => {
    expect(applyStretch(0.1, "sqrt")).toBeGreaterThan(0.1);
    expect(applyStretch(0.1, "log")).toBeGreaterThan(0.1);
    expect(applyStretch(0.1, "asinh")).toBeGreaterThan(0.1);
  });

  it.each(ALL_MODES)("%s mode increases across 0.1 < 0.25 < 0.5 < 0.9", (mode) => {
    const samples = [0.1, 0.25, 0.5, 0.9].map((t) => applyStretch(t, mode));
    expect(samples[0]).toBeLessThan(samples[1]);
    expect(samples[1]).toBeLessThan(samples[2]);
    expect(samples[2]).toBeLessThan(samples[3]);
  });
});

describe("minmaxLimits", () => {
  it("ignores NaN and Infinity values", () => {
    const data = new Float32Array([
      Number.NaN,
      5,
      Infinity,
      -3,
      -Infinity,
      7,
      Number.NaN,
    ]);
    expect(minmaxLimits(data)).toEqual({ vmin: -3, vmax: 7 });
  });

  it("returns { vmin: 0, vmax: 1 } when no finite values exist", () => {
    const data = new Float32Array([Number.NaN, Infinity, -Infinity]);
    expect(minmaxLimits(data)).toEqual({ vmin: 0, vmax: 1 });
    expect(minmaxLimits(new Float32Array(0))).toEqual({ vmin: 0, vmax: 1 });
  });
});

describe("percentileLimits", () => {
  it("p = 100 matches the min/max of the finite values", () => {
    const data = new Float32Array([4, -2, 9, 0, Number.NaN, 9]);
    expect(percentileLimits(data, 100)).toEqual({ vmin: -2, vmax: 9 });
  });

  it("clips symmetrically: p = 90 over 0..100 gives ~5 and ~95", () => {
    const data = Float32Array.from({ length: 101 }, (_, i) => i);
    const { vmin, vmax } = percentileLimits(data, 90);
    expect(vmin).toBeCloseTo(5, 6);
    expect(vmax).toBeCloseTo(95, 6);
  });

  it("ignores NaN and Infinity values", () => {
    const data = new Float32Array([
      Number.NaN,
      1,
      Infinity,
      3,
      -Infinity,
      2,
      Number.NaN,
    ]);
    // Sorted finite values: [1, 2, 3]; p = 50 -> midpoint bounds.
    const { vmin, vmax } = percentileLimits(data, 50);
    expect(vmin).toBeCloseTo(1.5, 6);
    expect(vmax).toBeCloseTo(2.5, 6);
  });

  it("returns { vmin: 0, vmax: 1 } when no finite values exist", () => {
    const data = new Float32Array([Number.NaN, Infinity]);
    expect(percentileLimits(data, 95)).toEqual({ vmin: 0, vmax: 1 });
  });
});

describe("zscaleLimits", () => {
  it("clips bright outliers while preserving the background", () => {
    const values: number[] = [];
    // 1000 background samples evenly spread from 90 to 110.
    for (let i = 0; i < 1000; i++) {
      values.push(90 + (20 * i) / 999);
    }
    // 25 bright outliers at 10000.
    for (let i = 0; i < 25; i++) {
      values.push(10000);
    }
    const { vmin, vmax } = zscaleLimits(new Float32Array(values));
    // Outliers must be clipped far below their actual value...
    expect(vmax).toBeLessThan(200);
    // ...while the background lower edge is preserved.
    expect(vmin).toBeGreaterThanOrEqual(90);
    expect(vmax).toBeGreaterThan(vmin);
  });

  it("returns a flat interval for a constant array", () => {
    const data = new Float32Array([3.5, 3.5, 3.5, 3.5]);
    expect(zscaleLimits(data)).toEqual({ vmin: 3.5, vmax: 3.5 });
  });

  it("returns { vmin: 0, vmax: 1 } when no finite values exist", () => {
    const data = new Float32Array([Number.NaN, Infinity]);
    expect(zscaleLimits(data)).toEqual({ vmin: 0, vmax: 1 });
  });
});

describe("computeLimits", () => {
  const data = Float32Array.from({ length: 101 }, (_, i) => i);

  it("dispatches to minmaxLimits", () => {
    expect(computeLimits(data, "minmax")).toEqual(minmaxLimits(data));
    expect(computeLimits(data, "minmax")).toEqual({ vmin: 0, vmax: 100 });
  });

  it("dispatches to percentileLimits with p = 95", () => {
    expect(computeLimits(data, "p95")).toEqual(percentileLimits(data, 95));
    const { vmin, vmax } = computeLimits(data, "p95");
    expect(vmin).toBeCloseTo(2.5, 6);
    expect(vmax).toBeCloseTo(97.5, 6);
  });

  it("dispatches to zscaleLimits", () => {
    expect(computeLimits(data, "zscale")).toEqual(zscaleLimits(data));
  });
});