/**
 * Grayscale mapping for image previews.
 *
 * Pure function: maps a Float32Array of scaled samples to RGBA bytes,
 * one pixel per sample, using a linear min..max -> 0..255 stretch.
 * The input array is never modified.
 */

/**
 * Maps `data` to RGBA bytes (4 per pixel) with a linear min/max stretch.
 *
 * For each finite value v: g = round(255 * (v - min) / (max - min)),
 * clamped to 0..255; R=G=B=g and A=255. If max <= min, every finite
 * pixel becomes mid-gray (128) with A=255. NaN or infinite values
 * become R=G=B=0 and A=0 (fully transparent).
 */
export function linearToGray(
  data: Float32Array,
  min: number,
  max: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(data.length * 4);
  const span = max - min;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    const offset = i * 4;
    if (!Number.isFinite(value)) {
      rgba[offset + 3] = 0; // R=G=B stay 0: fully transparent
      continue;
    }
    // Assignment into a Uint8ClampedArray clamps to 0..255.
    const gray = span > 0 ? Math.round((255 * (value - min)) / span) : 128;
    rgba[offset] = gray;
    rgba[offset + 1] = gray;
    rgba[offset + 2] = gray;
    rgba[offset + 3] = 255;
  }
  return rgba;
}

/** Non-linear tone curves applied to already-normalized values in [0, 1]. */
export type StretchMode = "linear" | "sqrt" | "log" | "asinh";

/** How the display interval [vmin, vmax] is derived from the data. */
export type IntervalMode = "minmax" | "p99.5" | "p99" | "p95" | "zscale";

/** A closed display interval for stretching pixel values. */
export interface Limits {
  vmin: number;
  vmax: number;
}

/**
 * Maps a normalized value t through the given stretch curve. Non-finite
 * input maps to 0; otherwise t is clamped to [0, 1] first. All curves
 * are monotonically increasing with f(0) = 0 and f(1) = 1.
 */
export function applyStretch(
  t: number,
  mode: StretchMode,
  logA = 1000,
  asinhB = 0.1,
): number {
  if (!Number.isFinite(t)) return 0;
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  switch (mode) {
    case "sqrt":
      return Math.sqrt(x);
    case "log":
      return Math.log(1 + logA * x) / Math.log(1 + logA);
    case "asinh":
      return Math.asinh(x / asinhB) / Math.asinh(1 / asinhB);
    default:
      return x; // "linear"
  }
}

/** Min/max of the finite values in `data`; { 0, 1 } when none are finite. */
export function minmaxLimits(data: Float32Array): Limits {
  let vmin = Infinity;
  let vmax = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (!Number.isFinite(value)) continue;
    if (value < vmin) vmin = value;
    if (value > vmax) vmax = value;
  }
  if (vmin === Infinity) return { vmin: 0, vmax: 1 };
  return { vmin, vmax };
}

/** Finite values of `data` in a numerically sorted Float64Array. */
function sortedFinite(data: Float32Array): Float64Array {
  const values = new Float64Array(data.length);
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (Number.isFinite(value)) values[n++] = value;
  }
  const sorted = values.subarray(0, n);
  sorted.sort(); // typed-array sort is numeric ascending by default
  return sorted;
}

/** Linear interpolation at `pct` (0..100) within sorted values. */
function interpolate(sorted: Float64Array, pct: number): number {
  const n = sorted.length;
  const idx = (pct / 100) * (n - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(lo + 1, n - 1);
  const frac = idx - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

/**
 * Symmetric percentile clip: the low bound is the (100 - p) / 2
 * percentile and the high bound the mirrored one, linearly
 * interpolated in the sorted values. `p` clamps to (0, 100]; no
 * finite values yields { 0, 1 }.
 */
export function percentileLimits(data: Float32Array, p: number): Limits {
  const sorted = sortedFinite(data);
  if (sorted.length === 0) return { vmin: 0, vmax: 1 };
  const clampedP = Math.min(100, Math.max(0, Number.isFinite(p) ? p : 0));
  const loPct = (100 - clampedP) / 2;
  const hiPct = 100 - loPct;
  return {
    vmin: interpolate(sorted, loPct),
    vmax: interpolate(sorted, hiPct),
  };
}

/**
 * IRAF-style ZScale interval: sigma-clipped line fit through up to
 * 1000 evenly spaced sorted samples, widened by `contrast` * slope
 * around the median. Falls back to the sampled min/max when the fit
 * is unusable.
 */
export function zscaleLimits(data: Float32Array, contrast = 0.25): Limits {
  // Pass 1: count finite values so we can pick an even stride.
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    if (Number.isFinite(data[i])) count++;
  }
  if (count === 0) return { vmin: 0, vmax: 1 };

  // Pass 2: pick up to 1000 evenly spaced finite values. The stride
  // keeps the sample count bounded; the last finite value is always
  // included so tail extremes are never skipped.
  const stride = Math.max(1, Math.ceil(count / 1000));
  const samples: number[] = [];
  let seen = 0;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (!Number.isFinite(value)) continue;
    if (seen % stride === 0 || seen === count - 1) samples.push(value);
    seen++;
  }
  samples.sort((a, b) => a - b);

  const n = samples.length;
  const minVal = samples[0];
  const maxVal = samples[n - 1];
  if (n === 1 || minVal === maxVal) return { vmin: minVal, vmax: maxVal };

  const med =
    n % 2 === 1
      ? samples[(n - 1) / 2]
      : (samples[n / 2 - 1] + samples[n / 2]) / 2;

  // Iteratively sigma-clipped linear fit y = intercept + slope * x,
  // where x is the rank (0..n-1) of each sorted sample.
  let active: number[] = [];
  for (let i = 0; i < n; i++) active.push(i);
  let slope = 0;
  const minActive = Math.max(5, Math.floor(n * 0.05));
  for (let iter = 0; iter < 5; iter++) {
    const m = active.length;
    if (m < 2) break;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (const i of active) {
      sx += i;
      sy += samples[i];
      sxx += i * i;
      sxy += i * samples[i];
    }
    const denom = m * sxx - sx * sx;
    if (denom === 0) break;
    slope = (m * sxy - sx * sy) / denom;
    const intercept = (sy - slope * sx) / m;

    if (m < minActive) break;

    // Residual sigma (std dev about the mean residual).
    let sum = 0;
    for (const i of active) sum += samples[i] - (intercept + slope * i);
    const mean = sum / m;
    let varSum = 0;
    for (const i of active) {
      const r = samples[i] - (intercept + slope * i) - mean;
      varSum += r * r;
    }
    const sigma = Math.sqrt(varSum / m);
    if (!(sigma > 0)) break;

    const kept: number[] = [];
    for (const i of active) {
      if (Math.abs(samples[i] - (intercept + slope * i)) <= 2.5 * sigma) {
        kept.push(i);
      }
    }
    if (kept.length === m) break; // nothing rejected
    active = kept;
  }

  if (!Number.isFinite(slope) || slope <= 0 || contrast <= 0) {
    return { vmin: minVal, vmax: maxVal };
  }

  const center = (n - 1) / 2;
  const z1 = Math.max(minVal, med - (center * slope) / contrast);
  const z2 = Math.min(maxVal, med + ((n - 1 - center) * slope) / contrast);
  if (z2 <= z1) return { vmin: minVal, vmax: maxVal };
  return { vmin: z1, vmax: z2 };
}

/** Computes the display interval for `data` using the given mode. */
export function computeLimits(data: Float32Array, mode: IntervalMode): Limits {
  switch (mode) {
    case "minmax":
      return minmaxLimits(data);
    case "p99.5":
      return percentileLimits(data, 99.5);
    case "p99":
      return percentileLimits(data, 99);
    case "p95":
      return percentileLimits(data, 95);
    case "zscale":
      return zscaleLimits(data);
  }
}