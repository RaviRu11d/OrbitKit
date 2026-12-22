import type { TableColumnMeta, TableDataSource, TableSchema } from "../core/tableTypes";
import { formatCellValue } from "../utils/tableFormat";
import {
  canvasToData, computePlotBounds, computeRenderStride, findNearestPoint, panPlotBounds,
  zoomPlotBounds, type HoverHit, type PlotBounds, type PlotRect,
} from "../utils/plotMath";
import {
  computePlotRect, drawPlot, exportPlotPng, readPlotPalette,
  type PlotMode, type PlotPalette,
} from "./plotRenderer";
const EMPTY = new Float64Array(0);
const IDLE_READOUT = "X —  Y —";
type DragState = { id: number; x: number; y: number };
const columnLabel = (c: TableColumnMeta): string => c.unit !== "" ? `${c.name} (${c.unit})` : c.name;
const axisLabel = (c: TableColumnMeta): string => c.unit !== "" ? `${c.name} [${c.unit}]` : c.name;
function countFinitePairs(xs: ArrayLike<number>, ys: ArrayLike<number>): number {
  const count = Math.min(xs.length, ys.length);
  let finite = 0;
  for (let i = 0; i < count; i += 1) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) finite += 1;
  }
  return finite;
}
function makeSelect(
  labelText: string, options: ReadonlyArray<readonly [string, string]>,
  onChange: (value: string) => void,
): { label: HTMLLabelElement; select: HTMLSelectElement } {
  const label = document.createElement("label");
  label.className = "plot-control";
  const span = document.createElement("span");
  span.textContent = labelText;
  const select = document.createElement("select");
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = value; option.textContent = text; select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(select.value));
  label.append(span, select);
  return { label, select };
}
function makeButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button"; button.className = "plot-btn"; button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}
/** Render the interactive Canvas 2D plot viewer for a table. */
export function renderPlotView(
  container: HTMLElement, schema: TableSchema, source: TableDataSource,
): void {
  container.textContent = "";
  const columns = schema.columns.filter((column) => column.plottable);
  if (columns.length < 2) {
    const notice = document.createElement("p");
    notice.className = "table-placeholder";
    notice.textContent = "Plot needs at least two plottable numeric columns.";
    container.appendChild(notice);
    return;
  }
  const root = document.createElement("div");
  root.className = "plot-viewer";
  let xCol = columns[0], yCol = columns[1];
  let mode: PlotMode = "scatter";
  let xs: Float64Array | null = null, ys: Float64Array | null = null;
  let bounds: PlotBounds | null = null, initialBounds: PlotBounds | null = null;
  let finitePairs = 0, stride = 1, requestSeq = 0, viewW = 0, viewH = 0, dpr = 1;
  let hover: HoverHit | null = null, drag: DragState | null = null;
  let loading = false, exporting = false;
  let palette: PlotPalette = readPlotPalette(document.documentElement);
  let plotRect: PlotRect = computePlotRect(0, 0);
  const cache = new Map<number, Float64Array>();
  const toolbar = document.createElement("div");
  toolbar.className = "plot-toolbar";
  const columnOptions = columns.map((c) => [String(c.index), columnLabel(c)] as const);
  const xPick = makeSelect("X", columnOptions, (value) => onColumnChange("x", value));
  const yPick = makeSelect("Y", columnOptions, (value) => onColumnChange("y", value));
  xPick.select.value = String(xCol.index); yPick.select.value = String(yCol.index);
  const modePick = makeSelect("Mode", [["scatter", "Scatter"], ["line", "Line"]], (value) => {
    mode = value === "line" ? "line" : "scatter";
    hover = null; updateReadout(); draw();
  });
  const resetBtn = makeButton("Reset", resetView);
  const exportBtn = makeButton("Export PNG", () => void exportCurrent());
  exportBtn.disabled = true;
  const status = document.createElement("span");
  status.className = "plot-status";
  toolbar.append(xPick.label, yPick.label, modePick.label, resetBtn, exportBtn, status);
  const viewport = document.createElement("div"); viewport.className = "plot-viewport";
  const canvas = document.createElement("canvas"); canvas.className = "plot-canvas";
  const overlay = document.createElement("div");
  overlay.className = "plot-overlay"; overlay.hidden = true;
  viewport.append(canvas, overlay);
  const readout = document.createElement("div");
  readout.className = "plot-readout"; readout.textContent = IDLE_READOUT;
  root.append(toolbar, viewport, readout);
  container.appendChild(root);
  let resizeObserver: ResizeObserver | null = null;
  let themeObserver: MutationObserver | null = null;
  function cleanupObservers(): void {
    resizeObserver?.disconnect(); themeObserver?.disconnect();
    resizeObserver = null; themeObserver = null;
  }
  function attached(): boolean {
    if (root.isConnected) return true;
    cleanupObservers();
    return false;
  }
  function showOverlay(text: string, isError: boolean): void {
    overlay.textContent = text; overlay.hidden = false;
    overlay.classList.toggle("is-error", isError);
  }
  function hideOverlay(): void {
    overlay.hidden = true; overlay.textContent = ""; overlay.classList.remove("is-error");
  }
  function updateReadout(): void {
    const text = hover === null ? IDLE_READOUT
      : `X ${formatCellValue(hover.x)}  Y ${formatCellValue(hover.y)}  (row #${hover.index + 1})`;
    if (readout.textContent !== text) readout.textContent = text;
  }
  function updateControls(): void {
    exportBtn.disabled = exporting || loading || finitePairs === 0 || xs === null || ys === null;
    if (loading) status.textContent = "Loading columns…";
    else if (finitePairs === 0) status.textContent = "0 finite pairs";
    else status.textContent = `${finitePairs.toLocaleString()} finite pairs${stride > 1 ? ` · showing 1/${stride}` : ""}`;
  }
  function draw(): void {
    if (viewW <= 0 || viewH <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    plotRect = drawPlot(ctx, viewW, viewH, {
      xs: xs ?? EMPTY, ys: ys ?? EMPTY, bounds,
      xLabel: axisLabel(xCol), yLabel: axisLabel(yCol), mode, palette, hover,
    });
  }
  function resize(): void {
    const box = viewport.getBoundingClientRect();
    const w = Math.floor(box.width), h = Math.floor(box.height);
    if (w <= 0 || h <= 0) return;
    viewW = w; viewH = h;
    dpr = Math.max(1, window.devicePixelRatio || 1);
    const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    palette = readPlotPalette(root); draw();
  }
  function getColumn(index: number): Promise<Float64Array> {
    const cached = cache.get(index);
    if (cached !== undefined) return Promise.resolve(cached);
    return source.getColumn(index).then((values) => { cache.set(index, values); return values; });
  }
  function loadColumns(): void {
    const seq = ++requestSeq;
    loading = true; hover = null;
    xs = null; ys = null; bounds = null; initialBounds = null;
    finitePairs = 0; stride = 1;
    updateReadout(); updateControls();
    showOverlay("Loading columns…", false);
    draw();
    Promise.all([getColumn(xCol.index), getColumn(yCol.index)]).then(
      ([xValues, yValues]) => {
        if (seq !== requestSeq) return;
        if (!attached()) { loading = false; return; }
        xs = xValues; ys = yValues;
        bounds = computePlotBounds(xValues, yValues);
        initialBounds = bounds === null ? null : { ...bounds };
        finitePairs = countFinitePairs(xValues, yValues);
        stride = computeRenderStride(Math.min(xValues.length, yValues.length));
        loading = false; hideOverlay(); updateControls(); draw();
      },
      (error: unknown) => {
        if (seq !== requestSeq) return;
        if (!attached()) { loading = false; return; }
        loading = false;
        const message = error instanceof Error ? error.message : String(error);
        if (message === "superseded") { hideOverlay(); updateControls(); return; }
        showOverlay(`Could not load columns: ${message}`, true);
        updateControls();
      },
    );
  }
  function onColumnChange(axis: "x" | "y", value: string): void {
    const next = columns.find((column) => column.index === Number(value));
    if (next === undefined) return;
    if (axis === "x") { if (next.index === xCol.index) return; xCol = next; }
    else { if (next.index === yCol.index) return; yCol = next; }
    loadColumns();
  }
  function resetView(): void {
    if (initialBounds !== null) bounds = { ...initialBounds };
    hover = null; updateReadout(); draw();
  }
  function eventPos(event: { clientX: number; clientY: number }): { px: number; py: number } {
    const box = canvas.getBoundingClientRect();
    return { px: event.clientX - box.left, py: event.clientY - box.top };
  }
  async function exportCurrent(): Promise<void> {
    if (exporting || loading || bounds === null || xs === null || ys === null || finitePairs === 0) return;
    exporting = true; updateControls();
    try {
      await exportPlotPng({
        xs, ys, bounds, xLabel: axisLabel(xCol), yLabel: axisLabel(yCol),
        xName: xCol.name, yName: yCol.name, mode, label: source.label,
      });
      if (attached()) hideOverlay();
    } catch (error) {
      if (attached()) {
        const message = error instanceof Error ? error.message : String(error);
        showOverlay(`PNG export failed: ${message}`, true);
      }
    } finally {
      exporting = false;
      if (attached()) updateControls();
    }
  }
  viewport.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (bounds === null || initialBounds === null || xs === null || ys === null) return;
    const { px, py } = eventPos(event);
    const anchor = canvasToData(px, py, bounds, plotRect);
    const delta = Math.max(-300, Math.min(300, event.deltaY));
    bounds = zoomPlotBounds(bounds, 1.0015 ** -delta, anchor.x, anchor.y, initialBounds);
    hover = null; updateReadout(); draw();
  }, { passive: false });
  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || bounds === null) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    viewport.classList.add("is-dragging");
    if (typeof viewport.setPointerCapture === "function") viewport.setPointerCapture(event.pointerId);
    hover = null; updateReadout(); draw();
  });
  function endDrag(event: PointerEvent): void {
    if (drag === null || event.pointerId !== drag.id) return;
    drag = null; viewport.classList.remove("is-dragging");
    const captured = typeof viewport.hasPointerCapture === "function" && viewport.hasPointerCapture(event.pointerId);
    if (captured) viewport.releasePointerCapture(event.pointerId);
  }
  viewport.addEventListener("pointerup", endDrag);
  viewport.addEventListener("pointercancel", endDrag);
  function clearHover(): void {
    if (hover === null) return;
    hover = null; updateReadout(); draw();
  }
  viewport.addEventListener("pointermove", (event) => {
    if (drag !== null && event.pointerId === drag.id) {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag.x = event.clientX; drag.y = event.clientY;
      if (bounds !== null) { bounds = panPlotBounds(bounds, dx, dy, plotRect); draw(); }
      return;
    }
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    if (bounds === null || xs === null || ys === null) return;
    const { px, py } = eventPos(event);
    const inside = px >= plotRect.x && px <= plotRect.x + plotRect.w &&
      py >= plotRect.y && py <= plotRect.y + plotRect.h;
    if (!inside) { clearHover(); return; }
    const hit = findNearestPoint(xs, ys, bounds, plotRect, px, py);
    if (hit === null) { clearHover(); return; }
    if (hover !== null && hover.index === hit.index && hover.px === hit.px && hover.py === hit.py) return;
    hover = hit; updateReadout(); draw();
  });
  viewport.addEventListener("pointerleave", () => { if (drag === null) clearHover(); });
  viewport.addEventListener("dblclick", resetView);
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => { if (attached()) resize(); });
    resizeObserver.observe(viewport);
  }
  if (typeof MutationObserver === "function") {
    themeObserver = new MutationObserver(() => {
      if (!attached()) return;
      palette = readPlotPalette(root); draw();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  resize();
  updateControls();
  loadColumns();
}
