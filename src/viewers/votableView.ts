/**
 * Table viewer mounting shared by FITS tables, CSV/ECSV/Parquet, and VOTable.
 * VOTable files may expose several <TABLE> elements; this module renders one
 * sidebar row per table and remounts the shared table viewer on selection.
 */
import type { FormatInfo, WorkerManager } from "../core/workerManager";
import type { VotableSummary } from "../parsers/votableParser";
import { renderVotableSummary } from "./tabularMetadata";
import { renderTableView } from "./tableViewer";

export type TableRequests = Pick<
  WorkerManager,
  "getTableSchema" | "getTablePage" | "getTableColumn"
>;

export interface TableMountOptions {
  viewer: HTMLElement;
  workerManager: TableRequests;
  onError(message: string): void;
}

export interface VotableViewOptions extends TableMountOptions {
  list: HTMLElement;
  cards: HTMLElement;
  onSelect?(index: number): void;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function showViewerText(container: HTMLElement, text: string): void {
  container.textContent = "";
  const p = document.createElement("p");
  p.className = "hdu-summary";
  p.textContent = text;
  container.appendChild(p);
}

function showLoading(container: HTMLElement, text: string): void {
  container.textContent = "";
  const p = document.createElement("p");
  p.className = "loading";
  p.textContent = text;
  container.appendChild(p);
}

/**
 * Request the table schema and mount the shared table viewer for one table.
 * `isCurrent` guards against stale responses after switching tabs or tables.
 */
export function mountTableView(
  options: TableMountOptions,
  hduIndex: number,
  label: string,
  isCurrent: () => boolean,
  onDispose?: (dispose: () => void) => void,
): void {
  showLoading(options.viewer, "Loading table...");
  options.workerManager.getTableSchema(hduIndex).then(
    (schema) => {
      if (!isCurrent()) return;
      const dispose = renderTableView(options.viewer, schema, {
        label,
        getPage: (start, count) =>
          options.workerManager.getTablePage(hduIndex, start, count),
        getColumn: (col) =>
          options.workerManager.getTableColumn(hduIndex, col),
      });
      if (isCurrent()) onDispose?.(dispose);
      else dispose();
    },
    (error: unknown) => {
      if (!isCurrent()) return;
      const message = messageOf(error);
      if (message !== "superseded") {
        showViewerText(options.viewer, `Could not load table: ${message}`);
        options.onError(message);
      }
    },
  );
}

/**
 * Render a multi-table VOTable: sidebar rows for each <TABLE>, metadata for
 * the active table, and the shared table viewer bound to that table index.
 * Returns a disposer that invalidates in-flight requests and unmounts the
 * active table viewer.
 */
export function createVotableView(
  options: VotableViewOptions,
  info: FormatInfo,
  summary: VotableSummary,
): () => void {
  let disposed = false;
  let token = 0;
  let disposeTable: (() => void) | null = null;
  const tables = summary.tables;
  const renderInfo: FormatInfo & { votable: VotableSummary } = { ...info, votable: summary };

  function clearTable(): void {
    disposeTable?.();
    disposeTable = null;
  }

  function tableLabel(index: number): string {
    const table = tables[index];
    return table?.name || table?.id || `Table ${index + 1}`;
  }

  function renderList(selected: number): void {
    options.list.textContent = "";
    tables.forEach((table, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "hdu-row";
      if (index === selected) row.classList.add("selected");

      const name = document.createElement("span");
      name.className = "hdu-name";
      name.textContent = tableLabel(index);
      const kind = document.createElement("span");
      kind.className = "hdu-kind";
      kind.textContent = "VOTABLE";
      const size = document.createElement("span");
      size.className = "hdu-size";
      size.textContent = `${table.rowCount} rows x ${table.columnCount} cols`;
      const meta = document.createElement("span");
      meta.className = "hdu-meta";
      meta.append(kind, size);
      row.append(name, meta);
      row.addEventListener("click", () => selectTable(index));
      options.list.appendChild(row);
    });
  }

  function selectTable(index: number): void {
    if (disposed) return;
    const table = tables[index];
    if (table === undefined) return;
    const current = ++token;
    const label = tableLabel(index);
    options.onSelect?.(index);
    renderList(index);
    renderVotableSummary(options.cards, renderInfo, index);
    clearTable();
    mountTableView(
      options,
      index,
      label,
      () => !disposed && current === token,
      (dispose) => {
        if (!disposed && current === token) disposeTable = dispose;
        else dispose();
      },
    );
  }

  if (tables.length > 0) {
    selectTable(0);
  } else {
    renderVotableSummary(options.cards, renderInfo, 0);
    showViewerText(options.viewer, "This VOTable contains no tables.");
  }

  return () => {
    disposed = true;
    token++;
    clearTable();
  };
}
