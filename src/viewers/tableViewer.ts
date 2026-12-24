import type { CellValue, TableDataSource, TableSchema } from "../core/tableTypes";
import { computeVisibleRange, RowBlockCache, scrollTopForRow } from "../utils/virtualTableModel";
import { countPlottableColumns } from "../utils/tableFormat";
import { renderPlotView } from "./plotViewer";
import {
  cellToClipboardText, columnWidth, CsvExportAction, dataRow, EXPORT_MAX_ROWS,
  headerCell, indexWidth, placeholderRow, StatusLine, writeClipboard,
} from "./tableExport";

const ROW_HEIGHT = 28;
const OVERSCAN = 8;
const FEEDBACK_MS = 1100;
type ViewMode = "table" | "plot";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, className: string): HTMLButtonElement {
  const node = element("button", className, text); node.type = "button"; return node;
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
const isAbort = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

/** Virtualized table with cell copy, capped CSV export, and Table/Plot modes. */
export function renderTableView(
  container: HTMLElement, schema: TableSchema, source: TableDataSource,
): () => void {
  container.textContent = "";
  const rowCount = schema.rowCount;
  const columnCount = schema.columns.length;
  const cache = new RowBlockCache((start, count) => source.getPage(start, count), rowCount);
  const listeners = new AbortController();
  const { signal } = listeners;
  const cellValues = new WeakMap<HTMLElement, CellValue>();
  const pendingBlocks = new Set<number>();
  let disposed = false;
  let mode: ViewMode = "table";
  let plotMounted = false;
  let frame = 0;
  let savedTop = 0;
  let savedLeft = 0;
  let copySeq = 0;
  let exportAction: CsvExportAction | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let detachObserver: MutationObserver | null = null;

  const root = element("div", "table-viewer");
  const toolbar = element("div", "table-toolbar");
  const modeGroup = element("div", "table-mode-group");
  modeGroup.setAttribute("role", "group"); modeGroup.setAttribute("aria-label", "View mode");
  const tableBtn = button("Table", "table-mode-btn");
  const plotBtn = button("Plot", "table-mode-btn");
  const plottableCount = countPlottableColumns(schema);
  const plotDisabled = rowCount === 0 || plottableCount < 2;
  plotBtn.disabled = plotDisabled;
  if (plotDisabled) {
    plotBtn.title = rowCount === 0 ? "Plot is unavailable for a table with 0 rows."
      : `Plot needs at least two plottable numeric columns (found ${plottableCount}).`;
  }
  modeGroup.append(tableBtn, plotBtn);
  const summary = element("span", "table-summary", `${rowCount.toLocaleString()} rows × ${columnCount} cols`);
  const tableOnly = element("div", "table-nav");
  const rangeText = element("span", "table-range", rowCount === 0 ? "Rows 0 of 0" : "Rows …");
  const gotoInput = element("input", "table-goto");
  gotoInput.type = "number"; gotoInput.min = "1"; gotoInput.max = String(Math.max(1, rowCount)); gotoInput.step = "1";
  gotoInput.placeholder = "Go to row"; gotoInput.setAttribute("aria-label", "Go to row"); gotoInput.disabled = rowCount === 0;
  tableOnly.append(rangeText, gotoInput);
  const exportBtn = button(rowCount > EXPORT_MAX_ROWS ? "Export CSV (first 100,000)" : "Export CSV", "table-action");
  if (rowCount > EXPORT_MAX_ROWS) exportBtn.title = `Exports the first ${EXPORT_MAX_ROWS.toLocaleString()} of ${rowCount.toLocaleString()} rows.`;
  const cancelBtn = button("Cancel", "table-action");
  const status = element("span", "table-status");
  status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  toolbar.append(modeGroup, summary, tableOnly, exportBtn, cancelBtn, status);

  const indexColWidth = indexWidth(rowCount);
  const colWidths = schema.columns.map(columnWidth);
  const tableWidth = indexColWidth + colWidths.reduce((sum, width) => sum + width, 0);
  root.style.setProperty("--table-row-h", `${ROW_HEIGHT}px`);
  root.style.setProperty("--table-columns", `${indexColWidth}px${colWidths.map((w) => ` ${w}px`).join("")}`);

  const body = element("div", "table-body");
  body.setAttribute("role", "table"); body.setAttribute("aria-rowcount", String(rowCount));
  const headWrap = element("div", "table-head-wrap");
  const head = element("div", "table-head");
  headWrap.setAttribute("role", "rowgroup"); head.setAttribute("role", "row");
  const indexHead = element("div", "vcell vhead-cell vcell-index cell-num", "#");
  indexHead.setAttribute("role", "columnheader"); indexHead.setAttribute("aria-label", "Row number");
  head.appendChild(indexHead);
  for (const column of schema.columns) head.appendChild(headerCell(column));
  headWrap.appendChild(head);
  const scroll = element("div", "table-scroll");
  const stage = element("div", "table-stage");
  const layer = element("div", "table-rows-layer");
  layer.setAttribute("role", "rowgroup"); stage.appendChild(layer); scroll.appendChild(stage);
  const plotSlot = element("div", "table-plot-slot"); plotSlot.hidden = true;
  const emptyNotice = element("p", "table-placeholder", "This table has 0 rows.");
  emptyNotice.hidden = true;
  body.append(headWrap, scroll, plotSlot, emptyNotice);
  root.append(toolbar, body);
  container.appendChild(root);

  const statusLine = new StatusLine(status);
  const active = (): boolean => {
    if (disposed) return false;
    if (!root.isConnected) { dispose(); return false; }
    return true;
  };

  exportAction = new CsvExportAction({
    source, headers: schema.columns.map((column) => column.name), rowCount,
    exportButton: exportBtn, cancelButton: cancelBtn, status: statusLine,
    signal, label: source.label, isActive: active,
  });

  function copyCell(cell: HTMLElement): void {
    const seq = ++copySeq;
    void writeClipboard(cellToClipboardText(cellValues.get(cell) ?? null)).then(() => {
      if (active() && seq === copySeq) statusLine.set("Copied", false, FEEDBACK_MS);
    }, (error: unknown) => {
      if (active() && seq === copySeq) statusLine.set(`Copy failed: ${messageOf(error)}`, true, FEEDBACK_MS * 2);
    });
  }

  function cellFromEvent(event: Event): HTMLElement | null {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const cell = target.closest<HTMLElement>('.vcell[role="gridcell"]');
    return cell !== null && cellValues.has(cell) ? cell : null;
  }

  function syncWidth(): void {
    const viewportWidth = scroll.clientWidth;
    if (viewportWidth <= 0) return;
    headWrap.style.width = `${viewportWidth + 2}px`; // 1px header border each side
    const width = `${Math.max(tableWidth, viewportWidth)}px`;
    head.style.width = width; stage.style.width = width;
  }

  function requestBlock(blockIndex: number): void {
    if (pendingBlocks.has(blockIndex)) return;
    pendingBlocks.add(blockIndex);
    const generation = cache.generation;
    void cache.getBlock(blockIndex).then(() => {
      pendingBlocks.delete(blockIndex);
      if (!disposed && generation === cache.generation && active()) scheduleRender();
    }, (error: unknown) => {
      pendingBlocks.delete(blockIndex);
      if (disposed || generation !== cache.generation || isAbort(error) || !active()) return;
      statusLine.set(`Could not load rows: ${messageOf(error)}`, true);
    });
  }

  function renderViewport(): void {
    if (disposed || mode !== "table" || rowCount === 0) return;
    syncWidth();
    const viewportHeight = scroll.clientHeight;
    if (viewportHeight <= 0) return;
    const top = scroll.scrollTop;
    const range = computeVisibleRange(top, viewportHeight, rowCount, ROW_HEIGHT, OVERSCAN);
    const visible = computeVisibleRange(top, viewportHeight, rowCount, ROW_HEIGHT, 0);
    rangeText.textContent = visible.endRow > visible.startRow
      ? `Rows ${(visible.startRow + 1).toLocaleString()}–${visible.endRow.toLocaleString()} of ${rowCount.toLocaleString()}`
      : `Rows 0 of ${rowCount.toLocaleString()}`;
    stage.style.height = `${range.spacerHeight}px`;
    layer.style.transform = `translateY(${range.rowOffsetPx}px)`;
    const fragment = document.createDocumentFragment();
    const missing = new Set<number>();
    for (let row = range.startRow; row < range.endRow; row++) {
      const blockIndex = Math.floor(row / cache.blockSize);
      const page = cache.peek(blockIndex);
      if (page === undefined) {
        missing.add(blockIndex); fragment.appendChild(placeholderRow(columnCount));
      } else {
        fragment.appendChild(dataRow(schema, row, page.rows[row - page.startRow] ?? [], cellValues));
      }
    }
    layer.replaceChildren(fragment);
    syncWidth();
    for (const blockIndex of missing) requestBlock(blockIndex);
  }

  function scheduleRender(): void {
    if (disposed || frame !== 0) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (active()) renderViewport();
    });
  }

  function setMode(next: ViewMode): void {
    if (next === "plot" && plotDisabled) return;
    if (mode === "table" && next === "plot" && rowCount > 0) {
      savedTop = scroll.scrollTop; savedLeft = scroll.scrollLeft;
    }
    mode = next;
    tableBtn.classList.toggle("is-active", mode === "table"); plotBtn.classList.toggle("is-active", mode === "plot");
    tableBtn.setAttribute("aria-pressed", String(mode === "table")); plotBtn.setAttribute("aria-pressed", String(mode === "plot"));
    tableOnly.hidden = mode !== "table";
    headWrap.hidden = scroll.hidden = mode !== "table" || rowCount === 0;
    emptyNotice.hidden = !(mode === "table" && rowCount === 0);
    plotSlot.hidden = mode !== "plot";
    if (mode === "plot") {
      if (!plotMounted) { plotMounted = true; renderPlotView(plotSlot, schema, source); }
      return;
    }
    if (rowCount > 0) {
      scroll.scrollTop = savedTop; scroll.scrollLeft = savedLeft; headWrap.scrollLeft = savedLeft;
      syncWidth(); renderViewport();
    }
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true; copySeq++; pendingBlocks.clear(); cache.dispose();
    exportAction?.dispose(); exportAction = null; statusLine.dispose();
    listeners.abort(); resizeObserver?.disconnect(); detachObserver?.disconnect();
    resizeObserver = detachObserver = null;
    if (frame !== 0) { window.cancelAnimationFrame(frame); frame = 0; }
    root.remove();
  }

  tableBtn.addEventListener("click", () => setMode("table"), { signal });
  plotBtn.addEventListener("click", () => setMode("plot"), { signal });
  gotoInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || rowCount === 0) return;
    if (gotoInput.value.trim() === "") return;
    const value = Number(gotoInput.value);
    if (!Number.isFinite(value)) return;
    event.preventDefault();
    const row = Math.min(rowCount, Math.max(1, Math.floor(value)));
    scroll.scrollTop = scrollTopForRow(row - 1, rowCount, ROW_HEIGHT, scroll.clientHeight);
    scheduleRender();
  }, { signal });
  scroll.addEventListener("scroll", () => {
    if (mode !== "table") return;
    headWrap.scrollLeft = scroll.scrollLeft; scheduleRender();
  }, { passive: true, signal });
  layer.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const cell = cellFromEvent(event);
    if (cell === null) return;
    const selection = window.getSelection();
    if (selection !== null && !selection.isCollapsed && selection.toString() !== "" &&
        selection.anchorNode !== null && cell.contains(selection.anchorNode)) return;
    copyCell(cell);
  }, { signal });
  layer.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const cell = cellFromEvent(event);
    if (cell === null) return;
    event.preventDefault(); copyCell(cell);
  }, { signal });
  window.addEventListener("resize", () => {
    if (mode !== "table" || rowCount === 0) return;
    syncWidth(); scheduleRender();
  }, { signal });

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (!active() || mode !== "table" || rowCount === 0) return;
      syncWidth(); scheduleRender();
    });
    resizeObserver.observe(scroll);
  }
  if (typeof MutationObserver === "function") {
    detachObserver = new MutationObserver(() => { if (!root.isConnected) dispose(); });
    detachObserver.observe(container, { childList: true });
  }
  setMode("table");
  return dispose;
}
