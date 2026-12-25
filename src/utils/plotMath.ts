/**
 * Pure, DOM-free 2D plot math: bounds, nice axis ticks, data/canvas
 * transforms, zoom/pan interaction, hit testing, and downsampling stride.
 */

export interface PlotBounds { xMin: number; xMax: number; yMin: number; yMax: number; }
export interface PlotRect { x: number; y: number; w: number; h: number; }
export interface AxisTick { value: number; label: string; }
export interface HoverHit {
  index: number;
  x: number;
  y: number;
  px: number;
  py: number;
  distSq: number;
}

/** Plot area inside a canvas, leaving room for ticks and axis titles. */
export function computePlotRect(width: number, height: number): PlotRect {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const left = Math.min(72, w * 0.3), right = Math.min(18, w * 0.06);
  const top = Math.min(24, h * 0.12), bottom = Math.min(48, h * 0.2);
  return { x: left, y: top, w: Math.max(0, w - left - right), h: Math.max(0, h - top - bottom) };
}

function padAxis(min: number, max: number, padFraction: number): [number, number] {
  if (max > min) {
    const pad = (max - min) * padFraction;
    return [min - pad, max + pad];
  }
  const pad = Math.max(Math.abs(min) * 0.05, 1);
  return [min - pad, min + pad];
}

export function computePlotBounds(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  padFraction = 0.05,
): PlotBounds | null {
  const count = Math.min(xs.length, ys.length);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  let finite = 0;
  for (let i = 0; i < count; i += 1) {
    const x = xs[i], y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    finite += 1;
    if (x < xMin) xMin = x;
    if (x > xMax) xMax = x;
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  if (finite === 0) return null;
  const pad = Number.isFinite(padFraction) ? padFraction : 0.05;
  const [x0, x1] = padAxis(xMin, xMax, pad);
  const [y0, y1] = padAxis(yMin, yMax, pad);
  return { xMin: x0, xMax: x1, yMin: y0, yMax: y1 };
}

/** Smallest number of decimals (0..20) that represents `step` exactly. */
function decimalsForStep(step: number): number {
  const absStep = Math.abs(step);
  if (!Number.isFinite(absStep) || absStep === 0) return 0;
  for (let d = 0; d <= 20; d += 1) {
    const scaled = absStep * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9 * Math.max(1, scaled)) return d;
  }
  return 12;
}

function trimFraction(text: string): string {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

export function formatTickValue(value: number, step: number): string {
  if (!Number.isFinite(value)) return "";
  const absStep = Math.abs(step);
  const zeroEps = Number.isFinite(absStep) ? absStep * 1e-9 : 0;
  if (value === 0 || Math.abs(value) < zeroEps) return "0";
  const absValue = Math.abs(value);
  if (absValue >= 1e7 || absValue < 1e-4) {
    const valueExp = Math.floor(Math.log10(absValue) + 1e-12);
    const stepExp = absStep > 0 && Number.isFinite(absStep)
      ? Math.floor(Math.log10(absStep) + 1e-12)
      : valueExp;
    const decimals = Math.max(0, Math.min(20, valueExp - stepExp));
    const [mantissa, exponent] = value.toExponential(decimals).split("e");
    return `${trimFraction(mantissa)}e${exponent}`;
  }
  const decimals = Number.isFinite(absStep) ? decimalsForStep(absStep) : 0;
  const text = trimFraction(value.toFixed(decimals));
  return text === "-0" ? "0" : text;
}

export function generateNiceTicks(
  min: number,
  max: number,
  targetCount = 6,
): AxisTick[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [];
  const target = Number.isFinite(targetCount) ? Math.max(2, Math.floor(targetCount)) : 6;
  const rawStep = (max - min) / target;
  const exponent = Math.floor(Math.log10(rawStep) + 1e-12);
  const magnitude = 10 ** exponent;
  const fraction = rawStep / magnitude;
  const nice = fraction <= 1 + 1e-12 ? 1 : fraction <= 2 + 1e-12 ? 2 : fraction <= 5 + 1e-12 ? 5 : 10;
  const step = nice * magnitude;
  const eps = step * 1e-9;
  const roundDecimals = decimalsForStep(step);
  const start = Math.ceil((min - eps) / step);
  const end = Math.floor((max + eps) / step);
  const ticks: AxisTick[] = [];
  for (let k = start; k <= end; k += 1) {
    let value = Number((k * step).toFixed(roundDecimals));
    if (Object.is(value, -0) || Math.abs(value) < eps) value = 0;
    if (value < min - eps || value > max + eps) continue;
    ticks.push({ value, label: formatTickValue(value, step) });
  }
  return ticks;
}

export function dataToCanvas(
  x: number,
  y: number,
  bounds: PlotBounds,
  rect: PlotRect,
): { px: number; py: number } {
  const xSpan = bounds.xMax - bounds.xMin;
  const ySpan = bounds.yMax - bounds.yMin;
  const tx = xSpan > 0 && Number.isFinite(xSpan) ? (x - bounds.xMin) / xSpan : 0.5;
  const ty = ySpan > 0 && Number.isFinite(ySpan) ? (y - bounds.yMin) / ySpan : 0.5;
  return { px: rect.x + tx * rect.w, py: rect.y + rect.h - ty * rect.h };
}

export function canvasToData(
  px: number,
  py: number,
  bounds: PlotBounds,
  rect: PlotRect,
): { x: number; y: number } {
  const tx = rect.w !== 0 ? (px - rect.x) / rect.w : 0.5;
  const ty = rect.h !== 0 ? 1 - (py - rect.y) / rect.h : 0.5;
  return {
    x: bounds.xMin + tx * (bounds.xMax - bounds.xMin),
    y: bounds.yMin + ty * (bounds.yMax - bounds.yMin),
  };
}

function zoomAxis(
  min: number,
  max: number,
  initMin: number,
  initMax: number,
  scaleFactor: number,
  anchor: number,
): [number, number] {
  const span = max - min;
  const initSpan = initMax - initMin;
  const minSpan = Math.max(initSpan * 1e-6, 1e-12);
  const maxSpan = Math.max(initSpan * 20, minSpan);
  const nextSpan = Math.min(Math.max(span / scaleFactor, minSpan), maxSpan);
  const t = span > 0 && Number.isFinite(span) ? (anchor - min) / span : 0.5;
  const nextMin = anchor - t * nextSpan;
  return [nextMin, nextMin + nextSpan];
}

export function zoomPlotBounds(
  bounds: PlotBounds,
  scaleFactor: number,
  anchorX: number,
  anchorY: number,
  initialBounds: PlotBounds,
): PlotBounds {
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) return bounds;
  const [xMin, xMax] = zoomAxis(
    bounds.xMin, bounds.xMax, initialBounds.xMin, initialBounds.xMax, scaleFactor, anchorX,
  );
  const [yMin, yMax] = zoomAxis(
    bounds.yMin, bounds.yMax, initialBounds.yMin, initialBounds.yMax, scaleFactor, anchorY,
  );
  return { xMin, xMax, yMin, yMax };
}

export function panPlotBounds(
  bounds: PlotBounds,
  dxPx: number,
  dyPx: number,
  rect: PlotRect,
): PlotBounds {
  if (rect.w <= 0 || rect.h <= 0 || !Number.isFinite(dxPx) || !Number.isFinite(dyPx)) {
    return bounds;
  }
  const xShift = (-dxPx / rect.w) * (bounds.xMax - bounds.xMin);
  const yShift = (dyPx / rect.h) * (bounds.yMax - bounds.yMin);
  return {
    xMin: bounds.xMin + xShift,
    xMax: bounds.xMax + xShift,
    yMin: bounds.yMin + yShift,
    yMax: bounds.yMax + yShift,
  };
}

export function findNearestPoint(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  bounds: PlotBounds,
  rect: PlotRect,
  px: number,
  py: number,
  maxRadiusPx = 16,
): HoverHit | null {
  if (!Number.isFinite(maxRadiusPx) || maxRadiusPx < 0) return null;
  const limitSq = maxRadiusPx * maxRadiusPx;
  const xSpan = bounds.xMax - bounds.xMin;
  const ySpan = bounds.yMax - bounds.yMin;
  const count = Math.min(xs.length, ys.length);
  let best: HoverHit | null = null;
  for (let i = 0; i < count; i += 1) {
    const x = xs[i], y = ys[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const tx = xSpan > 0 && Number.isFinite(xSpan) ? (x - bounds.xMin) / xSpan : 0.5;
    const ty = ySpan > 0 && Number.isFinite(ySpan) ? (y - bounds.yMin) / ySpan : 0.5;
    const pointPx = rect.x + tx * rect.w;
    const pointPy = rect.y + rect.h - ty * rect.h;
    if (
      pointPx < rect.x - maxRadiusPx || pointPx > rect.x + rect.w + maxRadiusPx ||
      pointPy < rect.y - maxRadiusPx || pointPy > rect.y + rect.h + maxRadiusPx
    ) {
      continue;
    }
    const ddx = pointPx - px, ddy = pointPy - py;
    const distSq = ddx * ddx + ddy * ddy;
    if (distSq <= limitSq && (best === null || distSq < best.distSq)) {
      best = { index: i, x, y, px: pointPx, py: pointPy, distSq };
    }
  }
  return best;
}

export function computeRenderStride(pointCount: number, maxPoints = 50000): number {
  const limit = Number.isFinite(maxPoints) ? Math.max(1, maxPoints) : 50000;
  const count = Number.isFinite(pointCount) ? Math.max(0, pointCount) : 0;
  return Math.max(1, Math.ceil(count / limit));
}
