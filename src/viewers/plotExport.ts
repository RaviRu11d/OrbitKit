/**
 * Browser download helpers for Plot Builder exports. Pure SVG string building
 * lives in `src/utils/plotSvgExport.ts`; this module only wraps Blob/link DOM.
 */
import { buildPlotSvg, type PlotSvgOptions } from "../utils/plotSvgExport";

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
