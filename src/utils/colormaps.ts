/**
 * Scientific colormap lookup tables (LUTs) and CPU RGBA mapping.
 *
 * Colormaps are stored as 256-entry RGBA lookup tables (1024 bytes each).
 * Viridis, plasma, inferno, and magma use 9 evenly-spaced control stops
 * taken from the matplotlib palettes, linearly interpolated to 256
 * entries and rounded to integers in 0..255. Grayscale is computed
 * directly as R=G=B=i.
 *
 * The CPU mapper stretches normalized [0, 1] values through a tone curve
 * before quantizing to LUT indices. Non-finite inputs map to transparent
 * black [0, 0, 0, 0]; flat ranges (vmax <= vmin) map every finite pixel
 * to mid-LUT index 128. Input arrays are never modified.
 */

import { applyStretch, type StretchMode } from "./stretch";

/** Available colormap names for preview rendering. */
export type ColormapName =
  | "grayscale"
  | "viridis"
  | "plasma"
  | "inferno"
  | "magma";

/** All colormap names, in menu order. */
export const COLORMAP_NAMES: readonly ColormapName[] = [
  "grayscale",
  "viridis",
  "plasma",
  "inferno",
  "magma",
];

/** Entries per LUT: one RGBA quadruplet per intensity level (0..255). */
const LUT_SIZE = 256;

/**
 * Standard matplotlib control stops (hex RGB), evenly spaced across each
 * colormap. First/last stops match matplotlib's canonical endpoints;
 * intermediate stops are sampled from the matplotlib palette data.
 */
const MATPLOTLIB_STOPS: Record<
  Exclude<ColormapName, "grayscale">,
  readonly string[]
> = {
  viridis: [
    "#440154", "#472d7b", "#3b528b", "#2c728e", "#21918c",
    "#28ae80", "#5ec962", "#addc30", "#fde725",
  ],
  plasma: [
    "#0d0887", "#4c02a1", "#7e03a8", "#aa2395", "#cc4778",
    "#e66c5c", "#f89540", "#fdc527", "#f0f921",
  ],
  inferno: [
    "#000004", "#210c4a", "#57106e", "#8a226a", "#bc3754",
    "#e45a31", "#f98e09", "#f9cb35", "#fcffa4",
  ],
  magma: [
    "#000004", "#1d1147", "#51127c", "#832681", "#b73779",
    "#e75263", "#fc8961", "#fec488", "#fcfdbf",
  ],
};

/** Cache of built LUTs so repeated calls return the same instance. */
const lutCache = new Map<ColormapName, Uint8Array>();

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function buildGrayscaleLut(): Uint8Array {
  const lut = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) {
    const o = i * 4;
    lut[o] = i;
    lut[o + 1] = i;
    lut[o + 2] = i;
    lut[o + 3] = 255;
  }
  return lut;
}

/**
 * Builds a 256-entry RGBA LUT by linearly interpolating between the
 * evenly spaced control stops. Stop values are already rounded to
 * integers, so interpolated channels are rounded again into 0..255.
 */
function buildStopsLut(stops: readonly string[]): Uint8Array {
  const rgb = stops.map(hexToRgb);
  const lut = new Uint8Array(LUT_SIZE * 4);
  const segments = rgb.length - 1;
  for (let i = 0; i < LUT_SIZE; i++) {
    const pos = (i / (LUT_SIZE - 1)) * segments;
    const s = Math.min(Math.floor(pos), segments - 1);
    const f = pos - s;
    const [r0, g0, b0] = rgb[s];
    const [r1, g1, b1] = rgb[s + 1];
    const o = i * 4;
    lut[o] = Math.round(r0 + (r1 - r0) * f);
    lut[o + 1] = Math.round(g0 + (g1 - g0) * f);
    lut[o + 2] = Math.round(b0 + (b1 - b0) * f);
    lut[o + 3] = 255;
  }
  return lut;
}

/**
 * Returns the cached 1024-byte RGBA LUT for `name`. Entry i (0..255) is
 * [R, G, B, 255]. Treat the returned array as read-only: the same
 * instance is shared between all callers.
 */
export function getColormapLut(name: ColormapName): Uint8Array {
  let lut = lutCache.get(name);
  if (!lut) {
    lut =
      name === "grayscale"
        ? buildGrayscaleLut()
        : buildStopsLut(MATPLOTLIB_STOPS[name]);
    lutCache.set(name, lut);
  }
  return lut;
}

/**
 * Maps `data` to RGBA bytes (4 per pixel): stretches each finite value
 * through [vmin, vmax] -> [0, 1], applies the tone curve, optionally
 * inverts, then copies the mapped color from the colormap LUT.
 *
 * Non-finite values become fully transparent [0, 0, 0, 0]. A flat range
 * (vmax <= vmin) maps every finite pixel to mid-LUT index 128. The
 * input array is never modified.
 */
export function mapToRgba(
  data: Float32Array,
  vmin: number,
  vmax: number,
  stretch: StretchMode,
  colormap: ColormapName,
  invert = false,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(data.length * 4);
  const lut = getColormapLut(colormap);
  const flat = vmax <= vmin;
  const span = vmax - vmin;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    const offset = i * 4;
    if (!Number.isFinite(value)) {
      // Non-finite: R=G=B stay 0, fully transparent.
      rgba[offset + 3] = 0;
      continue;
    }
    const u = flat
      ? 0.5
      : applyStretch((value - vmin) / span, stretch);
    // Explicit clamp guards against out-of-range u before quantizing.
    const idx = Math.min(
      255,
      Math.max(0, Math.round((invert ? 1 - u : u) * 255)),
    );
    const src = idx * 4;
    rgba[offset] = lut[src];
    rgba[offset + 1] = lut[src + 1];
    rgba[offset + 2] = lut[src + 2];
    rgba[offset + 3] = 255;
  }
  return rgba;
}