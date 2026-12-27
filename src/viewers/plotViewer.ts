import type { TableColumnMeta, TableDataSource, TableSchema } from "../core/tableTypes";
import { formatCellValue } from "../utils/tableFormat";
import { computePlotRect, type HoverHit, type PlotRect } from "../utils/plotMath";
import { canvasToDataScaled, findNearestPointScaled, panPlotBoundsScaled, zoomPlotBoundsScaled } from "../utils/plotViewport";
import type { AxisScale } from "../utils/plotScale";
import { drawPlot, readPlotPalette, type PlotMode, type PlotPalette } from "./plotRenderer";
import { buildPlotExportFilename, exportPlotPng, exportPlotSvg } from "./plotExport";
import { createPlotToolbar } from "./plotToolbar";
import { PlotDataController } from "./plotData";
import { createPlotTooltip } from "./plotTooltip";
const EMPTY = new Float64Array(0), IDLE_READOUT = "X —  Y —";
type DragState = { id: number; x: number; y: number };
const columnLabel = (c: TableColumnMeta): string => c.unit !== "" ? `${c.name} (${c.unit})` : c.name;
const axisLabel = (c: TableColumnMeta): string => c.unit !== "" ? `${c.name} [${c.unit}]` : c.name;
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
/** Render the interactive Canvas 2D plot viewer for a table. */
export function renderPlotView(container: HTMLElement, schema: TableSchema, source: TableDataSource): void {
  container.textContent = "";
  const columns = schema.columns.filter((column) => column.plottable);
  if (columns.length < 2) {
    const notice = document.createElement("p");
    notice.className = "table-placeholder"; notice.textContent = "Plot needs at least two plottable numeric columns.";
    container.appendChild(notice); return;
  }
  let xCol = columns[0], yCol = columns[1];
  let mode: PlotMode = "scatter", xScale: AxisScale = "linear", yScale: AxisScale = "linear";
  let errCol: TableColumnMeta | null = null, binCount = 20;
  let exporting = false, exportError: string | null = null;
  let hover: HoverHit | null = null, hoverBin = -1, drag: DragState | null = null;
  let viewW = 0, viewH = 0, dpr = 1;
  let palette: PlotPalette = readPlotPalette(document.documentElement);
  let plotRect: PlotRect = computePlotRect(0, 0);
  const root = document.createElement("div"), viewport = document.createElement("div");
  const canvas = document.createElement("canvas"), overlay = document.createElement("div"), readout = document.createElement("div");
  root.className = "plot-viewer"; viewport.className = "plot-viewport"; canvas.className = "plot-canvas";
  overlay.className = "plot-overlay"; overlay.hidden = true;
  readout.className = "plot-readout"; readout.textContent = IDLE_READOUT;
  viewport.append(canvas, overlay);
  const tooltip = createPlotTooltip(viewport);
  const toolbar = createPlotToolbar({
    columns, onX: onXChange, onY: onYChange, onMode: onModeChange, onErr: onErrChange,
    onXScale: onXScale, onYScale: onYScale, onBins: onBins,
    onReset: resetView, onExportPng: () => void exportCurrentPng(), onExportSvg: exportCurrentSvg,
  }, {
    xIndex: xCol.index, yIndex: yCol.index, mode, errIndex: null, xScale, yScale, binCount,
    loading: false, errLoading: false, exporting: false, canExport: false, canReset: false,
    status: "", statusIsError: false,
  });
  root.append(toolbar.element, viewport, readout); container.appendChild(root);
  const data = new PlotDataController(source, {
    onChange: handleDataChange, onErrColumnFailed: () => { errCol = null; syncConfig(); },
  });
  let resizeObserver: ResizeObserver | null = null, themeObserver: MutationObserver | null = null;
  const findColumn = (index: number): TableColumnMeta | undefined => columns.find((c) => c.index === index);
  function cleanupObservers(): void { resizeObserver?.disconnect(); themeObserver?.disconnect(); resizeObserver = null; themeObserver = null; }
  function attached(): boolean {
    if (root.isConnected) return true;
    cleanupObservers(); return false;
  }
  function syncConfig(): void { data.setConfig({ xCol, yCol, mode, xScale, yScale, errCol, binCount }); }
  function clearTransientError(): void { exportError = null; data.setStatusError(null); }
  function showOverlay(text: string, isError: boolean): void { overlay.textContent = text; overlay.hidden = false; overlay.classList.toggle("is-error", isError); }
  function hideOverlay(): void { overlay.hidden = true; overlay.textContent = ""; overlay.classList.remove("is-error"); }
  function syncOverlay(): void {
    const s = data.state;
    if (s.loading) showOverlay("Loading columns…", false);
    else if (s.loadError !== null) showOverlay(s.loadError, true);
    else if (exportError !== null) showOverlay(exportError, true);
    else hideOverlay();
  }
  function updateReadout(): void {
    let text = IDLE_READOUT;
    if (mode === "histogram") {
      const bin = hoverBin >= 0 ? data.state.bins[hoverBin] : undefined;
      if (bin !== undefined) text = `[${formatCellValue(bin.start)}, ${formatCellValue(bin.end)})  Count ${bin.count.toLocaleString()}`;
    } else if (hover !== null) text = `X ${formatCellValue(hover.x)}  Y ${formatCellValue(hover.y)}  (row #${hover.index + 1})`;
    if (readout.textContent !== text) readout.textContent = text;
  }
  function tooltipText(): string {
    if (mode === "histogram") {
      const bin = hoverBin >= 0 ? data.state.bins[hoverBin] : undefined;
      return bin === undefined ? "" : `[${formatCellValue(bin.start)}, ${formatCellValue(bin.end)})\nCount: ${bin.count.toLocaleString()}`;
    }
    if (hover === null) return "";
    return `${axisLabel(xCol)}: ${formatCellValue(hover.x)}\n${axisLabel(yCol)}: ${formatCellValue(hover.y)}\nRow #${hover.index + 1}`;
  }
  function emptyMessage(): string {
    const s = data.state;
    if (mode === "histogram") return "No finite values in selected column.";
    return s.skippedLog > 0 && s.finiteCount === 0 ? "No positive values remain for log scale."
      : "No finite data points in selected columns.";
  }
  function updateControls(): void {
    const s = data.state;
    let status = "", statusIsError = false;
    if (s.statusError !== null) { status = s.statusError; statusIsError = true; }
    else if (s.loading) status = "Loading columns…";
    else if (s.errLoading) status = "Loading error column…";
    else if (mode === "histogram") {
      status = s.finiteCount === 0 ? "0 finite values"
        : `${s.finiteCount.toLocaleString()} finite values · ${s.bins.length} bin${s.bins.length === 1 ? "" : "s"}`;
    } else {
      const base = `${s.finiteCount.toLocaleString()} finite pairs${s.stride > 1 ? ` · showing 1/${s.stride}` : ""}`;
      if (s.skippedLog > 0) {
        status = s.finiteCount === 0 ? `No positive values remain for log scale · skipped ${s.skippedLog}`
          : `${base} · Skipped ${s.skippedLog} non-positive value${s.skippedLog === 1 ? "" : "s"} for log scale`;
      } else status = s.finiteCount === 0 ? "0 finite pairs" : base;
    }
    toolbar.update({
      xIndex: xCol.index, yIndex: yCol.index, mode, errIndex: errCol?.index ?? null, xScale, yScale, binCount,
      loading: s.loading, errLoading: s.errLoading, exporting,
      canExport: !s.loading && !s.errLoading && !exporting && s.bounds !== null,
      canReset: !s.loading && !s.errLoading && s.bounds !== null && s.initialBounds !== null,
      status, statusIsError,
    });
  }
  function draw(): void {
    if (viewW <= 0 || viewH <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const s = data.state, histogram = mode === "histogram";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    plotRect = drawPlot(ctx, viewW, viewH, {
      xs: s.xs ?? EMPTY, ys: s.ys ?? EMPTY, bounds: s.bounds,
      xLabel: histogram ? columnLabel(xCol) : axisLabel(xCol), yLabel: histogram ? "Count" : axisLabel(yCol),
      mode, palette, hover: histogram ? null : hover, hoverBin: histogram ? hoverBin : undefined,
      xScale, yScale, errs: histogram ? null : s.errs, bins: s.bins, emptyMessage: emptyMessage(),
    });
  }
  function resize(): void {
    const box = viewport.getBoundingClientRect(), w = Math.floor(box.width), h = Math.floor(box.height);
    if (w <= 0 || h <= 0) return;
    viewW = w; viewH = h; dpr = Math.max(1, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    palette = readPlotPalette(root); draw();
  }
  function handleDataChange(): void {
    if (!attached()) return;
    tooltip.hide(); hover = null; hoverBin = -1; updateReadout();
    syncOverlay(); updateControls(); draw();
  }
  function onXChange(index: number): void {
    const next = findColumn(index);
    if (next === undefined || next.index === xCol.index) return;
    xCol = next; xScale = "linear"; clearTransientError(); syncConfig(); data.load();
  }
  function onYChange(index: number): void {
    const next = findColumn(index);
    if (next === undefined || next.index === yCol.index) return;
    yCol = next; yScale = "linear"; clearTransientError(); syncConfig(); data.load();
  }
  function onModeChange(next: PlotMode): void {
    if (next === mode) return;
    const wasHistogram = mode === "histogram";
    mode = next; drag = null; viewport.classList.remove("is-dragging");
    tooltip.hide(); hover = null; hoverBin = -1; updateReadout();
    if (mode === "histogram") xScale = "linear";
    clearTransientError(); syncConfig();
    if (mode === "histogram" || wasHistogram || data.state.xs === null || data.state.ys === null) data.load();
    else data.refresh();
  }
  function onErrChange(index: number | null): void {
    const next = index === null ? null : findColumn(index) ?? null;
    if ((next?.index ?? null) === (errCol?.index ?? null)) return;
    errCol = next; clearTransientError(); syncConfig();
    if (mode === "histogram" || next === null) { data.clearErrorLoad(); data.refresh(); return; }
    if (data.state.loading || data.state.xs === null || data.state.ys === null) {
      data.clearErrorLoad(); updateControls(); return;
    }
    data.loadErrors();
  }
  function onXScale(next: AxisScale): void {
    if (mode === "histogram" || next === xScale) return;
    xScale = next; clearTransientError(); syncConfig(); data.refresh();
  }
  function onYScale(next: AxisScale): void {
    if (next === yScale) return;
    yScale = next; clearTransientError(); syncConfig(); data.refresh();
  }
  function onBins(count: number): void {
    if (count === binCount) return;
    binCount = count; exportError = null; syncConfig();
    if (mode === "histogram" && !data.state.loading) data.refresh(); else updateControls();
  }
  function resetView(): void {
    if (data.state.initialBounds === null) return;
    data.state.bounds = { ...data.state.initialBounds };
    tooltip.hide(); hover = null; hoverBin = -1; updateReadout(); draw();
  }
  function eventPos(event: { clientX: number; clientY: number }): { px: number; py: number } {
    const box = canvas.getBoundingClientRect();
    return { px: event.clientX - box.left, py: event.clientY - box.top };
  }
  function exportLabels(): { histogram: boolean; xLabel: string; yLabel: string; yName: string } {
    const histogram = mode === "histogram";
    return { histogram, xLabel: histogram ? columnLabel(xCol) : axisLabel(xCol),
      yLabel: histogram ? "Count" : axisLabel(yCol), yName: histogram ? "histogram" : yCol.name };
  }
  async function exportCurrentPng(): Promise<void> {
    const s = data.state;
    if (exporting || s.loading || s.errLoading || s.bounds === null) return;
    exporting = true; exportError = null; syncOverlay(); updateControls();
    const { histogram, xLabel, yLabel, yName } = exportLabels();
    try {
      await exportPlotPng({
        xs: s.xs ?? EMPTY, ys: s.ys ?? EMPTY, bounds: s.bounds, xLabel, yLabel,
        mode, xScale, yScale, errs: histogram ? null : s.errs, bins: s.bins,
        xName: xCol.name, yName, label: source.label,
      });
    } catch (error) { if (attached()) { exportError = `PNG export failed: ${messageOf(error)}`; syncOverlay(); } }
    finally { exporting = false; if (attached()) updateControls(); }
  }
  function exportCurrentSvg(): void {
    const s = data.state;
    if (exporting || s.loading || s.errLoading || s.bounds === null) return;
    exportError = null;
    const { histogram, xLabel, yLabel, yName } = exportLabels();
    const title = source.label !== undefined && source.label !== ""
      ? `${source.label} — ${histogram ? `${xLabel} histogram` : `${yLabel} vs ${xLabel}`}` : histogram ? `${xLabel} histogram` : `${yLabel} vs ${xLabel}`;
    try {
      exportPlotSvg({
        mode, bounds: s.bounds, xLabel, yLabel, xScale, yScale,
        xs: s.xs ?? EMPTY, ys: s.ys ?? EMPTY, errs: histogram ? null : s.errs, bins: s.bins, title,
      }, buildPlotExportFilename(source.label, xCol.name, yName, "svg"));
    } catch (error) { exportError = `SVG export failed: ${messageOf(error)}`; }
    if (attached()) { syncOverlay(); updateControls(); }
  }
  function clearHover(): void {
    tooltip.hide();
    if (hover === null && hoverBin < 0) return;
    const redraw = hover !== null || hoverBin >= 0;
    hover = null; hoverBin = -1; updateReadout(); if (redraw) draw();
  }
  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    const s = data.state; if (s.bounds === null || s.initialBounds === null) return;
    const { px, py } = eventPos(event), anchor = canvasToDataScaled(px, py, s.bounds, plotRect, xScale, yScale);
    const delta = Math.max(-300, Math.min(300, event.deltaY));
    s.bounds = zoomPlotBoundsScaled(s.bounds, 1.0015 ** -delta, anchor.x, anchor.y, s.initialBounds, xScale, yScale);
    tooltip.hide(); hover = null; hoverBin = -1; updateReadout(); draw();
  }, { passive: false });
  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || data.state.bounds === null) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    viewport.classList.add("is-dragging");
    if (typeof viewport.setPointerCapture === "function") viewport.setPointerCapture(event.pointerId);
    tooltip.hide(); hover = null; hoverBin = -1; updateReadout(); draw();
  });
  function endDrag(event: PointerEvent): void {
    if (drag === null || event.pointerId !== drag.id) return;
    drag = null; viewport.classList.remove("is-dragging");
    if (typeof viewport.hasPointerCapture === "function" && viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
  }
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  viewport.addEventListener("pointermove", (event) => {
    const s = data.state;
    if (drag !== null && event.pointerId === drag.id) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag.x = event.clientX; drag.y = event.clientY; tooltip.hide();
      if (s.bounds !== null) { s.bounds = panPlotBoundsScaled(s.bounds, dx, dy, plotRect, xScale, yScale); draw(); }
      return;
    }
    if ((event.pointerType !== "mouse" && event.pointerType !== "pen") || s.bounds === null) return;
    const { px, py } = eventPos(event);
    const inside = px >= plotRect.x && px <= plotRect.x + plotRect.w && py >= plotRect.y && py <= plotRect.y + plotRect.h;
    if (!inside || s.bins.length === 0 && mode === "histogram") { clearHover(); return; }
    if (mode === "histogram") {
      const x = canvasToDataScaled(px, py, s.bounds, plotRect, xScale, yScale).x;
      const index = s.bins.findIndex((bin, i) => x >= bin.start && (x < bin.end || (i === s.bins.length - 1 && x <= bin.end)));
      if (index < 0) { clearHover(); return; }
      if (index !== hoverBin) { hoverBin = index; updateReadout(); draw(); }
      tooltip.show(tooltipText(), px, py);
      return;
    }
    if (s.xs === null || s.ys === null) return;
    const hit = findNearestPointScaled(s.xs, s.ys, s.bounds, plotRect, px, py, xScale, yScale);
    if (hit === null) { clearHover(); return; }
    const changed = hover === null || hover.index !== hit.index || hover.px !== hit.px || hover.py !== hit.py;
    hover = hit;
    if (changed) { updateReadout(); draw(); }
    tooltip.show(tooltipText(), px, py);
  });
  viewport.addEventListener("pointerleave", () => { if (drag === null) clearHover(); });
  viewport.addEventListener("dblclick", resetView);
  if (typeof ResizeObserver === "function") { resizeObserver = new ResizeObserver(() => { if (attached()) resize(); }); resizeObserver.observe(viewport); }
  if (typeof MutationObserver === "function") {
    themeObserver = new MutationObserver(() => {
      if (!attached()) return;
      palette = readPlotPalette(root); draw();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  resize(); syncConfig(); updateControls(); data.load();
}
