/**
 * Pure, DOM-free axis scaling for the Plot Builder: linear/log10 transforms,
 * positive-value filtering, log ticks, error-bar endpoints and auto-fit bounds.
 */
import {
  computePlotBounds, formatTickValue, generateNiceTicks, type AxisTick, type PlotBounds,
} from "./plotMath";

export type AxisScale = "linear" | "log";
const LOG_MIN_EXP = -308, LOG_MAX_EXP = 308;
export function isLogPositive(value: number): boolean { return Number.isFinite(value) && value > 0; }
export function isValidForScale(value: number, scale: AxisScale): boolean {
  return scale === "log" ? isLogPositive(value) : Number.isFinite(value);
}
export function scaleValue(value: number, scale: AxisScale): number {
  return scale === "log" ? (isLogPositive(value) ? Math.log10(value) : Number.NaN) : value;
}
export function unscaleValue(value: number, scale: AxisScale): number {
  if (scale === "linear") return value;
  if (!Number.isFinite(value)) return Number.NaN;
  return Math.pow(10, Math.max(LOG_MIN_EXP, Math.min(LOG_MAX_EXP, value)));
}
export interface PairFilterCounts { valid: number; skippedLog: number; }
export function countValidPairs(
  xs: ArrayLike<number>, ys: ArrayLike<number>, xScale: AxisScale, yScale: AxisScale,
): PairFilterCounts {
  const count = Math.min(xs.length, ys.length);
  let valid = 0, skippedLog = 0;
  for (let i = 0; i < count; i += 1) {
    const x = xs[i], y = ys[i];
    if (isValidForScale(x, xScale) && isValidForScale(y, yScale)) { valid += 1; continue; }
    if ((xScale === "log" && !isValidForScale(x, xScale)) ||
        (yScale === "log" && !isValidForScale(y, yScale))) skippedLog += 1;
  }
  return { valid, skippedLog };
}
export function formatLogTickValue(value: number): string {
  if (!isLogPositive(value)) return "";
  const exponent = Math.log10(value), rounded = Math.round(exponent);
  if (Math.abs(exponent - rounded) < 1e-9) {
    if (rounded < -2 || rounded > 2) return `1e${rounded}`;
    const text = (10 ** rounded).toFixed(Math.max(0, -rounded));
    return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
  }
  if (value >= 0.01 && value < 1000) return formatTickValue(value, Math.abs(value) * 1e-6);
  const exp = Math.floor(Math.log10(value)), mantissa = value / 10 ** exp;
  return `${Number(mantissa.toPrecision(3))}e${exp}`;
}
function collectLogTicks(
  min: number, max: number, multipliers: readonly number[], seen: Set<number>,
): AxisTick[] {
  const ticks: AxisTick[] = [];
  const kMin = Math.floor(Math.log10(min)) - 1, kMax = Math.ceil(Math.log10(max)) + 1;
  for (let k = kMin; k <= kMax; k += 1) {
    const magnitude = 10 ** k;
    for (const multiplier of multipliers) {
      const value = multiplier * magnitude, key = Math.round(Math.log10(value) * 1e9);
      if (!isLogPositive(value) || value < min - magnitude * 1e-9 ||
          value > max + magnitude * 1e-9 || seen.has(key)) continue;
      seen.add(key);
      ticks.push({ value, label: formatLogTickValue(value) });
    }
  }
  return ticks.sort((a, b) => a.value - b.value);
}
function thinTicks(ticks: AxisTick[], target: number): AxisTick[] {
  if (ticks.length <= target) return ticks;
  const step = Math.ceil(ticks.length / target);
  return ticks.filter((_, index) => index % step === 0);
}
/** Clean decade ticks; 2x/5x multiples appear only when < 2 decades are visible. */
export function generateLogTicks(min: number, max: number, targetCount = 6): AxisTick[] {
  if (!isLogPositive(min) || !isLogPositive(max) || max <= min) return [];
  const target = Number.isFinite(targetCount) ? Math.max(2, Math.floor(targetCount)) : 6;
  const seen = new Set<number>();
  const decades = collectLogTicks(min, max, [1], seen);
  if (decades.length >= 2) return thinTicks(decades, target);
  const fine = [...decades, ...collectLogTicks(min, max, [2, 5], seen)]
    .sort((a, b) => a.value - b.value);
  if (fine.length >= 2) return thinTicks(fine, target);
  const dense = [...fine, ...collectLogTicks(min, max, [1, 2, 3, 4, 5, 6, 7, 8, 9], seen)]
    .sort((a, b) => a.value - b.value);
  return dense.length >= 2 ? thinTicks(dense, target) : generateNiceTicks(min, max, target);
}
export function generateAxisTicks(
  min: number, max: number, scale: AxisScale, targetCount = 6,
): AxisTick[] {
  return scale === "log" ? generateLogTicks(min, max, targetCount)
    : generateNiceTicks(min, max, targetCount);
}
/** Pads a value range on one axis; log padding stays positive and finite. */
export function padRange(
  min: number, max: number, scale: AxisScale, padFraction = 0.05,
): [number, number] | null {
  if (!isValidForScale(min, scale) || !isValidForScale(max, scale) || max < min) return null;
  const pad = Number.isFinite(padFraction) ? Math.max(0, padFraction) : 0.05;
  if (scale === "linear") {
    if (max > min) {
      const margin = (max - min) * pad;
      return [min - margin, max + margin];
    }
    const margin = Math.max(Math.abs(min) * 0.05, 1);
    return [min - margin, min + margin];
  }
  const lo = Math.log10(min), hi = Math.log10(max), span = hi - lo;
  const margin = span > 0 ? span * pad : 0.5;
  return [unscaleValue(lo - margin, "log"), unscaleValue(hi + margin, "log")];
}
export function padScaledBounds(
  xMin: number, xMax: number, yMin: number, yMax: number,
  xScale: AxisScale, yScale: AxisScale, padFraction = 0.05,
): PlotBounds | null {
  const x = padRange(xMin, xMax, xScale, padFraction), y = padRange(yMin, yMax, yScale, padFraction);
  return x === null || y === null ? null : { xMin: x[0], xMax: x[1], yMin: y[0], yMax: y[1] };
}
/** Symmetric vertical error endpoints; non-positive errors return null. */
export function errorBarEndpoints(
  y: number, err: number, scale: AxisScale, logFloor?: number,
): { low: number; high: number } | null {
  if (!isValidForScale(y, scale) || !Number.isFinite(err) || err <= 0) return null;
  const high = y + err;
  if (!Number.isFinite(high) || (scale === "log" && !(high > 0))) return null;
  let low = y - err;
  if (scale === "log" && !(low > 0)) {
    low = logFloor !== undefined && isLogPositive(logFloor) ? logFloor : y * 1e-6;
    if (!(low > 0)) low = Number.MIN_VALUE;
  }
  return Number.isFinite(low) ? { low, high } : null;
}
export interface ScaledBoundsOptions {
  xScale?: AxisScale; yScale?: AxisScale; errs?: ArrayLike<number> | null; padFraction?: number;
}
/** Auto-fit bounds obeying log positivity and including optional Y error bars. */
export function computeScaledBounds(
  xs: ArrayLike<number>, ys: ArrayLike<number>, options: ScaledBoundsOptions = {},
): PlotBounds | null {
  const xScale = options.xScale ?? "linear", yScale = options.yScale ?? "linear";
  const errs = options.errs ?? null, pad = options.padFraction ?? 0.05;
  if (xScale === "linear" && yScale === "linear" && errs === null) {
    return computePlotBounds(xs, ys, pad);
  }
  const count = Math.min(xs.length, ys.length);
  const errCount = errs === null ? 0 : Math.min(count, errs.length);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  let valid = 0;
  for (let i = 0; i < count; i += 1) {
    const x = xs[i], y = ys[i];
    if (!isValidForScale(x, xScale) || !isValidForScale(y, yScale)) continue;
    valid += 1;
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
    if (yScale !== "linear" || i >= errCount || errs === null) continue;
    const err = errs[i];
    if (!Number.isFinite(err) || err <= 0) continue;
    const high = y + err, low = y - err;
    if (Number.isFinite(high) && high > yMax) yMax = high;
    if (Number.isFinite(low) && low < yMin) yMin = low;
  }
  if (valid === 0) return null;
  if (yScale === "log" && errs !== null && errCount > 0 && Number.isFinite(yMin)) {
    const floor = Math.max(Number.MIN_VALUE, yMin * 0.5);
    for (let i = 0; i < errCount; i += 1) {
      const ends = errorBarEndpoints(ys[i], errs[i], "log", floor);
      if (ends === null) continue;
      if (ends.low < yMin) yMin = ends.low;
      if (ends.high > yMax) yMax = ends.high;
    }
  }
  return padScaledBounds(xMin, xMax, yMin, yMax, xScale, yScale, pad);
}
