import { describe, expect, it } from "vitest";

import {
  COLORMAP_NAMES,
  getColormapLut,
  mapToRgba,
  type ColormapName,
} from "../src/utils/colormaps";
import { linearToGray } from "../src/utils/stretch";

/** Rec. 709 luminance of an RGB triplet (0..255 components). */
function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Luminance of LUT entry `i` (R, G, B at offset i * 4). */
function lutLuminance(lut: Uint8Array, i: number): number {
  const o = i * 4;
  return luminance(lut[o], lut[o + 1], lut[o + 2]);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

describe("getColormapLut", () => {
  it("exposes the five colormaps in menu order", () => {
    expect(COLORMAP_NAMES).toEqual([
      "grayscale",
      "viridis",
      "plasma",
      "inferno",
      "magma",
    ]);
  });

  it("returns a 1024-byte RGBA LUT with fully opaque alpha", () => {
    for (const name of COLORMAP_NAMES) {
      const lut = getColormapLut(name);
      expect(lut).toBeInstanceOf(Uint8Array);
      expect(lut.length).toBe(256 * 4);
      for (let i = 0; i < 256; i++) {
        expect(lut[i * 4 + 3]).toBe(255);
      }
    }
  });

  it("caches LUTs so repeat calls return the same instance", () => {
    for (const name of COLORMAP_NAMES) {
      expect(getColormapLut(name)).toBe(getColormapLut(name));
    }
  });

  it("builds the grayscale LUT as the identity diagonal", () => {
    const lut = getColormapLut("grayscale");
    for (let i = 0; i < 256; i++) {
      const o = i * 4;
      expect(lut[o]).toBe(i);
      expect(lut[o + 1]).toBe(i);
      expect(lut[o + 2]).toBe(i);
    }
  });

  it("matches matplotlib endpoints within ±2 for the four colormaps", () => {
    const endpoints: Array<[ColormapName, string, string]> = [
      ["viridis", "#440154", "#fde725"],
      ["plasma", "#0d0887", "#f0f921"],
      ["inferno", "#000004", "#fcffa4"],
      ["magma", "#000004", "#fcfdbf"],
    ];
    for (const [name, startHex, endHex] of endpoints) {
      const lut = getColormapLut(name);
      const [sr, sg, sb] = hexToRgb(startHex);
      const [er, eg, eb] = hexToRgb(endHex);
      expect(Math.abs(lut[0] - sr)).toBeLessThanOrEqual(2);
      expect(Math.abs(lut[1] - sg)).toBeLessThanOrEqual(2);
      expect(Math.abs(lut[2] - sb)).toBeLessThanOrEqual(2);
      const e = 255 * 4;
      expect(Math.abs(lut[e] - er)).toBeLessThanOrEqual(2);
      expect(Math.abs(lut[e + 1] - eg)).toBeLessThanOrEqual(2);
      expect(Math.abs(lut[e + 2] - eb)).toBeLessThanOrEqual(2);
    }
  });

  it("has strictly increasing luminance at indices 0, 64, 128, 192, 255", () => {
    for (const name of COLORMAP_NAMES) {
      const lut = getColormapLut(name);
      const samples = [0, 64, 128, 192, 255].map((i) =>
        lutLuminance(lut, i),
      );
      for (let i = 1; i < samples.length; i++) {
        expect(samples[i]).toBeGreaterThan(samples[i - 1]);
      }
    }
  });
});

describe("mapToRgba", () => {
  it("matches linearToGray byte-for-byte for linear + grayscale", () => {
    const vmin = 2;
    const vmax = 10;
    const data = new Float32Array([
      -5, // below vmin -> clamps to 0
      vmin,
      (vmin + vmax) / 2,
      vmax,
      15, // above vmax -> clamps to 255
      NaN,
      Infinity,
    ]);
    const expected = linearToGray(data, vmin, vmax);
    const actual = mapToRgba(data, vmin, vmax, "linear", "grayscale");
    expect(actual).toEqual(expected);
  });

  it("swaps the vmin/vmax colors when inverted, keeping NaN transparent", () => {
    const data = new Float32Array([0, 1, NaN]);
    const normal = mapToRgba(data, 0, 1, "linear", "viridis");
    const inverted = mapToRgba(data, 0, 1, "linear", "viridis", true);
    // Inverted vmin pixel takes the color of the normal vmax pixel, and
    // vice versa.
    expect(inverted.slice(0, 4)).toEqual(normal.slice(4, 8));
    expect(inverted.slice(4, 8)).toEqual(normal.slice(0, 4));
    // NaN stays fully transparent either way.
    expect(Array.from(inverted.slice(8, 12))).toEqual([0, 0, 0, 0]);
    // The mappings genuinely differ (colors swapped, not identical).
    expect(inverted.slice(0, 4)).not.toEqual(normal.slice(0, 4));
  });

  it("maps log and asinh brighter than linear at 10% of the range", () => {
    const data = new Float32Array([10]); // 10% of [0, 100]
    const lum = (px: Uint8ClampedArray) => luminance(px[0], px[1], px[2]);
    const linear = lum(mapToRgba(data, 0, 100, "linear", "viridis"));
    const log = lum(mapToRgba(data, 0, 100, "log", "viridis"));
    const asinh = lum(mapToRgba(data, 0, 100, "asinh", "viridis"));
    expect(log).toBeGreaterThan(linear);
    expect(asinh).toBeGreaterThan(linear);
  });

  it("maps every finite value to LUT index 128 on a flat range", () => {
    const data = new Float32Array([1, 5, 9, NaN, Infinity]);
    const lut = getColormapLut("grayscale");
    const mid = Array.from(lut.slice(128 * 4, 128 * 4 + 4)); // [128,128,128,255]
    const rgba = mapToRgba(data, 5, 5, "linear", "grayscale");
    for (const i of [0, 1, 2]) {
      expect(Array.from(rgba.slice(i * 4, i * 4 + 4))).toEqual(mid);
    }
    expect(rgba[3]).toBe(255);
    // Non-finite values stay fully transparent.
    expect(Array.from(rgba.slice(12, 16))).toEqual([0, 0, 0, 0]);
    // An inverted flat range (vmax < vmin) behaves the same.
    const rgba2 = mapToRgba(data, 7, 3, "linear", "grayscale");
    expect(Array.from(rgba2.slice(0, 4))).toEqual(mid);
    // Index 128 applies to any colormap, not just grayscale.
    const vLut = getColormapLut("viridis");
    const vRgba = mapToRgba(new Float32Array([3]), 5, 5, "linear", "viridis");
    expect(Array.from(vRgba)).toEqual(
      Array.from(vLut.slice(128 * 4, 128 * 4 + 4)),
    );
  });
});