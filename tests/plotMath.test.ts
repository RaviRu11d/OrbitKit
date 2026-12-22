import { describe, expect, it } from "vitest";
import {
  canvasToData,
  computePlotBounds,
  computeRenderStride,
  dataToCanvas,
  findNearestPoint,
  formatTickValue,
  generateNiceTicks,
  panPlotBounds,
  zoomPlotBounds,
} from "../src/utils/plotMath";
import type { PlotBounds, PlotRect } from "../src/utils/plotMath";

const rect: PlotRect = { x: 40, y: 20, w: 400, h: 200 };
const bounds: PlotBounds = { xMin: 0, xMax: 10, yMin: -5, yMax: 5 };

describe("computePlotBounds", () => {
  it("returns null when there are no finite pairs", () => {
    expect(computePlotBounds([], [])).toBeNull();
    expect(computePlotBounds([NaN, Infinity], [1, 2])).toBeNull();
    expect(computePlotBounds([1, 2], [NaN, NaN])).toBeNull();
  });

  it("ignores pairs with one-sided or two-sided non-finite values", () => {
    const b = computePlotBounds(
      [NaN, 1, 3, 5, Infinity, 100],
      [0, 2, NaN, 4, 8, NaN],
      0.1,
    );
    expect(b).not.toBeNull();
    // Only (5, 4) is a valid pair.
    expect(b!.xMin).toBeLessThan(5);
    expect(b!.xMax).toBeGreaterThan(5);
    expect(b!.yMin).toBeLessThan(4);
    expect(b!.yMax).toBeGreaterThan(4);
  });

  it("applies fractional padding to both axes", () => {
    const b = computePlotBounds([1, 3], [10, 20], 0.1)!;
    expect(b.xMin).toBeCloseTo(1 - 0.2, 12);
    expect(b.xMax).toBeCloseTo(3 + 0.2, 12);
    expect(b.yMin).toBeCloseTo(9, 12);
    expect(b.yMax).toBeCloseTo(21, 12);
  });

  it("uses default 5% padding and the shorter array length", () => {
    const b = computePlotBounds([0, 10, 100], [0, 10], 0.05)!;
    expect(b.xMax).toBeCloseTo(10.5, 12);
    expect(b.yMax).toBeCloseTo(10.5, 12);
  });

  it("centers constant axes with a positive span", () => {
    const constantX = computePlotBounds([2, 2, 2], [0, 5], 0.1)!;
    expect(constantX.xMax - constantX.xMin).toBeCloseTo(2, 12);
    expect((constantX.xMin + constantX.xMax) / 2).toBeCloseTo(2, 12);
    expect(constantX.yMin).toBeCloseTo(-0.5, 12);
    expect(constantX.yMax).toBeCloseTo(5.5, 12);

    const constantY = computePlotBounds([0, 5], [-3, -3], 0.1)!;
    expect(constantY.yMax - constantY.yMin).toBeCloseTo(2, 12);
    expect((constantY.yMin + constantY.yMax) / 2).toBeCloseTo(-3, 12);

    const zero = computePlotBounds([0], [0])!;
    expect(zero.xMin).toBe(-1);
    expect(zero.xMax).toBe(1);
    expect(zero.yMin).toBe(-1);
    expect(zero.yMax).toBe(1);
  });
});

describe("generateNiceTicks", () => {
  it("returns [] for invalid or degenerate ranges", () => {
    expect(generateNiceTicks(0, 0)).toEqual([]);
    expect(generateNiceTicks(5, 1)).toEqual([]);
    expect(generateNiceTicks(NaN, 1)).toEqual([]);
    expect(generateNiceTicks(0, Infinity)).toEqual([]);
  });

  it("produces 1/2/5-stepped ticks inside [min, max]", () => {
    const ticks = generateNiceTicks(0, 1, 6);
    expect(ticks.map((t) => t.value)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(ticks.map((t) => t.label)).toEqual(["0", "0.2", "0.4", "0.6", "0.8", "1"]);
    for (const tick of ticks) {
      expect(tick.value).toBeGreaterThanOrEqual(0);
      expect(tick.value).toBeLessThanOrEqual(1);
    }
  });

  it("uses 1, 2 or 5 steps for various ranges", () => {
    expect(generateNiceTicks(0, 10, 5).map((t) => t.value)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(generateNiceTicks(0, 50, 5).map((t) => t.value)).toEqual([0, 10, 20, 30, 40, 50]);
    expect(generateNiceTicks(-1, 1, 4).map((t) => t.label)).toContain("-1");
  });

  it("never emits -0 labels near zero", () => {
    const ticks = generateNiceTicks(-1e-16, 1, 6);
    expect(ticks.map((t) => t.label)).not.toContain("-0");
    expect(ticks[0].value).toBe(0);
    expect(ticks[0].label).toBe("0");
    const ticks2 = generateNiceTicks(-0.6, 0.6, 6);
    expect(ticks2.map((t) => t.label)).not.toContain("-0");
  });

  it("keeps fractional tick labels distinct on large Julian-Date offsets", () => {
    const ticks = generateNiceTicks(2454964, 2454966, 4);
    const labels = ticks.map((t) => t.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain("2454964");
    expect(labels).toContain("2454965.5");
    expect(labels).toContain("2454966");
    for (const tick of ticks) {
      expect(tick.value).toBeGreaterThanOrEqual(2454964);
      expect(tick.value).toBeLessThanOrEqual(2454966);
    }
  });

  it("handles tiny scientific ranges", () => {
    const ticks = generateNiceTicks(1e-6, 5e-6, 6);
    const labels = ticks.map((t) => t.label);
    expect(labels.length).toBeGreaterThanOrEqual(3);
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) {
      expect(label).toMatch(/e-6$/);
    }
    expect(labels).toContain("1e-6");
    expect(labels).toContain("5e-6");
  });
});

describe("formatTickValue", () => {
  it("strips trailing fractional zeros and formats zero compactly", () => {
    expect(formatTickValue(2, 1)).toBe("2");
    expect(formatTickValue(2.5, 0.5)).toBe("2.5");
    expect(formatTickValue(0.30000000000000004, 0.1)).toBe("0.3");
    expect(formatTickValue(-1e-16, 1)).toBe("0");
    expect(formatTickValue(0, 0.2)).toBe("0");
  });

  it("preserves step precision on large offsets", () => {
    expect(formatTickValue(2454965.5, 0.5)).toBe("2454965.5");
    expect(formatTickValue(2454964, 0.5)).toBe("2454964");
    expect(formatTickValue(2454964.2, 0.2)).toBe("2454964.2");
  });

  it("uses compact scientific notation for very large and very small values", () => {
    expect(formatTickValue(1e-6, 1e-6)).toBe("1e-6");
    expect(formatTickValue(1.5e-6, 5e-7)).toBe("1.5e-6");
    expect(formatTickValue(1.2e-6, 2e-7)).toBe("1.2e-6");
    expect(formatTickValue(2.5e7, 5e6)).toBe("2.5e+7");
    expect(formatTickValue(-3e-7, 1e-7)).toBe("-3e-7");
  });
});

describe("dataToCanvas / canvasToData", () => {
  it("maps corners accurately", () => {
    const bottomLeft = dataToCanvas(bounds.xMin, bounds.yMin, bounds, rect);
    expect(bottomLeft.px).toBeCloseTo(rect.x, 12);
    expect(bottomLeft.py).toBeCloseTo(rect.y + rect.h, 12);

    const topRight = dataToCanvas(bounds.xMax, bounds.yMax, bounds, rect);
    expect(topRight.px).toBeCloseTo(rect.x + rect.w, 12);
    expect(topRight.py).toBeCloseTo(rect.y, 12);

    const center = dataToCanvas(5, 0, bounds, rect);
    expect(center.px).toBeCloseTo(rect.x + rect.w / 2, 12);
    expect(center.py).toBeCloseTo(rect.y + rect.h / 2, 12);
  });

  it("round-trips to within 1e-9", () => {
    const samples: Array<[number, number]> = [
      [0, -5],
      [10, 5],
      [3.14159, 1.2345],
      [-0.25, 4.9],
    ];
    for (const [x, y] of samples) {
      const { px, py } = dataToCanvas(x, y, bounds, rect);
      const back = canvasToData(px, py, bounds, rect);
      expect(Math.abs(back.x - x)).toBeLessThan(1e-9);
      expect(Math.abs(back.y - y)).toBeLessThan(1e-9);
    }
    const jdt: PlotBounds = {
      xMin: 2454960,
      xMax: 2454970,
      yMin: -1e-3,
      yMax: 1e-3,
    };
    const p = dataToCanvas(2454965.5, 2.5e-4, jdt, rect);
    const d = canvasToData(p.px, p.py, jdt, rect);
    expect(Math.abs(d.x - 2454965.5)).toBeLessThan(1e-9);
    expect(Math.abs(d.y - 2.5e-4)).toBeLessThan(1e-9);
  });
});

describe("zoomPlotBounds", () => {
  it("keeps an off-center anchor at the same relative fraction", () => {
    const anchorX = 7;
    const anchorY = 2;
    const before = dataToCanvas(anchorX, anchorY, bounds, rect);
    const tX = (anchorX - bounds.xMin) / (bounds.xMax - bounds.xMin);
    const tY = (anchorY - bounds.yMin) / (bounds.yMax - bounds.yMin);
    const zoomed = zoomPlotBounds(bounds, 2, anchorX, anchorY, bounds);
    expect(zoomed.xMax - zoomed.xMin).toBeCloseTo(5, 12);
    expect(zoomed.yMax - zoomed.yMin).toBeCloseTo(5, 12);
    expect((anchorX - zoomed.xMin) / (zoomed.xMax - zoomed.xMin)).toBeCloseTo(tX, 10);
    expect((anchorY - zoomed.yMin) / (zoomed.yMax - zoomed.yMin)).toBeCloseTo(tY, 10);
    const after = dataToCanvas(anchorX, anchorY, zoomed, rect);
    expect(after.px).toBeCloseTo(before.px, 9);
    expect(after.py).toBeCloseTo(before.py, 9);
  });

  it("zooms out when scaleFactor < 1", () => {
    const zoomed = zoomPlotBounds(bounds, 0.5, 5, 0, bounds);
    expect(zoomed.xMax - zoomed.xMin).toBeCloseTo(20, 12);
    expect(zoomed.yMax - zoomed.yMin).toBeCloseTo(20, 12);
  });

  it("returns bounds unchanged for invalid scale factors", () => {
    expect(zoomPlotBounds(bounds, 0, 5, 0, bounds)).toEqual(bounds);
    expect(zoomPlotBounds(bounds, -2, 5, 0, bounds)).toEqual(bounds);
    expect(zoomPlotBounds(bounds, NaN, 5, 0, bounds)).toEqual(bounds);
    expect(zoomPlotBounds(bounds, Infinity, 5, 0, bounds)).toEqual(bounds);
  });

  it("clamps spans to the min and max limits without NaN", () => {
    let zoomed = bounds;
    for (let i = 0; i < 80; i += 1) {
      zoomed = zoomPlotBounds(zoomed, 10, 5, 0, bounds);
    }
    expect(Number.isFinite(zoomed.xMin)).toBe(true);
    expect(Number.isFinite(zoomed.xMax)).toBe(true);
    expect(Number.isFinite(zoomed.yMin)).toBe(true);
    expect(Number.isFinite(zoomed.yMax)).toBe(true);
    expect(zoomed.xMax - zoomed.xMin).toBeCloseTo(10 * 1e-6, 12);
    expect(zoomed.yMax - zoomed.yMin).toBeCloseTo(10 * 1e-6, 12);

    let out = bounds;
    for (let i = 0; i < 80; i += 1) {
      out = zoomPlotBounds(out, 0.1, 5, 0, bounds);
    }
    expect(out.xMax - out.xMin).toBeCloseTo(10 * 20, 10);
    expect(out.yMax - out.yMin).toBeCloseTo(10 * 20, 10);

    const degenerate = zoomPlotBounds(
      { xMin: 1, xMax: 1, yMin: 2, yMax: 2 },
      2,
      1,
      2,
      { xMin: 1, xMax: 1, yMin: 2, yMax: 2 },
    );
    expect(Number.isFinite(degenerate.xMin)).toBe(true);
    expect(Number.isFinite(degenerate.yMax)).toBe(true);
    expect(degenerate.xMax).toBeGreaterThan(degenerate.xMin);
    expect(degenerate.yMax).toBeGreaterThan(degenerate.yMin);
  });
});

describe("panPlotBounds", () => {
  it("shifts x by -xSpan/2 and y by +ySpan/2 for a half-rect drag", () => {
    const panned = panPlotBounds(bounds, rect.w / 2, rect.h / 2, rect);
    expect(panned.xMin).toBeCloseTo(bounds.xMin - 5, 12);
    expect(panned.xMax).toBeCloseTo(bounds.xMax - 5, 12);
    expect(panned.yMin).toBeCloseTo(bounds.yMin + 5, 12);
    expect(panned.yMax).toBeCloseTo(bounds.yMax + 5, 12);
  });

  it("returns bounds unchanged for degenerate rects", () => {
    expect(panPlotBounds(bounds, 10, 10, { x: 0, y: 0, w: 0, h: 100 })).toEqual(bounds);
    expect(panPlotBounds(bounds, 10, 10, { x: 0, y: 0, w: 100, h: -1 })).toEqual(bounds);
  });
});

describe("findNearestPoint", () => {
  const xs = [0, 5, 10, NaN, 5];
  const ys = [0, 0, 5, 0, NaN];

  it("picks the closest point within maxRadiusPx", () => {
    const target = dataToCanvas(5, 0, bounds, rect);
    const hit = findNearestPoint(xs, ys, bounds, rect, target.px + 3, target.py - 2, 16);
    expect(hit).not.toBeNull();
    expect(hit!.index).toBe(1);
    expect(hit!.x).toBe(5);
    expect(hit!.y).toBe(0);
    expect(hit!.distSq).toBeCloseTo(13, 9);
    expect(hit!.px).toBeCloseTo(target.px, 9);
    expect(hit!.py).toBeCloseTo(target.py, 9);
  });

  it("returns null when the pointer is farther than maxRadiusPx", () => {
    const target = dataToCanvas(5, 0, bounds, rect);
    expect(findNearestPoint(xs, ys, bounds, rect, target.px + 50, target.py, 16)).toBeNull();
    const boundary = findNearestPoint(xs, ys, bounds, rect, target.px + 16, target.py, 16);
    expect(boundary?.index).toBe(1);
  });

  it("ignores non-finite points and selects the nearest of several candidates", () => {
    const x2 = [0, 5, 5, 10];
    const y2 = [0, 0, 0, 5];
    const target = dataToCanvas(5, 0, bounds, rect);
    const hit = findNearestPoint(x2, y2, bounds, rect, target.px - 1, target.py + 1, 16);
    expect(hit?.index).toBe(1);
    const emptyHit = findNearestPoint([NaN, 1], [1, NaN], bounds, rect, 0, 0, 16);
    expect(emptyHit).toBeNull();
  });

  it("skips points far outside the plot rect", () => {
    const outOfBounds = dataToCanvas(100, 100, bounds, rect);
    const hit = findNearestPoint(xs, ys, bounds, rect, outOfBounds.px, outOfBounds.py, 16);
    expect(hit).toBeNull();
  });
});

describe("computeRenderStride", () => {
  it("returns 1 at or below maxPoints", () => {
    expect(computeRenderStride(0)).toBe(1);
    expect(computeRenderStride(100)).toBe(1);
    expect(computeRenderStride(50000)).toBe(1);
    expect(computeRenderStride(100, 100)).toBe(1);
  });

  it("returns ceil(n / maxPoints) above maxPoints", () => {
    expect(computeRenderStride(50001)).toBe(2);
    expect(computeRenderStride(100001, 50000)).toBe(3);
    expect(computeRenderStride(1000, 100)).toBe(10);
    expect(computeRenderStride(1001, 100)).toBe(11);
  });
});
