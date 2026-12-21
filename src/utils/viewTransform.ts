/**
 * Pure viewport transform math for the image viewer. No DOM access so the
 * module stays trivially testable without jsdom.
 */

export interface ViewTransform {
  /** CSS pixels per preview pixel. */
  scale: number;
  /** Canvas top-left x in viewport CSS pixels. */
  offsetX: number;
  /** Canvas top-left y in viewport CSS pixels. */
  offsetY: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function fitTransform(
  viewportW: number,
  viewportH: number,
  imgW: number,
  imgH: number,
): ViewTransform {
  if (viewportW <= 0 || viewportH <= 0 || imgW <= 0 || imgH <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }
  const scale = Math.min(viewportW / imgW, viewportH / imgH);
  return {
    scale,
    offsetX: (viewportW - imgW * scale) / 2,
    offsetY: (viewportH - imgH * scale) / 2,
  };
}

export function zoomBounds(fitScale: number): { minScale: number; maxScale: number } {
  return {
    minScale: Math.max(1e-3, fitScale * 0.5),
    maxScale: Math.max(fitScale * 16, 64),
  };
}

export function zoomAtPoint(
  t: ViewTransform,
  factor: number,
  cx: number,
  cy: number,
  minScale: number,
  maxScale: number,
): ViewTransform {
  if (!(t.scale > 0) || !Number.isFinite(factor)) return { ...t };
  const nextScale = clamp(t.scale * factor, minScale, maxScale);
  const ix = (cx - t.offsetX) / t.scale;
  const iy = (cy - t.offsetY) / t.scale;
  return {
    scale: nextScale,
    offsetX: cx - ix * nextScale,
    offsetY: cy - iy * nextScale,
  };
}

export function panBy(t: ViewTransform, dx: number, dy: number): ViewTransform {
  return {
    scale: t.scale,
    offsetX: t.offsetX + dx,
    offsetY: t.offsetY + dy,
  };
}

export function viewportToImagePixel(
  t: ViewTransform,
  vx: number,
  vy: number,
  imgW: number,
  imgH: number,
): { x: number; y: number } | null {
  if (!(t.scale > 0)) return null;
  const ix = (vx - t.offsetX) / t.scale;
  const iy = (vy - t.offsetY) / t.scale;
  if (ix < 0 || ix >= imgW || iy < 0 || iy >= imgH) return null;
  // Canvas y grows downward; FITS row 0 sits at the bottom of the canvas.
  return { x: Math.floor(ix), y: imgH - 1 - Math.floor(iy) };
}
