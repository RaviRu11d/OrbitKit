import type { CellValue, TableDataSource, TableSchema } from "../core/tableTypes";
import { computeVisibleRange, RowBlockCache, scrollTopForRow } from "../utils/virtualTableModel";
import { countPlottableColumns } from "../utils/tableFormat";
import { isQueryActive, MAX_QUERY_ROWS, nextSort, normalizeFilter, TableQueryView, type TableQuery } from "../utils/tableQueryModel";
import { createColumnStatsPopover } from "./columnStatsPopover";
import { createSortHeader, createTableQueryBar, type SortHeaderHandle } from "./tableQueryBar";
import { renderPlotView } from "./plotViewer";
import {
  cellToClipboardText, columnWidth, CsvExportAction, dataRow, EXPORT_MAX_ROWS, indexWidth, placeholderRow, StatusLine, writeClipboard,
} from "./tableExport";

const ROW_HEIGHT = 28, OVERSCAN = 8, FEEDBACK_MS = 1100;
type ViewMode = "table" | "plot";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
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

/** Virtualized table with sorting/filtering, column stats, copy, and capped CSV export. */
export function renderTableView(container: HTMLElement, schema: TableSchema, source: TableDataSource): () => void {
  container.textContent = "";
  const rawRowCount = schema.rowCount, columnCount = schema.columns.length;
  const queryView = new TableQueryView(source, schema);
  let query: TableQuery = { sort: null, filter: null };
  let queryRevision = 0, queryLoading = false, viewRowCount = rawRowCount;
  let cache = new RowBlockCache((start, count) => queryView.getPage(start, count), viewRowCount);
  const listeners = new AbortController();
  const { signal } = listeners;
  const cellValues = new WeakMap<HTMLElement, CellValue>(), pendingBlocks = new Set<number>();
  let disposed = false, mode: ViewMode = "table", plotMounted = false, frame = 0;
  let savedTop = 0, savedLeft = 0, copySeq = 0;
  let exportAction: CsvExportAction | null = null;
  let resizeObserver: ResizeObserver | null = null, detachObserver: MutationObserver | null = null;

  const root = element("div", "table-viewer"), toolbar = element("div", "table-toolbar");
  const modeGroup = element("div", "table-mode-group");
  modeGroup.setAttribute("role", "group"); modeGroup.setAttribute("aria-label", "View mode");
  const tableBtn = button("Table", "table-mode-btn"), plotBtn = button("Plot", "table-mode-btn");
  const plottableCount = countPlottableColumns(schema), plotDisabled = rawRowCount === 0 || plottableCount < 2;
  plotBtn.disabled = plotDisabled;
  if (plotDisabled) plotBtn.title = rawRowCount === 0 ? "Plot is unavailable for a table with 0 rows."
    : `Plot needs at least two plottable numeric columns (found ${plottableCount}).`;
  modeGroup.append(tableBtn, plotBtn);
  const summary = element("span", "table-summary", `${rawRowCount.toLocaleString()} rows × ${columnCount} cols`);
  const tableOnly = element("div", "table-nav"), rangeText = element("span", "table-range", rawRowCount === 0 ? "Rows 0 of 0" : "Rows …");
  const gotoInput = element("input", "table-goto");
  gotoInput.type = "number"; gotoInput.min = "1"; gotoInput.max = String(Math.max(1, rawRowCount)); gotoInput.step = "1";
  gotoInput.placeholder = "Go to row"; gotoInput.setAttribute("aria-label", "Go to row"); gotoInput.disabled = rawRowCount === 0;
  tableOnly.append(rangeText, gotoInput);
  const exportBtn = button("Export CSV", "table-action"), cancelBtn = button("Cancel", "table-action");
  const status = element("span", "table-status");
  status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  toolbar.append(modeGroup, summary, tableOnly, exportBtn, cancelBtn, status);

  const queryDisabledReason = rawRowCount === 0 ? "Sort and filter need at least one row."
    : rawRowCount > MAX_QUERY_ROWS ? `Sort and filter are available for tables up to ${MAX_QUERY_ROWS.toLocaleString()} rows (this table has ${rawRowCount.toLocaleString()}).` : "";
  const stats = createColumnStatsPopover({ host: root, schema, source, isFilterActive: () => normalizeFilter(query.filter) !== null });
  const indexColWidth = indexWidth(rawRowCount), colWidths = schema.columns.map(columnWidth);
  const tableWidth = indexColWidth + colWidths.reduce((sum, width) => sum + width, 0);
  root.style.setProperty("--table-row-h", `${ROW_HEIGHT}px`);
  root.style.setProperty("--table-columns", `${indexColWidth}px${colWidths.map((w) => ` ${w}px`).join("")}`);

  const body = element("div", "table-body");
  body.setAttribute("role", "table"); body.setAttribute("aria-rowcount", String(rawRowCount));
  const headWrap = element("div", "table-head-wrap"), head = element("div", "table-head");
  headWrap.setAttribute("role", "rowgroup"); head.setAttribute("role", "row");
  const indexHead = element("div", "vcell vhead-cell vcell-index cell-num", "#");
  indexHead.setAttribute("role", "columnheader"); indexHead.setAttribute("aria-label", "Row number"); head.appendChild(indexHead);
  const headers: SortHeaderHandle[] = schema.columns.map((column) => {
    const header = createSortHeader(column, {
      sortable: queryDisabledReason === "", showStats: column.kind === "number" || column.plottable, disabledReason: queryDisabledReason,
      onSort: () => { void applyQuery({ ...query, sort: nextSort(query.sort, column.index) }); },
      onStats: (anchor) => stats.toggle(column.index, anchor),
    });
    head.appendChild(header.cell); return header;
  });
  headWrap.appendChild(head);
  const queryBar = createTableQueryBar({
    columns: schema.columns, disabledReason: queryDisabledReason, signal,
    onFilterChange: (text, columnIndex) => { void applyQuery({ sort: query.sort, filter: text === "" ? null : { query: text, columnIndex } }); },
    onClear: () => { void applyQuery({ sort: null, filter: null }); },
  });
  const scroll = element("div", "table-scroll"), stage = element("div", "table-stage"), layer = element("div", "table-rows-layer");
  layer.setAttribute("role", "rowgroup"); stage.appendChild(layer); scroll.appendChild(stage);
  const plotSlot = element("div", "table-plot-slot"); plotSlot.hidden = true;
  const emptyNotice = element("p", "table-placeholder", rawRowCount === 0 ? "This table has 0 rows." : ""); emptyNotice.hidden = true;
  body.append(headWrap, scroll, plotSlot, emptyNotice);
  root.append(toolbar, queryBar.element, body); container.appendChild(root);

  const statusLine = new StatusLine(status);
  const active = (): boolean => {
    if (disposed) return false;
    if (!root.isConnected) { dispose(); return false; }
    return true;
  };
  exportAction = new CsvExportAction({
    getSource: () => queryView.snapshot() ?? source, getRowCount: () => viewRowCount,
    headers: schema.columns.map((column) => column.name), exportButton: exportBtn, cancelButton: cancelBtn,
    status: statusLine, signal, label: source.label, isActive: active,
  });

  function updateRange(startRow: number, endRow: number): void {
    const base = viewRowCount === 0 ? "Rows 0 of 0" : endRow > startRow
      ? `Rows ${(startRow + 1).toLocaleString()}–${endRow.toLocaleString()} of ${viewRowCount.toLocaleString()}`
      : `Rows 0 of ${viewRowCount.toLocaleString()}`;
    rangeText.textContent = normalizeFilter(query.filter) === null ? base : `${base} (filtered from ${rawRowCount.toLocaleString()})`;
  }
  function syncQueryUi(): void {
    const filter = normalizeFilter(query.filter), sort = query.sort;
    const filterView = filter === null || query.filter === null ? null : {
      text: query.filter.query.trim(),
      columnName: filter.columnIndex === null ? null : (schema.columns[filter.columnIndex]?.name ?? `Column ${filter.columnIndex + 1}`),
    };
    queryBar.setState({
      filter: filterView,
      sort: sort === null ? null : { columnName: schema.columns[sort.columnIndex]?.name ?? `Column ${sort.columnIndex + 1}`, direction: sort.direction },
      loading: queryLoading,
    });
    headers.forEach((header, index) => header.setDirection(sort?.columnIndex === index ? sort.direction : null));
    scroll.classList.toggle("is-loading", queryLoading);
    body.setAttribute("aria-rowcount", String(viewRowCount));
    gotoInput.max = String(Math.max(1, viewRowCount)); gotoInput.disabled = viewRowCount === 0;
    emptyNotice.textContent = rawRowCount === 0 ? "This table has 0 rows."
      : viewRowCount === 0 && filter !== null ? `No rows match "${query.filter?.query.trim() ?? ""}"` : "";
    const capped = viewRowCount > EXPORT_MAX_ROWS;
    exportBtn.textContent = capped ? "Export CSV (first 100,000)" : "Export CSV";
    exportBtn.title = capped ? `Exports the first ${EXPORT_MAX_ROWS.toLocaleString()} of ${viewRowCount.toLocaleString()} rows.` : "";
    exportAction?.refresh();
  }
  async function applyQuery(next: TableQuery): Promise<void> {
    if (disposed || queryDisabledReason !== "") return;
    const revision = ++queryRevision;
    queryLoading = isQueryActive(next); syncQueryUi();
    let result;
    try { result = await queryView.setQuery(next); } catch (error) {
      if (disposed || revision !== queryRevision) return;
      queryLoading = false; syncQueryUi(); statusLine.set(`Could not prepare rows: ${messageOf(error)}`, true); return;
    }
    if (disposed || revision !== queryRevision || result.stale) return;
    query = next; viewRowCount = result.rowCount; queryLoading = false;
    cache.dispose(); pendingBlocks.clear();
    cache = new RowBlockCache((start, count) => queryView.getPage(start, count), viewRowCount);
    stats.close(); savedTop = 0; savedLeft = 0;
    scroll.scrollTop = 0; scroll.scrollLeft = 0; headWrap.scrollLeft = 0; syncQueryUi();
    if (mode !== "table") return;
    headWrap.hidden = scroll.hidden = viewRowCount === 0; emptyNotice.hidden = viewRowCount !== 0; syncWidth();
    if (viewRowCount > 0) scheduleRender(); else { layer.replaceChildren(); updateRange(0, 0); }
  }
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
    const targetCache = cache, generation = targetCache.generation;
    void targetCache.getBlock(blockIndex).then(() => {
      if (targetCache !== cache) return;
      pendingBlocks.delete(blockIndex);
      if (!disposed && generation === targetCache.generation && active()) scheduleRender();
    }, (error: unknown) => {
      if (targetCache !== cache) return;
      pendingBlocks.delete(blockIndex);
      if (disposed || generation !== targetCache.generation || isAbort(error) || !active()) return;
      statusLine.set(`Could not load rows: ${messageOf(error)}`, true);
    });
  }
  function renderViewport(): void {
    if (disposed || mode !== "table" || viewRowCount === 0) return;
    syncWidth();
    const viewportHeight = scroll.clientHeight;
    if (viewportHeight <= 0) return;
    const top = scroll.scrollTop;
    const range = computeVisibleRange(top, viewportHeight, viewRowCount, ROW_HEIGHT, OVERSCAN);
    const visible = computeVisibleRange(top, viewportHeight, viewRowCount, ROW_HEIGHT, 0);
    updateRange(visible.startRow, visible.endRow);
    stage.style.height = `${range.spacerHeight}px`; layer.style.transform = `translateY(${range.rowOffsetPx}px)`;
    const fragment = document.createDocumentFragment(), missing = new Set<number>();
    for (let row = range.startRow; row < range.endRow; row++) {
      const blockIndex = Math.floor(row / cache.blockSize), page = cache.peek(blockIndex);
      if (page === undefined) { missing.add(blockIndex); fragment.appendChild(placeholderRow(columnCount)); }
      else fragment.appendChild(dataRow(schema, row, page.rows[row - page.startRow] ?? [], cellValues));
    }
    layer.replaceChildren(fragment); syncWidth();
    for (const blockIndex of missing) requestBlock(blockIndex);
  }
  function scheduleRender(): void {
    if (disposed || frame !== 0) return;
    frame = window.requestAnimationFrame(() => { frame = 0; if (active()) renderViewport(); });
  }
  function setMode(next: ViewMode): void {
    if (next === "plot" && plotDisabled) return;
    if (mode === "table" && next === "plot" && rawRowCount > 0) { savedTop = scroll.scrollTop; savedLeft = scroll.scrollLeft; stats.close(); }
    mode = next;
    tableBtn.classList.toggle("is-active", mode === "table"); plotBtn.classList.toggle("is-active", mode === "plot");
    tableBtn.setAttribute("aria-pressed", String(mode === "table")); plotBtn.setAttribute("aria-pressed", String(mode === "plot"));
    tableOnly.hidden = mode !== "table"; queryBar.element.hidden = mode !== "table";
    exportBtn.hidden = mode !== "table"; cancelBtn.hidden = mode !== "table";
    headWrap.hidden = scroll.hidden = mode !== "table" || viewRowCount === 0;
    emptyNotice.hidden = !(mode === "table" && viewRowCount === 0); plotSlot.hidden = mode !== "plot";
    if (mode === "plot") { if (!plotMounted) { plotMounted = true; renderPlotView(plotSlot, schema, source); } return; }
    if (viewRowCount > 0) {
      scroll.scrollTop = savedTop; scroll.scrollLeft = savedLeft; headWrap.scrollLeft = savedLeft; syncWidth(); renderViewport();
    } else updateRange(0, 0);
  }
  function dispose(): void {
    if (disposed) return;
    disposed = true; copySeq++; queryRevision++; pendingBlocks.clear(); cache.dispose();
    queryView.dispose(); stats.dispose(); queryBar.dispose();
    exportAction?.dispose(); exportAction = null; statusLine.dispose();
    listeners.abort(); resizeObserver?.disconnect(); detachObserver?.disconnect(); resizeObserver = detachObserver = null;
    if (frame !== 0) { window.cancelAnimationFrame(frame); frame = 0; }
    root.remove();
  }

  tableBtn.addEventListener("click", () => setMode("table"), { signal });
  plotBtn.addEventListener("click", () => setMode("plot"), { signal });
  gotoInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || viewRowCount === 0 || gotoInput.value.trim() === "") return;
    const value = Number(gotoInput.value); if (!Number.isFinite(value)) return;
    event.preventDefault();
    const row = Math.min(viewRowCount, Math.max(1, Math.floor(value)));
    scroll.scrollTop = scrollTopForRow(row - 1, viewRowCount, ROW_HEIGHT, scroll.clientHeight); scheduleRender();
  }, { signal });
  scroll.addEventListener("scroll", () => {
    if (mode !== "table") return;
    headWrap.scrollLeft = scroll.scrollLeft; scheduleRender();
  }, { passive: true, signal });
  layer.addEventListener("click", (event) => {
    if (event.defaultPrevented) return;
    const cell = cellFromEvent(event); if (cell === null) return;
    const selection = window.getSelection();
    if (selection !== null && !selection.isCollapsed && selection.toString() !== "" &&
        selection.anchorNode !== null && cell.contains(selection.anchorNode)) return;
    copyCell(cell);
  }, { signal });
  layer.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || (event.key !== "Enter" && event.key !== " ")) return;
    const cell = cellFromEvent(event); if (cell === null) return;
    event.preventDefault(); copyCell(cell);
  }, { signal });
  window.addEventListener("resize", () => {
    if (mode !== "table" || viewRowCount === 0) return;
    syncWidth(); scheduleRender();
  }, { signal });
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (!active() || mode !== "table" || viewRowCount === 0) return;
      syncWidth(); scheduleRender();
    });
    resizeObserver.observe(scroll);
  }
  if (typeof MutationObserver === "function") {
    detachObserver = new MutationObserver(() => { if (!root.isConnected) dispose(); });
    detachObserver.observe(container, { childList: true });
  }
  syncQueryUi(); setMode("table");
  return dispose;
}
