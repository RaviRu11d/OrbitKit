import { describe, expect, it } from "vitest";
import {
  buildColorbarRgba,
  buildExportFilename,
  computeColorbarTicks,
  computeExportLayout,
  invertStretch,
} from "../src/utils/exportImage";
import { getColormapLut } from "../src/utils/colormaps";
import { applyStretch, type StretchMode } from "../src/utils/stretch";

const MODES: StretchMode[] = ["linear", "sqrt", "log", "asinh"];
const US = [0, 0.1, 0.25, 0.5, 0.75, 1];

function lutColor(index: number): number[] {
  const lut = getColormapLut("viridis");
  return Array.from(lut.subarray(index * 4, index * 4 + 4));
}

function rowColor(strip: Uint8ClampedArray, row: number): number[] {
  return Array.from(strip.subarray(row * 4, row * 4 + 4));
}

describe("invertStretch", () => {
  it.each(MODES)("round-trips applyStretch for %s", (mode) => {
    for (const u of US) {
      expect(applyStretch(invertStretch(u, mode), mode)).toBeCloseTo(u, 10);
    }
  });

  it("clamps out-of-range and non-finite inputs", () => {
    for (const mode of MODES) {
      expect(invertStretch(-0.5, mode)).toBe(0);
      expect(invertStretch(1.5, mode)).toBe(1);
      expect(invertStretch(Number.NaN, mode)).toBe(0);
      expect(invertStretch(Number.POSITIVE_INFINITY, mode)).toBe(0);
    }
    expect(invertStretch(0.5, "log")).toBeCloseTo((Math.sqrt(1001) - 1) / 1000, 12);
  });
});

describe("computeColorbarTicks", () => {
  it("spans vmin..vmax linearly", () => {
    const ticks = computeColorbarTicks(0, 100, "linear", 5);
    expect(ticks).toHaveLength(5);
    expect(ticks.map((tick) => tick.u)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(ticks.map((tick) => tick.value)).toEqual([0, 25, 50, 75, 100]);
    expect(ticks.map((tick) => tick.label)).toEqual(["0", "25", "50", "75", "100"]);
  });

  it("ends at vmin and vmax for every stretch", () => {
    for (const mode of MODES) {
      const ticks = computeColorbarTicks(-10, 90, mode, 7);
      expect(ticks[0].value).toBeCloseTo(-10, 10);
      expect(ticks[ticks.length - 1].value).toBeCloseTo(90, 10);
      expect(ticks[0].u).toBe(0);
      expect(ticks[ticks.length - 1].u).toBe(1);
    }
  });

  it("reflects the log curve at the midpoint", () => {
    const ticks = computeColorbarTicks(0, 1000, "log", 5);
    const mid = ticks[2];
    expect(mid.u).toBe(0.5);
    expect(mid.value).toBeLessThan(50);
    expect(mid.value).toBeGreaterThan(0);
    expect(mid.value).toBeCloseTo(Math.sqrt(1001) - 1, 10);
  });

  it("handles flat and non-finite ranges without NaN", () => {
    const flat = computeColorbarTicks(7, 7, "linear", 5);
    for (const tick of flat) {
      expect(tick.value).toBe(7);
      expect(tick.label).toBe("7");
      expect(tick.label).not.toContain("NaN");
    }
    const nonFinite = computeColorbarTicks(Number.NaN, Number.NaN, "sqrt", 3);
    for (const tick of nonFinite) {
      expect(tick.value).toBe(0);
      expect(tick.label).toBe("0");
    }
  });

  it("clamps count to at least 2", () => {
    const ticks = computeColorbarTicks(0, 1, "linear", 1);
    expect(ticks).toHaveLength(2);
    expect(ticks.map((tick) => tick.u)).toEqual([0, 1]);
  });
});

describe("buildColorbarRgba", () => {
  const height = 16;

  it("allocates height * 4 bytes", () => {
    expect(buildColorbarRgba(height, "viridis")).toHaveLength(height * 4);
    expect(buildColorbarRgba(0, "viridis")).toHaveLength(0);
  });

  it("maps top row to vmax LUT and bottom row to vmin LUT", () => {
    const strip = buildColorbarRgba(height, "viridis");
    expect(rowColor(strip, 0)).toEqual(lutColor(255));
    expect(rowColor(strip, height - 1)).toEqual(lutColor(0));
  });

  it("swaps top and bottom colors when inverted", () => {
    const normal = buildColorbarRgba(height, "viridis");
    const inverted = buildColorbarRgba(height, "viridis", true);
    expect(rowColor(inverted, 0)).toEqual(rowColor(normal, height - 1));
    expect(rowColor(inverted, height - 1)).toEqual(rowColor(normal, 0));
  });

  it("uses the middle LUT entry for a one-row strip", () => {
    const strip = buildColorbarRgba(1, "viridis");
    expect(strip).toHaveLength(4);
    expect(rowColor(strip, 0)).toEqual(lutColor(128));
  });
});

describe("computeExportLayout", () => {
  it("keeps normal previews at 1x with the colorbar beside the image", () => {
    const layout = computeExportLayout(512, 512);
    expect(layout.imageScale).toBe(1);
    expect(layout.imageRect).toEqual({ x: 20, y: 20, w: 512, h: 512 });
    expect(layout.barRect.y).toBe(layout.imageRect.y);
    expect(layout.barRect.h).toBe(layout.imageRect.h);
    expect(layout.barRect.x).toBeGreaterThanOrEqual(layout.imageRect.x + layout.imageRect.w);
    expect(layout.barRect.x + layout.barRect.w).toBeLessThan(layout.width);
    expect(layout.labelX).toBeGreaterThan(layout.barRect.x + layout.barRect.w);
    expect(layout.labelX).toBeLessThan(layout.width);
    expect(layout.barRect.y + layout.barRect.h).toBeLessThan(layout.height);
    expect(layout.captionY).toBeGreaterThan(layout.imageRect.y + layout.imageRect.h);
    expect(layout.captionY).toBeLessThan(layout.height);
  });

  it("upscales tiny previews with an integer scale", () => {
    const layout = computeExportLayout(5, 4);
    expect(Number.isInteger(layout.imageScale)).toBe(true);
    expect(layout.imageScale).toBeGreaterThanOrEqual(50);
    expect(layout.imageRect.w).toBe(5 * layout.imageScale);
    expect(layout.imageRect.h).toBe(4 * layout.imageScale);
    expect(layout.barRect.h).toBe(layout.imageRect.h);
    expect(layout.barRect.x).toBeGreaterThanOrEqual(layout.imageRect.x + layout.imageRect.w);
    expect(layout.labelX + 88).toBeLessThanOrEqual(layout.width);
    expect(layout.width).toBeGreaterThanOrEqual(400);
    expect(layout.height).toBeGreaterThanOrEqual(256);
  });
});

describe("buildExportFilename", () => {
  it("sanitizes spaces, slashes and FITS extensions", () => {
    expect(buildExportFilename("M 31 / core.fits", "log", "viridis")).toBe(
      "M-31-core-log-viridis.png",
    );
    expect(buildExportFilename("NGC_1234.FIT", "linear", "grayscale")).toBe(
      "NGC_1234-linear-grayscale.png",
    );
    expect(buildExportFilename("exposure.fts", "sqrt", "plasma")).toBe(
      "exposure-sqrt-plasma.png",
    );
  });

  it("falls back to orbitkit-image for blank labels", () => {
    for (const label of [undefined, "", "   ", " .fits "]) {
      expect(buildExportFilename(label, "asinh", "inferno")).toBe(
        "orbitkit-image-asinh-inferno.png",
      );
    }
  });
});
