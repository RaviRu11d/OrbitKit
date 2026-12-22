import type {
  CellValue,
  TableColumnMeta,
  TableDataSource,
  TablePage,
  TableSchema,
} from "../core/tableTypes";
import {
  computePageWindow,
  countPlottableColumns,
  formatCellValue,
} from "../utils/tableFormat";
import { renderPlotView } from "./plotViewer";

const PAGE_SIZE = 100;

type ViewMode = "table" | "plot";

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const node = element("button", undefined, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function headerCell(column: TableColumnMeta): HTMLTableCellElement {
  const th = element("th");
  th.appendChild(element("span", "col-name", column.name));
  if (column.unit !== "") {
    th.appendChild(element("span", "col-unit", column.unit));
  }
  return th;
}

function cellFor(column: TableColumnMeta, value: CellValue): HTMLTableCellElement {
  const td = element("td", undefined, formatCellValue(value));
  if (column.kind === "number") {
    td.classList.add("cell-num");
  }
  if (value === null) {
    td.classList.add("cell-null");
  }
  if (column.kind === "vector" || column.kind === "unsupported") {
    td.classList.add("cell-meta");
  }
  return td;
}

/**
 * Render a paged table into `container`, with a Table/Plot mode switch.
 * The plot viewer mounts lazily on first use and stays alive while hidden.
 */
export function renderTableView(
  container: HTMLElement,
  schema: TableSchema,
  source: TableDataSource,
): void {
  container.textContent = "";

  const root = element("div", "table-viewer");
  const toolbar = element("div", "table-toolbar");
  const modeGroup = element("div", "table-mode-group");
  modeGroup.setAttribute("role", "group");
  modeGroup.setAttribute("aria-label", "View mode");

  const tableBtn = button("Table", () => setMode("table"));
  const plotBtn = button("Plot", () => setMode("plot"));
  tableBtn.classList.add("table-mode-btn");
  plotBtn.classList.add("table-mode-btn");

  const plottableCount = countPlottableColumns(schema);
  const plotDisabled = schema.rowCount === 0 || plottableCount < 2;
  plotBtn.disabled = plotDisabled;
  if (plotDisabled) {
    plotBtn.title =
      schema.rowCount === 0
        ? "Plot is unavailable for a table with 0 rows."
        : `Plot needs at least two plottable numeric columns (found ${plottableCount}).`;
  }
  modeGroup.append(tableBtn, plotBtn);

  const summary = element(
    "span",
    "table-summary",
    `${schema.rowCount.toLocaleString()} rows × ${schema.columns.length} cols`,
  );

  const pager = element("div", "table-pager");
  const firstBtn = button("First", () => loadPage(0));
  const prevBtn = button("Prev", () => loadPage(currentPage - 1));
  const status = element("span", "table-page-status");
  const nextBtn = button("Next", () => loadPage(currentPage + 1));
  const lastBtn = button("Last", () => loadPage(Number.MAX_SAFE_INTEGER));
  pager.append(firstBtn, prevBtn, status, nextBtn, lastBtn);
  toolbar.append(modeGroup, summary, pager);

  const body = element("div", "table-body");
  const scroll = element("div", "table-scroll");
  const table = element("table", "data-table");
  const thead = element("thead");
  const headRow = element("tr");
  headRow.appendChild(element("th", "col-index", "#"));
  for (const column of schema.columns) {
    headRow.appendChild(headerCell(column));
  }
  thead.appendChild(headRow);
  const tbody = element("tbody");
  table.append(thead, tbody);
  scroll.appendChild(table);

  const plotSlot = element("div", "table-plot-slot");
  plotSlot.hidden = true;

  const emptyNotice = element(
    "p",
    "table-placeholder",
    "This table has 0 rows.",
  );
  emptyNotice.hidden = true;

  body.append(scroll, plotSlot, emptyNotice);
  root.append(toolbar, body);
  container.appendChild(root);

  let mode: ViewMode = "table";
  let currentPage = 0;
  let requestSeq = 0;
  let plotMounted = false;

  function showMessageRow(text: string, className: string): void {
    tbody.textContent = "";
    const row = element("tr", className);
    const cell = element("td", undefined, text);
    cell.colSpan = Math.max(1, schema.columns.length + 1);
    row.appendChild(cell);
    tbody.appendChild(row);
  }

  function renderPage(page: TablePage): void {
    tbody.textContent = "";
    for (let r = 0; r < page.rows.length; r++) {
      const cells = page.rows[r];
      const row = element("tr");
      row.appendChild(
        element("td", "cell-num", String(page.startRow + r + 1)),
      );
      for (let c = 0; c < schema.columns.length; c++) {
        const value: CellValue = cells[c] ?? null;
        row.appendChild(cellFor(schema.columns[c], value));
      }
      tbody.appendChild(row);
    }
    if (page.rows.length === 0) {
      showMessageRow("No rows returned for this page.", "table-message-row");
    }
  }

  function updatePager(): void {
    const window = computePageWindow(
      schema.rowCount,
      currentPage,
      PAGE_SIZE,
    );
    status.textContent =
      schema.rowCount === 0
        ? "0 rows"
        : `Page ${window.page + 1} / ${window.totalPages} (rows ${window.startRow + 1}–${window.endRow})`;
    firstBtn.disabled = prevBtn.disabled = window.page === 0;
    nextBtn.disabled = lastBtn.disabled =
      window.page >= window.totalPages - 1;
  }

  function loadPage(requestedPage: number): void {
    const window = computePageWindow(
      schema.rowCount,
      requestedPage,
      PAGE_SIZE,
    );
    currentPage = window.page;
    updatePager();
    if (schema.rowCount === 0) {
      return;
    }

    const seq = ++requestSeq;
    scroll.classList.add("is-loading");
    scroll.setAttribute("aria-busy", "true");
    if (tbody.childElementCount === 0) {
      showMessageRow("Loading rows…", "table-message-row");
    }

    source.getPage(window.startRow, window.endRow - window.startRow).then(
      (page) => {
        if (seq !== requestSeq || !root.isConnected) {
          return;
        }
        renderPage(page);
        scroll.classList.remove("is-loading");
        scroll.removeAttribute("aria-busy");
      },
      (error: unknown) => {
        if (seq !== requestSeq || !root.isConnected) {
          return;
        }
        scroll.classList.remove("is-loading");
        scroll.removeAttribute("aria-busy");
        const message = error instanceof Error ? error.message : String(error);
        if (message !== "superseded") {
          showMessageRow(`Could not load rows: ${message}`, "table-error-row");
        }
      },
    );
  }

  function setMode(next: ViewMode): void {
    if (next === "plot" && plotDisabled) {
      return;
    }
    mode = next;
    tableBtn.classList.toggle("is-active", mode === "table");
    plotBtn.classList.toggle("is-active", mode === "plot");
    tableBtn.setAttribute("aria-pressed", String(mode === "table"));
    plotBtn.setAttribute("aria-pressed", String(mode === "plot"));
    pager.hidden = mode !== "table";
    scroll.hidden = mode !== "table" || schema.rowCount === 0;
    emptyNotice.hidden = !(mode === "table" && schema.rowCount === 0);
    plotSlot.hidden = mode !== "plot";
    if (mode === "plot" && !plotMounted) {
      plotMounted = true;
      renderPlotView(plotSlot, schema, source);
    }
  }

  setMode("table");
  updatePager();
  if (schema.rowCount > 0) {
    loadPage(0);
  }
}
