/**
 * Scale-aware plot viewport helpers: data/canvas transforms, zoom/pan and
 * hit testing in either linear or log10 axis space.
 */
import {
  canvasToData, dataToCanvas, panPlotBounds, zoomPlotBounds,
  type HoverHit, type PlotBounds, type PlotRect,
} from "./plotMath";
import { isValidForScale, scaleValue, unscaleValue, type AxisScale } from "./plotScale";

export function projectBounds(bounds: PlotBounds, xScale: AxisScale, yScale: AxisScale): PlotBounds {
  return {
    xMin: scaleValue(bounds.xMin, xScale), xMax: scaleValue(bounds.xMax, xScale),
    yMin: scaleValue(bounds.yMin, yScale), yMax: scaleValue(bounds.yMax, yScale),
  };
}

function unprojectBounds(bounds: PlotBounds, xScale: AxisScale, yScale: AxisScale): PlotBounds {
  return {
    xMin: unscaleValue(bounds.xMin, xScale), xMax: unscaleValue(bounds.xMax, xScale),
    yMin: unscaleValue(bounds.yMin, yScale), yMax: unscaleValue(bounds.yMax, yScale),
  };
}

export function dataToCanvasScaled(
  x: number, y: number, bounds: PlotBounds, rect: PlotRect, xScale: AxisScale, yScale: AxisScale,
): { px: number; py: number } {
  const projected = projectBounds(bounds, xScale, yScale);
  return dataToCanvas(scaleValue(x, xScale), scaleValue(y, yScale), projected, rect);
}

export function canvasToDataScaled(
  px: number, py: number, bounds: PlotBounds, rect: PlotRect, xScale: AxisScale, yScale: AxisScale,
): { x: number; y: number } {
  const projected = projectBounds(bounds, xScale, yScale);
  const data = canvasToData(px, py, projected, rect);
  return { x: unscaleValue(data.x, xScale), y: unscaleValue(data.y, yScale) };
}

export function zoomPlotBoundsScaled(
  bounds: PlotBounds, scaleFactor: number, anchorX: number, anchorY: number,
  initialBounds: PlotBounds, xScale: AxisScale, yScale: AxisScale,
): PlotBounds {
  const okX = isValidForScale(anchorX, xScale), okY = isValidForScale(anchorY, yScale);
  const anchorXScaled = scaleValue(okX ? anchorX : (bounds.xMin + bounds.xMax) / 2, xScale);
  const anchorYScaled = scaleValue(okY ? anchorY : (bounds.yMin + bounds.yMax) / 2, yScale);
  const zoomed = zoomPlotBounds(
    projectBounds(bounds, xScale, yScale), scaleFactor, anchorXScaled, anchorYScaled,
    projectBounds(initialBounds, xScale, yScale),
  );
  return unprojectBounds(zoomed, xScale, yScale);
}

export function panPlotBoundsScaled(
  bounds: PlotBounds, dxPx: number, dyPx: number, rect: PlotRect,
  xScale: AxisScale, yScale: AxisScale,
): PlotBounds {
  const panned = panPlotBounds(projectBounds(bounds, xScale, yScale), dxPx, dyPx, rect);
  const next = unprojectBounds(panned, xScale, yScale);
  if (!Number.isFinite(next.xMin) || !Number.isFinite(next.xMax) ||
      !Number.isFinite(next.yMin) || !Number.isFinite(next.yMax) ||
      !(next.xMax > next.xMin) || !(next.yMax > next.yMin)) return bounds;
  return next;
}

export function findNearestPointScaled(
  xs: ArrayLike<number>, ys: ArrayLike<number>, bounds: PlotBounds, rect: PlotRect,
  px: number, py: number, xScale: AxisScale, yScale: AxisScale, maxRadiusPx = 16,
): HoverHit | null {
  if (!Number.isFinite(maxRadiusPx) || maxRadiusPx < 0) return null;
  const projected = projectBounds(bounds, xScale, yScale);
  const limitSq = maxRadiusPx * maxRadiusPx;
  const xSpan = projected.xMax - projected.xMin, ySpan = projected.yMax - projected.yMin;
  const count = Math.min(xs.length, ys.length);
  let best: HoverHit | null = null;
  for (let i = 0; i < count; i += 1) {
    const x = xs[i], y = ys[i];
    if (!isValidForScale(x, xScale) || !isValidForScale(y, yScale)) continue;
    const tx = xSpan > 0 && Number.isFinite(xSpan)
      ? (scaleValue(x, xScale) - projected.xMin) / xSpan : 0.5;
    const ty = ySpan > 0 && Number.isFinite(ySpan)
      ? (scaleValue(y, yScale) - projected.yMin) / ySpan : 0.5;
    const pointPx = rect.x + tx * rect.w, pointPy = rect.y + rect.h - ty * rect.h;
    if (pointPx < rect.x - maxRadiusPx || pointPx > rect.x + rect.w + maxRadiusPx ||
        pointPy < rect.y - maxRadiusPx || pointPy > rect.y + rect.h + maxRadiusPx) continue;
    const dx = pointPx - px, dy = pointPy - py, distSq = dx * dx + dy * dy;
    if (distSq <= limitSq && (best === null || distSq < best.distSq)) {
      best = { index: i, x, y, px: pointPx, py: pointPy, distSq };
    }
  }
  return best;
}
