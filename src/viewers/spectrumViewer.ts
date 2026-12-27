import type { Spectrum1D } from "../parsers/fitsPixels";
import { formatCellValue } from "../utils/tableFormat";
import {
  canvasToData,
  computePlotBounds,
  findNearestPoint,
  panPlotBounds,
  zoomPlotBounds,
  type HoverHit,
  type PlotBounds,
  type PlotRect,
} from "../utils/plotMath";
import {
  computePlotRect,
  drawPlot,
  readPlotPalette,
  type PlotMode,
  type PlotPalette,
} from "./plotRenderer";
import { exportPlotPng } from "./plotExport";

const IDLE_READOUT = "X —  Y —";
type DragState = { id: number; x: number; y: number };

export interface SpectrumView {
  /** Disconnect observers and stop any further drawing. */
  destroy: () => void;
}

/** Mount an interactive Canvas 2D viewer for a 1D FITS spectrum. */
export function renderSpectrum(
  container: HTMLElement,
  spectrum: Spectrum1D,
  label: string,
): SpectrumView {
  const xs = spectrum.axis;
  const ys = spectrum.values;
  let mode: PlotMode = "line";
  let bounds: PlotBounds | null = computePlotBounds(xs, ys);
  const initialBounds: PlotBounds | null = bounds === null ? null : { ...bounds };
  let hover: HoverHit | null = null;
  let drag: DragState | null = null;
  let exporting = false;
  let destroyed = false;
  let viewW = 0;
  let viewH = 0;
  let dpr = 1;
  let plotRect: PlotRect = computePlotRect(0, 0);
  let palette: PlotPalette = readPlotPalette(document.documentElement);

  const root = document.createElement("div");
  root.className = "plot-viewer spectrum-viewer";
  const toolbar = document.createElement("div");
  toolbar.className = "plot-toolbar";
  const modeLabel = document.createElement("label");
  modeLabel.className = "plot-control";
  const modeText = document.createElement("span");
  modeText.textContent = "Mode";
  const modeSelect = document.createElement("select");
  for (const [value, text] of [["line", "Line"], ["scatter", "Scatter"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    modeSelect.appendChild(option);
  }
  modeSelect.value = "line";
  modeLabel.append(modeText, modeSelect);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "plot-btn";
  resetBtn.textContent = "Reset";
  const exportBtn = document.createElement("button");
  exportBtn.type = "button";
  exportBtn.className = "plot-btn";
  exportBtn.textContent = "Export PNG";
  const status = document.createElement("span");
  status.className = "plot-status";
  status.textContent = `${spectrum.length.toLocaleString()} samples`;
  toolbar.append(modeLabel, resetBtn, exportBtn, status);
  const viewport = document.createElement("div");
  viewport.className = "plot-viewport";
  const canvas = document.createElement("canvas");
  canvas.className = "plot-canvas";
  viewport.appendChild(canvas);
  const readout = document.createElement("div");
  readout.className = "plot-readout";
  readout.textContent = IDLE_READOUT;
  root.append(toolbar, viewport, readout);
  container.textContent = "";
  container.appendChild(root);

  function updateReadout(): void {
    const text = hover === null
      ? IDLE_READOUT
      : `${spectrum.xLabel} ${formatCellValue(hover.x)}  ` +
        `${spectrum.yLabel} ${formatCellValue(hover.y)}  (#${hover.index + 1})`;
    if (readout.textContent !== text) readout.textContent = text;
  }

  function updateExport(): void {
    exportBtn.disabled = exporting || bounds === null;
  }

  function draw(): void {
    if (destroyed || viewW <= 0 || viewH <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    plotRect = drawPlot(ctx, viewW, viewH, {
      xs,
      ys,
      bounds,
      xLabel: spectrum.xLabel,
      yLabel: spectrum.yLabel,
      mode,
      palette,
      hover,
      title: label,
    });
  }

  function resize(): void {
    if (destroyed) return;
    const box = viewport.getBoundingClientRect();
    const w = Math.floor(box.width);
    const h = Math.floor(box.height);
    if (w <= 0 || h <= 0) return;
    viewW = w;
    viewH = h;
    dpr = Math.max(1, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(w * dpr));
    const bh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    palette = readPlotPalette(root);
    draw();
  }

  function resetView(): void {
    if (initialBounds !== null) bounds = { ...initialBounds };
    hover = null;
    updateReadout();
    draw();
  }

  function clearHover(): void {
    if (hover === null) return;
    hover = null;
    updateReadout();
    draw();
  }

  function eventPos(event: { clientX: number; clientY: number }): { px: number; py: number } {
    const box = canvas.getBoundingClientRect();
    return { px: event.clientX - box.left, py: event.clientY - box.top };
  }

  async function exportCurrent(): Promise<void> {
    if (exporting || bounds === null) return;
    exporting = true;
    updateExport();
    try {
      await exportPlotPng({
        xs,
        ys,
        bounds,
        xLabel: spectrum.xLabel,
        yLabel: spectrum.yLabel,
        xName: spectrum.xLabel,
        yName: spectrum.yLabel,
        mode,
        label,
      });
    } catch (error) {
      console.error("Spectrum PNG export failed", error);
    } finally {
      exporting = false;
      if (!destroyed) updateExport();
    }
  }

  modeSelect.addEventListener("change", () => {
    mode = modeSelect.value === "scatter" ? "scatter" : "line";
    hover = null;
    updateReadout();
    draw();
  });
  resetBtn.addEventListener("click", resetView);
  exportBtn.addEventListener("click", () => void exportCurrent());

  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (bounds === null || initialBounds === null) return;
    const { px, py } = eventPos(event);
    const anchor = canvasToData(px, py, bounds, plotRect);
    const delta = Math.max(-300, Math.min(300, event.deltaY));
    bounds = zoomPlotBounds(bounds, 1.0015 ** -delta, anchor.x, anchor.y, initialBounds);
    hover = null;
    updateReadout();
    draw();
  }, { passive: false });

  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || bounds === null) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    viewport.classList.add("is-dragging");
    if (typeof viewport.setPointerCapture === "function") {
      viewport.setPointerCapture(event.pointerId);
    }
    hover = null;
    updateReadout();
    draw();
  });

  function endDrag(event: PointerEvent): void {
    if (drag === null || event.pointerId !== drag.id) return;
    drag = null;
    viewport.classList.remove("is-dragging");
    const captured = typeof viewport.hasPointerCapture === "function" &&
      viewport.hasPointerCapture(event.pointerId);
    if (captured) viewport.releasePointerCapture(event.pointerId);
  }

  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("pointermove", (event) => {
    if (drag !== null && event.pointerId === drag.id) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (bounds !== null) {
        bounds = panPlotBounds(bounds, dx, dy, plotRect);
        draw();
      }
      return;
    }
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    if (bounds === null) return;
    const { px, py } = eventPos(event);
    const inside = px >= plotRect.x && px <= plotRect.x + plotRect.w &&
      py >= plotRect.y && py <= plotRect.y + plotRect.h;
    if (!inside) {
      clearHover();
      return;
    }
    const radius = Math.hypot(plotRect.w, plotRect.h);
    const hit = findNearestPoint(xs, ys, bounds, plotRect, px, py, radius);
    if (hit === null) {
      clearHover();
      return;
    }
    if (hover !== null && hover.index === hit.index &&
        hover.px === hit.px && hover.py === hit.py) return;
    hover = hit;
    updateReadout();
    draw();
  });
  viewport.addEventListener("pointerleave", () => {
    if (drag === null) clearHover();
  });
  viewport.addEventListener("dblclick", resetView);

  let resizeObserver: ResizeObserver | null = null;
  let themeObserver: MutationObserver | null = null;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(viewport);
  }
  if (typeof MutationObserver === "function") {
    themeObserver = new MutationObserver(() => {
      if (destroyed || !root.isConnected) return;
      palette = readPlotPalette(root);
      draw();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    resizeObserver?.disconnect();
    themeObserver?.disconnect();
    resizeObserver = null;
    themeObserver = null;
    drag = null;
  }

  resize();
  updateReadout();
  updateExport();
  return { destroy };
}
