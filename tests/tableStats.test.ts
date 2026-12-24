import { describe, expect, it } from "vitest";
import { computeNumericStats } from "../src/utils/tableStats";

describe("computeNumericStats", () => {
  it("summarizes a normal sample with population std and interpolated quartiles", () => {
    const stats = computeNumericStats([1, 2, 3, 4], 2);
    expect(stats.totalCount).toBe(4);
    expect(stats.finiteCount).toBe(4);
    expect(stats.nullCount).toBe(0);
    expect(stats.min).toBe(1);
    expect(stats.max).toBe(4);
    expect(stats.mean).toBe(2.5);
    expect(stats.std).toBeCloseTo(Math.sqrt(1.25), 12);
    expect(stats.median).toBe(2.5);
    expect(stats.p25).toBe(1.75);
    expect(stats.p75).toBe(3.25);
    expect(stats.bins).toEqual([
      { start: 1, end: 2.5, count: 2 },
      { start: 2.5, end: 4, count: 2 },
    ]);
  });

  it("uses an odd median and evenly partitions a 1..100 sample", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    const stats = computeNumericStats(values, 10);
    expect(stats.mean).toBe(50.5);
    expect(stats.std).toBeCloseTo(Math.sqrt((100 * 100 - 1) / 12), 10);
    expect(stats.median).toBe(50.5);
    const odd = computeNumericStats([5, 1, 9, 3, 7]);
    expect(odd.median).toBe(5);
    expect(odd.p25).toBe(3);
    expect(odd.p75).toBe(7);
    expect(stats.bins).toHaveLength(10);
    expect(stats.bins.map((bin) => bin.count)).toEqual(Array(10).fill(10));
    expect(stats.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(stats.finiteCount);
  });

  it("treats NaN and infinities as missing and keeps bins consistent", () => {
    const stats = computeNumericStats([-2, Number.NaN, 0, Number.POSITIVE_INFINITY, 4, Number.NEGATIVE_INFINITY], 4);
    expect(stats.totalCount).toBe(6);
    expect(stats.finiteCount).toBe(3);
    expect(stats.nullCount).toBe(3);
    expect(stats.min).toBe(-2);
    expect(stats.max).toBe(4);
    expect(stats.mean).toBeCloseTo(2 / 3, 12);
    expect(stats.bins).toHaveLength(4);
    expect(stats.bins[0].start).toBe(-2);
    expect(stats.bins[3].end).toBe(4);
    expect(stats.bins[0].count).toBe(1);
    expect(stats.bins[3].count).toBe(1);
    expect(stats.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(stats.finiteCount);
  });

  it("handles empty and all-missing inputs without NaN results", () => {
    for (const input of [[], [Number.NaN, Number.NaN, Number.POSITIVE_INFINITY]]) {
      const stats = computeNumericStats(input);
      expect(stats.finiteCount).toBe(0);
      expect(stats.nullCount).toBe(input.length);
      expect(stats.min).toBeNull();
      expect(stats.max).toBeNull();
      expect(stats.mean).toBeNull();
      expect(stats.std).toBeNull();
      expect(stats.median).toBeNull();
      expect(stats.p25).toBeNull();
      expect(stats.p75).toBeNull();
      expect(stats.bins).toEqual([]);
    }
  });

  it("handles a single finite value with zero std", () => {
    const stats = computeNumericStats(new Float64Array([42]), 5);
    expect(stats.finiteCount).toBe(1);
    expect(stats.min).toBe(42);
    expect(stats.max).toBe(42);
    expect(stats.mean).toBe(42);
    expect(stats.std).toBe(0);
    expect(stats.median).toBe(42);
    expect(stats.p25).toBe(42);
    expect(stats.p75).toBe(42);
    expect(stats.bins).toHaveLength(1);
    expect(stats.bins[0].count).toBe(1);
  });

  it("makes one positive-width bin for a constant column", () => {
    const stats = computeNumericStats([7, 7, 7, 7], 20);
    expect(stats.min).toBe(7);
    expect(stats.max).toBe(7);
    expect(stats.mean).toBe(7);
    expect(stats.std).toBe(0);
    expect(stats.bins).toHaveLength(1);
    expect(stats.bins[0].count).toBe(4);
    expect(stats.bins[0].start).toBeLessThan(stats.bins[0].end);
    expect(Number.isFinite(stats.bins[0].start)).toBe(true);
    expect(Number.isFinite(stats.bins[0].end)).toBe(true);
  });

  it("avoids catastrophic cancellation for high-offset Julian Dates", () => {
    const jd = Float64Array.from([
      2454964.001, 2454964.011, 2454964.021, 2454964.031,
      2454964.041, 2454964.051, 2454964.061,
    ]);
    const stats = computeNumericStats(jd, 4);
    expect(stats.mean).toBeCloseTo(2454964.031, 9);
    expect(stats.std).toBeCloseTo(0.02, 9);
    expect(stats.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(7);
  });

  it("handles negative and huge magnitudes without overflowing bin edges", () => {
    const huge = 1e308;
    const stats = computeNumericStats([-huge, 0, huge], 4);
    expect(stats.mean).toBeCloseTo(0, 6);
    expect(stats.std / huge).toBeCloseTo(Math.sqrt(2 / 3), 12);
    expect(stats.bins).toHaveLength(4);
    expect(stats.bins.every((bin) => Number.isFinite(bin.start) && Number.isFinite(bin.end))).toBe(true);
    expect(stats.bins[0].count).toBe(1);
    expect(stats.bins[2].count).toBe(1);
    expect(stats.bins[3].count).toBe(1);
    expect(stats.bins.reduce((sum, bin) => sum + bin.count, 0)).toBe(3);

    const maxStats = computeNumericStats([Number.MAX_VALUE, Number.MAX_VALUE]);
    expect(maxStats.bins).toHaveLength(1);
    expect(maxStats.bins[0].start).toBeLessThan(maxStats.bins[0].end);
    expect(Number.isFinite(maxStats.bins[0].start)).toBe(true);
    expect(Number.isFinite(maxStats.bins[0].end)).toBe(true);
  });

  it("works on typed arrays and falls back for invalid bin counts", () => {
    const stats = computeNumericStats(new Float64Array([-5, -1, 2, 3]), 0);
    expect(stats.finiteCount).toBe(4);
    expect(stats.bins).toHaveLength(20);
    expect(stats.bins[0].start).toBe(-5);
    expect(stats.bins[19].end).toBe(3);
  });
});
