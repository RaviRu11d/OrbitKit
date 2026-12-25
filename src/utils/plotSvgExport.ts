/**
 * Pure, DOM-free standalone SVG serializer for Plot Builder exports. Handles
 * Scatter, Line (with gaps), Y error bars, Histogram bars, log/linear ticks,
 * XML escaping, clipping and large-table render stride.
 */
import {
  computePlotRect, computeRenderStride, dataToCanvas, type PlotBounds, type PlotRect,
} from "./plotMath";
import {
  errorBarEndpoints, generateAxisTicks, isValidForScale, scaleValue, type AxisScale,
} from "./plotScale";
import { projectBounds } from "./plotViewport";
import type { HistogramBin } from "./tableStats";

export type SvgPlotMode = "scatter" | "line" | "histogram";
export interface SvgPalette {
  bg: string; plotBg: string; grid: string; axis: string;
  text: string; textMuted: string; series: string; crosshair: string;
}
const LIGHT_SVG_PALETTE: SvgPalette = {
  bg: "#ffffff", plotBg: "#ffffff", grid: "#e5e7eb", axis: "#4b5563",
  text: "#1c1e21", textMuted: "#6b7280", series: "#2563eb", crosshair: "#6b7280",
};
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const EMPTY = new Float64Array(0);
const ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
};
export interface PlotSvgOptions {
  mode: SvgPlotMode; bounds: PlotBounds; xLabel: string; yLabel: string;
  xScale?: AxisScale; yScale?: AxisScale; xs?: ArrayLike<number>; ys?: ArrayLike<number>;
  errs?: ArrayLike<number> | null; bins?: ReadonlyArray<HistogramBin>;
  title?: string; width?: number; height?: number; palette?: Partial<SvgPalette>;
}

export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}
function num(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}
function positiveInt(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}
type Point = { px: number; py: number };
function allFinite(a: Point, b: Point): boolean {
  return Number.isFinite(a.px) && Number.isFinite(a.py) &&
    Number.isFinite(b.px) && Number.isFinite(b.py);
}
function point(
  x: number, y: number, projected: PlotBounds, rect: PlotRect, xScale: AxisScale, yScale: AxisScale,
): Point {
  return dataToCanvas(scaleValue(x, xScale), scaleValue(y, yScale), projected, rect);
}
function scatterPath(
  xs: ArrayLike<number>, ys: ArrayLike<number>, projected: PlotBounds, rect: PlotRect,
  xScale: AxisScale, yScale: AxisScale, stride: number,
): string {
  const count = Math.min(xs.length, ys.length);
  let d = "";
  for (let i = 0; i < count; i += stride) {
    const x = xs[i], y = ys[i];
    if (!isValidForScale(x, xScale) || !isValidForScale(y, yScale)) continue;
    const p = point(x, y, projected, rect, xScale, yScale);
    if (Number.isFinite(p.px) && Number.isFinite(p.py)) {
      d += `M${num(p.px - 2)} ${num(p.py - 2)}h4v4h-4Z`;
    }
  }
  return d;
}
function linePath(
  xs: ArrayLike<number>, ys: ArrayLike<number>, projected: PlotBounds, rect: PlotRect,
  xScale: AxisScale, yScale: AxisScale, stride: number,
): string {
  const count = Math.min(xs.length, ys.length);
  let d = "", penDown = false;
  for (let i = 0; i < count; i += stride) {
    const x = xs[i], y = ys[i];
    if (!isValidForScale(x, xScale) || !isValidForScale(y, yScale)) { penDown = false; continue; }
    const p = point(x, y, projected, rect, xScale, yScale);
    if (!Number.isFinite(p.px) || !Number.isFinite(p.py)) { penDown = false; continue; }
    d += penDown ? `L${num(p.px)} ${num(p.py)}` : `M${num(p.px)} ${num(p.py)}`;
    penDown = true;
  }
  return d;
}

function errorBarsPath(
  xs: ArrayLike<number>, ys: ArrayLike<number>, errs: ArrayLike<number>,
  bounds: PlotBounds, projected: PlotBounds, rect: PlotRect,
  xScale: AxisScale, yScale: AxisScale, stride: number,
): string {
  const count = Math.min(xs.length, ys.length, errs.length);
  const floor = yScale === "log" ? bounds.yMin : undefined;
  let d = "";
  for (let i = 0; i < count; i += stride) {
    const x = xs[i];
    if (!isValidForScale(x, xScale)) continue;
    const ends = errorBarEndpoints(ys[i], errs[i], yScale, floor);
    if (ends === null) continue;
    const top = point(x, ends.high, projected, rect, xScale, yScale);
    const bottom = point(x, ends.low, projected, rect, xScale, yScale);
    if (!allFinite(top, bottom)) continue;
    d += `M${num(top.px)} ${num(top.py)}L${num(bottom.px)} ${num(bottom.py)}` +
      `M${num(bottom.px - 3)} ${num(bottom.py)}h6M${num(top.px - 3)} ${num(top.py)}h6`;
  }
  return d;
}

function histogramPath(
  bins: ReadonlyArray<HistogramBin>, bounds: PlotBounds, projected: PlotBounds, rect: PlotRect,
  xScale: AxisScale, yScale: AxisScale,
): string {
  if (yScale === "log" && !(bounds.yMin > 0)) return "";
  const baseline = yScale === "log" ? bounds.yMin : 0;
  let d = "";
  for (const bin of bins) {
    if (!Number.isFinite(bin.start) || !Number.isFinite(bin.end) ||
        !Number.isFinite(bin.count) || bin.count <= 0 || !(bin.end > bin.start)) continue;
    const topLeft = point(bin.start, bin.count, projected, rect, xScale, yScale);
    const topRight = point(bin.end, bin.count, projected, rect, xScale, yScale);
    const bottom = point(bin.start, baseline, projected, rect, xScale, yScale);
    if (!allFinite(topLeft, topRight) || !Number.isFinite(bottom.py) ||
        !Number.isFinite(bottom.px) || !(topRight.px > topLeft.px)) continue;
    d += `M${num(topLeft.px)} ${num(topLeft.py)}H${num(topRight.px)}` +
      `V${num(bottom.py)}H${num(topLeft.px)}Z`;
  }
  return d;
}

/** Builds a complete standalone SVG document reflecting the current plot state. */
export function buildPlotSvg(options: PlotSvgOptions): string {
  const width = positiveInt(options.width, 1200), height = positiveInt(options.height, 750);
  const rect = computePlotRect(width, height);
  const palette: SvgPalette = { ...LIGHT_SVG_PALETTE, ...options.palette };
  const xScale = options.xScale ?? "linear", yScale = options.yScale ?? "linear";
  const bounds = options.bounds;
  const hasBounds =
    isValidForScale(bounds.xMin, xScale) && isValidForScale(bounds.xMax, xScale) &&
    isValidForScale(bounds.yMin, yScale) && isValidForScale(bounds.yMax, yScale) &&
    bounds.xMax > bounds.xMin && bounds.yMax > bounds.yMin;
  const projected = hasBounds ? projectBounds(bounds, xScale, yScale) : null;
  const esc = escapeXml, left = rect.x, top = rect.y, bottom = rect.y + rect.h;
  const right = left + rect.w, widthPx = rect.w, heightPx = rect.h;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" ` +
      `width="${width}" height="${height}">`,
    `<defs><clipPath id="plot-clip"><rect x="${num(left)}" y="${num(top)}" ` +
      `width="${num(widthPx)}" height="${num(heightPx)}" /></clipPath></defs>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${esc(palette.bg)}" />`,
    `<rect x="${num(left)}" y="${num(top)}" width="${num(widthPx)}" height="${num(heightPx)}" ` +
      `fill="${esc(palette.plotBg)}" />`,
  ];
  if (options.title !== undefined && options.title !== "") {
    parts.push(`<text x="${num(left + widthPx / 2)}" y="16" text-anchor="middle" ` +
      `font-family="system-ui, sans-serif" font-size="12" font-weight="600" ` +
      `fill="${esc(palette.text)}">${esc(options.title)}</text>`);
  }
  if (projected !== null) {
    const xTarget = Math.max(2, Math.min(10, Math.floor(widthPx / 90)));
    const yTarget = Math.max(2, Math.min(10, Math.floor(heightPx / 60)));
    for (const tick of generateAxisTicks(bounds.xMin, bounds.xMax, xScale, xTarget)) {
      const px = dataToCanvas(scaleValue(tick.value, xScale), projected.yMin, projected, rect).px;
      if (!Number.isFinite(px)) continue;
      parts.push(
        `<line x1="${num(px)}" y1="${num(top)}" x2="${num(px)}" y2="${num(bottom)}" stroke="${esc(palette.grid)}" stroke-width="1" />`,
        `<line x1="${num(px)}" y1="${num(bottom)}" x2="${num(px)}" y2="${num(bottom + 4)}" stroke="${esc(palette.axis)}" stroke-width="1" />`,
        `<text x="${num(px)}" y="${num(bottom + 17)}" text-anchor="middle" font-size="11" font-family="${esc(MONO)}" fill="${esc(palette.textMuted)}">${esc(tick.label)}</text>`,
      );
    }
    for (const tick of generateAxisTicks(bounds.yMin, bounds.yMax, yScale, yTarget)) {
      const py = dataToCanvas(projected.xMin, scaleValue(tick.value, yScale), projected, rect).py;
      if (!Number.isFinite(py)) continue;
      parts.push(
        `<line x1="${num(left)}" y1="${num(py)}" x2="${num(right)}" y2="${num(py)}" stroke="${esc(palette.grid)}" stroke-width="1" />`,
        `<line x1="${num(left - 4)}" y1="${num(py)}" x2="${num(left)}" y2="${num(py)}" stroke="${esc(palette.axis)}" stroke-width="1" />`,
        `<text x="${num(left - 7)}" y="${num(py + 4)}" text-anchor="end" font-size="11" font-family="${esc(MONO)}" fill="${esc(palette.textMuted)}">${esc(tick.label)}</text>`,
      );
    }
    const xs = options.xs ?? EMPTY, ys = options.ys ?? EMPTY, errs = options.errs ?? null;
    const stride = computeRenderStride(Math.min(xs.length, ys.length));
    const geometry: string[] = [];
    if (options.mode === "histogram") {
      const bars = histogramPath(options.bins ?? [], bounds, projected, rect, xScale, yScale);
      if (bars !== "") geometry.push(
        `<path class="plot-bars" d="${bars}" fill="${esc(palette.series)}" />`);
    } else {
      if (errs !== null) {
        const bars = errorBarsPath(xs, ys, errs, bounds, projected, rect, xScale, yScale, stride);
        if (bars !== "") geometry.push(
          `<path class="plot-error-bars" d="${bars}" fill="none" stroke="${esc(palette.crosshair)}" stroke-width="1" />`);
      }
      if (options.mode === "line") {
        const d = linePath(xs, ys, projected, rect, xScale, yScale, stride);
        if (d !== "") geometry.push(
          `<path class="plot-series" d="${d}" fill="none" stroke="${esc(palette.series)}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />`);
      } else {
        const d = scatterPath(xs, ys, projected, rect, xScale, yScale, stride);
        if (d !== "") geometry.push(
          `<path class="plot-points" d="${d}" fill="${esc(palette.series)}" />`);
      }
    }
    if (geometry.length > 0) parts.push(`<g clip-path="url(#plot-clip)">`, ...geometry, `</g>`);
    parts.push(`<rect x="${num(left)}" y="${num(top)}" width="${num(widthPx)}" ` +
      `height="${num(heightPx)}" fill="none" stroke="${esc(palette.axis)}" stroke-width="1" />`);
  }
  const centerY = top + heightPx / 2, labelY = Math.min(height - 6, bottom + 38);
  parts.push(
    `<text x="${num(left + widthPx / 2)}" y="${num(labelY)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="${esc(palette.text)}">${esc(options.xLabel)}</text>`,
    `<text x="14" y="${num(centerY)}" text-anchor="middle" font-size="12" font-family="system-ui, sans-serif" fill="${esc(palette.text)}" transform="rotate(-90 14 ${num(centerY)})">${esc(options.yLabel)}</text>`,
    `</svg>`,
  );
  return parts.join("\n");
}
