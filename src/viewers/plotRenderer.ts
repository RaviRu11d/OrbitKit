/**
 * Canvas 2D plot drawing and PNG export helpers. No DOM queries beyond
 * computed CSS variables; export touches the DOM only when called.
 */
import {
  computeRenderStride, dataToCanvas, generateNiceTicks,
  type HoverHit, type PlotBounds, type PlotRect,
} from "../utils/plotMath";
export type PlotMode = "scatter" | "line";
export interface PlotPalette {
  bg: string; plotBg: string; grid: string; axis: string;
  text: string; textMuted: string; series: string; crosshair: string;
}
export interface PlotDrawState {
  xs: ArrayLike<number>; ys: ArrayLike<number>; bounds: PlotBounds | null;
  xLabel: string; yLabel: string; mode: PlotMode; palette: PlotPalette;
  hover: HoverHit | null; title?: string;
}
export interface PlotExportOptions {
  xs: ArrayLike<number>; ys: ArrayLike<number>; bounds: PlotBounds | null;
  xLabel: string; yLabel: string; mode: PlotMode;
  label?: string; xName?: string; yName?: string;
}
export const LIGHT_EXPORT_PALETTE: PlotPalette = {
  bg: "#ffffff", plotBg: "#ffffff", grid: "#e5e7eb", axis: "#4b5563",
  text: "#1c1e21", textMuted: "#6b7280", series: "#2563eb", crosshair: "#6b7280",
};
const TICK_FONT = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const LABEL_FONT = "12px system-ui, sans-serif";
const EMPTY_MESSAGE = "No finite data points in selected columns.";
const EXPORT_WIDTH = 1200;
const EXPORT_HEIGHT = 750;
function cssVar(style: CSSStyleDeclaration, name: string, fallback: string): string {
  const value = style.getPropertyValue(name).trim();
  return value !== "" ? value : fallback;
}
export function readPlotPalette(el: HTMLElement): PlotPalette {
  const style = getComputedStyle(el);
  return {
    bg: cssVar(style, "--pane-bg", "#ffffff"),
    plotBg: cssVar(style, "--bg", "#f4f5f7"),
    grid: cssVar(style, "--border", "#d0d4da"),
    axis: cssVar(style, "--text-muted", "#6b7280"),
    text: cssVar(style, "--text", "#1c1e21"),
    textMuted: cssVar(style, "--text-muted", "#6b7280"),
    series: cssVar(style, "--accent", "#2563eb"),
    crosshair: cssVar(style, "--text-muted", "#6b7280"),
  };
}

/** Plot area inside the canvas, leaving room for ticks and axis titles. */
export function computePlotRect(width: number, height: number): PlotRect {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const left = Math.min(72, w * 0.3), right = Math.min(18, w * 0.06);
  const top = Math.min(24, h * 0.12), bottom = Math.min(48, h * 0.2);
  return { x: left, y: top, w: Math.max(0, w - left - right), h: Math.max(0, h - top - bottom) };
}

function labelWidth(ctx: CanvasRenderingContext2D, text: string): number {
  if (typeof ctx.measureText === "function") {
    const metrics = ctx.measureText(text);
    if (metrics && Number.isFinite(metrics.width)) return metrics.width;
  }
  return text.length * 6.6;
}

function drawAxes(
  ctx: CanvasRenderingContext2D, rect: PlotRect, bounds: PlotBounds, palette: PlotPalette,
): void {
  const xTicks = generateNiceTicks(bounds.xMin, bounds.xMax, Math.max(2, Math.min(10, Math.floor(rect.w / 90))));
  const yTicks = generateNiceTicks(bounds.yMin, bounds.yMax, Math.max(2, Math.min(10, Math.floor(rect.h / 60))));
  ctx.lineWidth = 1; ctx.font = TICK_FONT;
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  let lastRight = -Infinity;
  for (const tick of xTicks) {
    const px = dataToCanvas(tick.value, bounds.yMin, bounds, rect).px;
    const half = labelWidth(ctx, tick.label) / 2;
    if (px - half < lastRight + 6) continue;
    lastRight = px + half;
    ctx.strokeStyle = palette.grid;
    ctx.beginPath(); ctx.moveTo(px, rect.y); ctx.lineTo(px, rect.y + rect.h); ctx.stroke();
    ctx.strokeStyle = palette.axis;
    ctx.beginPath(); ctx.moveTo(px, rect.y + rect.h); ctx.lineTo(px, rect.y + rect.h + 4); ctx.stroke();
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(tick.label, px, rect.y + rect.h + 7);
  }
  ctx.textAlign = "right"; ctx.textBaseline = "middle";
  let prevPy: number | null = null;
  for (const tick of yTicks) {
    const py = dataToCanvas(bounds.xMin, tick.value, bounds, rect).py;
    if (prevPy !== null && Math.abs(prevPy - py) < 15) continue;
    prevPy = py;
    ctx.strokeStyle = palette.grid;
    ctx.beginPath(); ctx.moveTo(rect.x, py); ctx.lineTo(rect.x + rect.w, py); ctx.stroke();
    ctx.strokeStyle = palette.axis;
    ctx.beginPath(); ctx.moveTo(rect.x - 4, py); ctx.lineTo(rect.x, py); ctx.stroke();
    ctx.fillStyle = palette.textMuted;
    ctx.fillText(tick.label, rect.x - 7, py);
  }
  ctx.strokeStyle = palette.axis; ctx.lineWidth = 1;
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, Math.max(0, rect.w - 1), Math.max(0, rect.h - 1));
}

function drawSeries(
  ctx: CanvasRenderingContext2D, xs: ArrayLike<number>, ys: ArrayLike<number>,
  bounds: PlotBounds, rect: PlotRect, state: PlotDrawState,
): void {
  const count = Math.min(xs.length, ys.length);
  const stride = computeRenderStride(count);
  ctx.save();
  ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
  if (state.mode === "line") {
    ctx.strokeStyle = state.palette.series;
    ctx.lineWidth = 1.25; ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.beginPath();
    let penDown = false, drew = false;
    for (let i = 0; i < count; i += stride) {
      const x = xs[i], y = ys[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) { penDown = false; continue; }
      const p = dataToCanvas(x, y, bounds, rect);
      if (penDown) ctx.lineTo(p.px, p.py); else { ctx.moveTo(p.px, p.py); penDown = true; }
      drew = true;
    }
    if (drew) ctx.stroke();
  } else {
    ctx.fillStyle = state.palette.series;
    const large = stride > 1 || count > 20000;
    if (!large) ctx.beginPath();
    for (let i = 0; i < count; i += stride) {
      const x = xs[i], y = ys[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const p = dataToCanvas(x, y, bounds, rect);
      if (large) ctx.fillRect(Math.round(p.px) - 1, Math.round(p.py) - 1, 2, 2);
      else { ctx.moveTo(p.px + 2, p.py); ctx.arc(p.px, p.py, 2, 0, Math.PI * 2); }
    }
    if (!large) ctx.fill();
  }
  ctx.restore();
}

function drawHover(
  ctx: CanvasRenderingContext2D, rect: PlotRect, hover: HoverHit, palette: PlotPalette,
): void {
  const { px, py } = hover;
  ctx.save();
  ctx.beginPath(); ctx.rect(rect.x, rect.y, rect.w, rect.h); ctx.clip();
  ctx.strokeStyle = palette.crosshair; ctx.lineWidth = 1;
  const dash = typeof ctx.setLineDash === "function";
  if (dash) ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(px, rect.y); ctx.lineTo(px, rect.y + rect.h);
  ctx.moveTo(rect.x, py); ctx.lineTo(rect.x + rect.w, py);
  ctx.stroke();
  if (dash) ctx.setLineDash([]);
  ctx.strokeStyle = palette.series; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(px, py, 5, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

export function drawPlot(
  ctx: CanvasRenderingContext2D, width: number, height: number, state: PlotDrawState,
): PlotRect {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0;
  const h = Number.isFinite(height) ? Math.max(0, height) : 0;
  const rect = computePlotRect(w, h);
  const { palette, bounds } = state;
  ctx.fillStyle = palette.bg; ctx.fillRect(0, 0, w, h);
  if (rect.w > 0 && rect.h > 0) {
    ctx.fillStyle = palette.plotBg; ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }
  if (state.title !== undefined && state.title !== "" && rect.w > 0) {
    ctx.fillStyle = palette.text; ctx.font = LABEL_FONT;
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    ctx.fillText(state.title, rect.x + rect.w / 2, 6);
  }
  if (bounds === null || rect.w < 24 || rect.h < 24) {
    ctx.fillStyle = palette.textMuted; ctx.font = LABEL_FONT;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const cx = rect.w > 0 ? rect.x + rect.w / 2 : w / 2;
    const cy = rect.h > 0 ? rect.y + rect.h / 2 : h / 2;
    ctx.fillText(EMPTY_MESSAGE, cx, cy);
    return rect;
  }
  drawAxes(ctx, rect, bounds, palette);
  ctx.fillStyle = palette.text; ctx.font = LABEL_FONT;
  ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
  ctx.fillText(state.xLabel, rect.x + rect.w / 2, Math.min(h - 6, rect.y + rect.h + 38));
  ctx.textBaseline = "middle";
  ctx.save();
  ctx.translate(14, rect.y + rect.h / 2); ctx.rotate(-Math.PI / 2);
  ctx.fillText(state.yLabel, 0, 0);
  ctx.restore();
  drawSeries(ctx, state.xs, state.ys, bounds, rect, state);
  if (state.hover != null) drawHover(ctx, rect, state.hover, palette);
  return rect;
}

function sanitizePart(value: string | undefined, fallback: string): string {
  const stripped = (value ?? "").trim().replace(/\.(?:fits|fit|fts|csv|tsv)$/i, "");
  const safe = stripped.replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return safe === "" ? fallback : safe;
}

export function buildPlotExportFilename(
  label: string | undefined, xName: string, yName: string,
): string {
  return `${sanitizePart(label, "orbitkit-plot")}-${sanitizePart(xName, "x")}-${sanitizePart(yName, "y")}.png`;
}

/** Renders the plot at 1200x750 on a white background and triggers a download. */
export async function exportPlotPng(options: PlotExportOptions): Promise<void> {
  const { xs, ys, bounds, xLabel, yLabel, mode, label } = options;
  const canvas = document.createElement("canvas");
  canvas.width = EXPORT_WIDTH; canvas.height = EXPORT_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  const title = label !== undefined && label !== ""
    ? `${label} — ${yLabel} vs ${xLabel}` : `${yLabel} vs ${xLabel}`;
  drawPlot(ctx, EXPORT_WIDTH, EXPORT_HEIGHT, {
    xs, ys, bounds, xLabel, yLabel, mode,
    palette: LIGHT_EXPORT_PALETTE, hover: null, title,
  });
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === "function") canvas.toBlob((result) => resolve(result), "image/png");
    else resolve(null);
  });
  let href: string, objectUrl: string | null = null;
  if (blob) { objectUrl = URL.createObjectURL(blob); href = objectUrl; }
  else href = canvas.toDataURL("image/png");
  const link = document.createElement("a");
  link.href = href;
  link.download = buildPlotExportFilename(label, options.xName ?? xLabel, options.yName ?? yLabel);
  link.style.display = "none";
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); if (objectUrl !== null) URL.revokeObjectURL(objectUrl); }
}
