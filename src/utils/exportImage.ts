/**
 * PNG export helpers for the image viewer. The transform, tick, colorbar,
 * layout and filename helpers are pure and run in Node. `exportImagePng`
 * touches the DOM only when called.
 */
import type { Preview } from "../parsers/fitsPreview";
import { getColormapLut, mapToRgba, type ColormapName } from "./colormaps";
import { formatPixelValue } from "./cursorReadout";
import type { IntervalMode, StretchMode } from "./stretch";

/** Exact inverse of `applyStretch` for normalized display values. */
export function invertStretch(u: number, mode: StretchMode, logA = 1000, asinhB = 0.1): number {
  if (!Number.isFinite(u)) return 0;
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  switch (mode) {
    case "sqrt": return x * x;
    case "log": return (Math.pow(1 + logA, x) - 1) / logA;
    case "asinh": return asinhB * Math.sinh(x * Math.asinh(1 / asinhB));
    default: return x; // "linear"
  }
}

export interface ColorbarTick { u: number; value: number; label: string }

/** Ticks from u = 0 (bottom, vmin) to u = 1 (top, vmax). */
export function computeColorbarTicks(vmin: number, vmax: number, stretch: StretchMode, count = 5): ColorbarTick[] {
  const n = Number.isFinite(count) ? Math.max(2, Math.floor(count)) : 5;
  const flatValue = Number.isFinite(vmin) ? vmin : 0;
  return Array.from({ length: n }, (_, i) => {
    const u = i / (n - 1);
    if (!(vmax > vmin)) {
      return { u, value: flatValue, label: formatPixelValue(flatValue) };
    }
    const value = vmin + invertStretch(u, stretch) * (vmax - vmin);
    return { u, value, label: formatPixelValue(value) };
  });
}

/**
 * Vertical RGBA strip: row 0 is the top (u = 1) and the last row is the
 * bottom (u = 0). Inversion samples the LUT at 1 - u to match image output.
 */
export function buildColorbarRgba(height: number, colormap: ColormapName, invert = false): Uint8ClampedArray {
  const h = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : 0;
  const rgba = new Uint8ClampedArray(h * 4);
  const lut = getColormapLut(colormap);
  for (let row = 0; row < h; row++) {
    const u = h === 1 ? 0.5 : 1 - row / (h - 1);
    const idx = Math.min(255, Math.max(0, Math.round((invert ? 1 - u : u) * 255)));
    rgba.set(lut.subarray(idx * 4, idx * 4 + 4), row * 4);
  }
  return rgba;
}

export interface ExportLayout {
  width: number; height: number; imageScale: number;
  imageRect: { x: number; y: number; w: number; h: number };
  barRect: { x: number; y: number; w: number; h: number };
  labelX: number; captionY: number;
}

const PAD = 20, GAP = 16, BAR_W = 20, LABEL_W = 88, TICK_GAP = 8, CAPTION_H = 28;

/** Canvas geometry for the image, colorbar, labels and caption. */
export function computeExportLayout(imgW: number, imgH: number): ExportLayout {
  const w = Math.max(1, Math.floor(imgW));
  const h = Math.max(1, Math.floor(imgH));
  const imageScale = Math.max(1, Math.ceil(256 / Math.max(1, Math.max(w, h))));
  const sw = w * imageScale;
  const sh = h * imageScale;
  const imageRect = { x: PAD, y: PAD, w: sw, h: sh };
  const barRect = { x: PAD + sw + GAP, y: PAD, w: BAR_W, h: sh };
  const labelX = barRect.x + BAR_W + TICK_GAP;
  return {
    width: labelX + LABEL_W + PAD, height: PAD + sh + CAPTION_H,
    imageScale, imageRect, barRect, labelX, captionY: PAD + sh + 20,
  };
}

/** Safe download name: `<label>-<stretch>-<colormap>.png`. */
export function buildExportFilename(label: string | undefined, stretch: StretchMode, colormap: ColormapName): string {
  const stripped = (label ?? "").trim().replace(/\.(?:fits|fit|fts)$/i, "");
  let safeBase = stripped
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (safeBase === "") safeBase = "orbitkit-image";
  return `${safeBase}-${stretch}-${colormap}.png`;
}

export interface ExportImageOptions {
  preview: Preview; vmin: number; vmax: number;
  stretch: StretchMode; interval: IntervalMode; colormap: ColormapName; invert: boolean;
  label?: string;
}

const BG = "#ffffff", BACKDROP = "#e5e7eb", BORDER = "#4b5563", TEXT = "#1c1e21";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const CAPTION_FONT = "12px system-ui, sans-serif";

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2D canvas context unavailable");
  return [canvas, ctx];
}

/** Renders the current view to PNG and triggers a browser download. */
export async function exportImagePng(options: ExportImageOptions): Promise<void> {
  const { preview, vmin, vmax, stretch, interval, colormap, invert, label } = options;
  const layout = computeExportLayout(preview.width, preview.height);
  const [canvas, ctx] = makeCanvas(layout.width, layout.height);

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, layout.width, layout.height);
  const { imageRect, barRect } = layout;
  ctx.fillStyle = BACKDROP;
  ctx.fillRect(imageRect.x, imageRect.y, imageRect.w, imageRect.h);

  const rgba = mapToRgba(preview.data, vmin, vmax, stretch, colormap, invert);
  const stride = preview.width * 4;
  const [imageCanvas, imageCtx] = makeCanvas(preview.width, preview.height);
  const image = imageCtx.createImageData(preview.width, preview.height);
  for (let row = 0; row < preview.height; row++) {
    // FITS row 0 is the bottom: output row r comes from row h - 1 - r.
    const src = (preview.height - 1 - row) * stride;
    image.data.set(rgba.subarray(src, src + stride), row * stride);
  }
  imageCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(imageCanvas, imageRect.x, imageRect.y, imageRect.w, imageRect.h);

  const [barCanvas, barCtx] = makeCanvas(1, barRect.h);
  const bar = barCtx.createImageData(1, barRect.h);
  bar.data.set(buildColorbarRgba(barRect.h, colormap, invert));
  barCtx.putImageData(bar, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(barCanvas, barRect.x, barRect.y, barRect.w, barRect.h);

  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 1;
  ctx.strokeRect(imageRect.x + 0.5, imageRect.y + 0.5, imageRect.w - 1, imageRect.h - 1);
  ctx.strokeRect(barRect.x + 0.5, barRect.y + 0.5, barRect.w - 1, barRect.h - 1);

  ctx.fillStyle = TEXT;
  ctx.font = `11px ${MONO}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const tick of computeColorbarTicks(vmin, vmax, stretch, 5)) {
    const y = barRect.y + (1 - tick.u) * barRect.h;
    ctx.beginPath();
    ctx.moveTo(barRect.x + barRect.w, y);
    ctx.lineTo(barRect.x + barRect.w + 5, y);
    ctx.stroke();
    ctx.fillText(tick.label, layout.labelX, y);
  }

  ctx.font = CAPTION_FONT;
  ctx.textBaseline = "alphabetic";
  const caption =
    `${preview.srcWidth} x ${preview.srcHeight}, step ${preview.step}, ` +
    `${interval}, ${stretch}, ${colormap}${invert ? " (inverted)" : ""}`;
  ctx.fillText(caption, imageRect.x, layout.captionY);

  const filename = buildExportFilename(label, stretch, colormap);
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((result) => resolve(result), "image/png");
    } else {
      resolve(null);
    }
  });
  let href: string;
  let objectUrl: string | null = null;
  if (blob) {
    objectUrl = URL.createObjectURL(blob);
    href = objectUrl;
  } else {
    href = canvas.toDataURL("image/png");
  }
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
