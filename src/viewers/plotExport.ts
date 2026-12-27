/**
 * Browser download helpers for Plot Builder exports. Pure SVG string building
 * lives in `src/utils/plotSvgExport.ts`; this module only wraps Blob/link DOM.
 */
import type { PlotBounds } from "../utils/plotMath";
import type { AxisScale } from "../utils/plotScale";
import { buildPlotSvg, type PlotSvgOptions } from "../utils/plotSvgExport";
import type { HistogramBin } from "../utils/tableStats";
import {
  drawPlot, LIGHT_EXPORT_PALETTE, type PlotMode,
} from "./plotRenderer";

const EXPORT_WIDTH = 1200;
const EXPORT_HEIGHT = 750;

export interface PlotExportOptions {
  xs: ArrayLike<number>; ys: ArrayLike<number>; bounds: PlotBounds | null; xLabel: string; yLabel: string; mode: PlotMode;
  xScale?: AxisScale; yScale?: AxisScale; errs?: ArrayLike<number> | null; bins?: ReadonlyArray<HistogramBin>;
  label?: string; xName?: string; yName?: string;
}

function sanitizePart(value: string | undefined, fallback: string): string {
  const stripped = (value ?? "").trim().replace(/\.(?:fits|fit|fts|csv|tsv|ecsv)$/i, "");
  const safe = stripped.replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  return safe === "" ? fallback : safe;
}

export function buildPlotExportFilename(
  label: string | undefined,
  xName: string,
  yName: string,
  extension: "png" | "svg" = "png",
): string {
  return `${sanitizePart(label, "orbitkit-plot")}-${sanitizePart(xName, "x")}-` +
    `${sanitizePart(yName, "y")}.${extension}`;
}

/** Renders the plot at 1200x750 on a white background and triggers a download. */
export async function exportPlotPng(options: PlotExportOptions): Promise<void> {
  const { xs, ys, bounds, xLabel, yLabel, mode, label } = options;
  const canvas = document.createElement("canvas");
  canvas.width = EXPORT_WIDTH; canvas.height = EXPORT_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  const title = mode === "histogram"
    ? `${label !== undefined && label !== "" ? `${label} — ` : ""}${xLabel} histogram`
    : label !== undefined && label !== ""
      ? `${label} — ${yLabel} vs ${xLabel}` : `${yLabel} vs ${xLabel}`;
  drawPlot(ctx, EXPORT_WIDTH, EXPORT_HEIGHT, {
    xs, ys, bounds, xLabel, yLabel, mode, palette: LIGHT_EXPORT_PALETTE, hover: null, title,
    xScale: options.xScale, yScale: options.yScale, errs: options.errs, bins: options.bins,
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

/** Serializes the plot to SVG and triggers a Blob download, revoking the URL. */
export function exportPlotSvg(options: PlotSvgOptions, filename: string): void {
  const svg = buildPlotSvg(options);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.toLowerCase().endsWith(".svg") ? filename : `${filename}.svg`;
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    URL.revokeObjectURL(url);
  }
}
