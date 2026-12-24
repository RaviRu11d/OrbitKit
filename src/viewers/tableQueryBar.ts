/**
 * Table query controls (debounced filter, column scope, active-query chips,
 * Clear, loading/capped notices) plus keyboard-accessible sortable headers.
 */
import type { TableColumnMeta } from "../core/tableTypes";
import type { SortDirection } from "../utils/tableQueryModel";

export const FILTER_DEBOUNCE_MS = 180;

export interface QueryBarFilterView { text: string; columnName: string | null }
export interface QueryBarSortView { columnName: string; direction: SortDirection }
export interface QueryBarState { filter: QueryBarFilterView | null; sort: QueryBarSortView | null; loading: boolean }

export interface TableQueryBarOptions {
  columns: readonly TableColumnMeta[];
  disabledReason?: string;
  signal: AbortSignal;
  onFilterChange: (text: string, columnIndex: number | null) => void;
  onClear: () => void;
}

export interface TableQueryBar {
  element: HTMLElement;
  setState(state: QueryBarState): void;
  dispose(): void;
}

export interface SortHeaderOptions {
  sortable: boolean;
  showStats: boolean;
  disabledReason?: string;
  onSort: () => void;
  onStats: (anchor: HTMLButtonElement) => void;
}

export interface SortHeaderHandle {
  cell: HTMLDivElement;
  setDirection(direction: SortDirection | null): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text: string, className: string): HTMLButtonElement {
  const node = el("button", className, text); node.type = "button"; return node;
}

/** Query bar with a 180 ms debounce; Clear cancels any pending input timer. */
export function createTableQueryBar(options: TableQueryBarOptions): TableQueryBar {
  const { columns, disabledReason = "", signal } = options;
  const root = el("div", "table-query-bar");
  root.setAttribute("role", "search"); root.setAttribute("aria-label", "Filter and sort rows");
  const input = el("input", "table-query-input");
  input.type = "search"; input.placeholder = "Filter rows…"; input.setAttribute("aria-label", "Filter rows");
  const select = el("select", "table-query-scope"); select.setAttribute("aria-label", "Filter column scope");
  select.appendChild(el("option", undefined, "All columns")).value = "";
  const chips = el("div", "table-query-chips"); chips.setAttribute("aria-live", "polite");
  const clearButton = button("Clear", "table-query-clear"); clearButton.hidden = true;
  const loading = el("span", "table-query-loading"); loading.hidden = true; loading.setAttribute("role", "status");
  const notice = el("span", "table-query-notice", disabledReason); notice.hidden = disabledReason === "";
  for (const column of columns) {
    const option = el("option", undefined, column.name || `Column ${column.index + 1}`);
    option.value = String(column.index); select.appendChild(option);
  }
  const disabled = disabledReason !== "";
  input.disabled = select.disabled = disabled;
  if (disabled) { input.title = disabledReason; select.title = disabledReason; }
  root.append(input, select, clearButton, chips, loading, notice);

  let timer = 0;
  const cancelTimer = (): void => { if (timer !== 0) { window.clearTimeout(timer); timer = 0; } };
  const emit = (): void => {
    timer = 0;
    const text = input.value.trim();
    const scope = select.value === "" ? null : Number(select.value);
    options.onFilterChange(text, scope);
  };
  input.addEventListener("input", () => { cancelTimer(); timer = window.setTimeout(emit, FILTER_DEBOUNCE_MS); }, { signal });
  select.addEventListener("change", () => { cancelTimer(); emit(); }, { signal });
  clearButton.addEventListener("click", () => {
    cancelTimer(); input.value = ""; select.value = ""; options.onClear();
  }, { signal });

  return {
    element: root,
    setState(state) {
      chips.replaceChildren();
      if (state.filter !== null) {
        const scope = state.filter.columnName ?? "All columns";
        chips.appendChild(el("span", "table-query-chip", `Filter: ${scope} contains "${state.filter.text}"`));
      }
      if (state.sort !== null) {
        chips.appendChild(el("span", "table-query-chip", `Sort: ${state.sort.columnName} ${state.sort.direction === "asc" ? "▲" : "▼"}`));
      }
      clearButton.hidden = disabled || (state.filter === null && state.sort === null);
      loading.hidden = disabled || !state.loading;
      loading.textContent = state.loading ? "Loading rows…" : "";
      root.setAttribute("aria-busy", String(state.loading));
    },
    dispose: cancelTimer,
  };
}

/** Column header with a native sort button and a separate Σ stats sibling. */
export function createSortHeader(column: TableColumnMeta, options: SortHeaderOptions): SortHeaderHandle {
  const cell = el("div", `vcell vhead-cell vhead-sortable${column.kind === "number" ? " cell-num" : ""}`);
  cell.setAttribute("role", "columnheader");
  if (!options.sortable) {
    cell.setAttribute("aria-disabled", "true");
    if (options.disabledReason !== undefined && options.disabledReason !== "") cell.title = options.disabledReason;
  }
  const label = options.sortable ? button("", "vhead-sort-head") : el("div", "vhead-sort-head is-static");
  label.classList.add("vhead-sort-head");
  if (label instanceof HTMLButtonElement) label.addEventListener("click", options.onSort);
  const name = el("span", "col-name", column.name);
  const unit = el("span", "col-unit", column.unit);
  if (column.unit === "") unit.hidden = true;
  const indicator = el("span", "sort-ind"); indicator.setAttribute("aria-hidden", "true");
  label.append(name, unit, indicator);
  cell.appendChild(label);
  if (options.showStats) {
    const statsButton = button("Σ", "col-stats-btn");
    statsButton.setAttribute("aria-label", `Column stats for ${column.name}`);
    statsButton.title = `Column stats for ${column.name}`;
    statsButton.setAttribute("aria-haspopup", "dialog"); statsButton.setAttribute("aria-expanded", "false");
    statsButton.addEventListener("click", (event) => { event.stopPropagation(); options.onStats(statsButton); });
    cell.appendChild(statsButton);
  }
  const setDirection = (direction: SortDirection | null): void => {
    indicator.textContent = direction === "asc" ? "▲" : direction === "desc" ? "▼" : "";
    indicator.classList.toggle("is-active", direction !== null);
    if (options.sortable) {
      cell.setAttribute("aria-sort", direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none");
    }
  };
  setDirection(null);
  return { cell, setDirection };
}
