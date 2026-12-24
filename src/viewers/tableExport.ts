/**
 * Table toolbar action helpers: bounded chunked CSV export, download/object-URL
 * cleanup, transient status feedback, and raw clipboard text formatting.
 */
import type { CellValue, TableColumnMeta, TableDataSource, TableSchema } from "../core/tableTypes";
import { formatCellValue } from "../utils/tableFormat";
import { serializeCsvRows } from "../utils/csvExport";

export const EXPORT_MAX_ROWS = 100_000;
export const EXPORT_CHUNK_ROWS = 2_000;
const REVOKE_MS = 1_000;

export interface CsvExportOptions {
  source: TableDataSource; headers: readonly string[]; totalRows: number; signal: AbortSignal;
  onProgress?: (doneRows: number, totalRows: number) => void;
}

/** Raw clipboard text: null/undefined become empty, strings stay verbatim. */
export function cellToClipboardText(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

/** Write text to the system clipboard, rejecting clearly when unavailable. */
export function writeClipboard(text: string): Promise<void> {
  try {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) return Promise.reject(new Error("clipboard unavailable"));
    return clipboard.writeText(text);
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Derive a safe `.csv` download name from a source label or file name. */
export function csvFilename(label: string | undefined): string {
  const base = (label ?? "").replace(/\.[A-Za-z0-9]+$/, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${base || "table"}.csv`;
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Fetch and serialize up to EXPORT_MAX_ROWS in chunks, yielding between chunks
 * so progress can paint. Returns null when aborted (including mid-fetch).
 */
export async function collectCsvBlob(options: CsvExportOptions): Promise<Blob | null> {
  const { source, headers, totalRows, signal, onProgress } = options;
  if (signal.aborted) return null;
  const cap = Math.max(0, Math.min(Math.floor(totalRows), EXPORT_MAX_ROWS));
  const parts: string[] = [serializeCsvRows(headers, [])];
  let done = 0;
  while (done < cap) {
    if (signal.aborted) return null;
    const count = Math.min(EXPORT_CHUNK_ROWS, cap - done);
    const page = await source.getPage(done, count);
    if (signal.aborted) return null;
    if (page.rows.length === 0) break;
    const rows = page.rows.slice(0, count);
    if (rows.length === 0) break;
    parts.push(serializeCsvRows([], rows));
    done += rows.length;
    onProgress?.(done, cap);
    await nextTask();
  }
  if (signal.aborted) return null;
  return new Blob(parts, { type: "text/csv;charset=utf-8" });
}

/** Shared ARIA-live status line with optional auto-clear and error styling. */
export class StatusLine {
  readonly #node: HTMLElement;
  #timer = 0;

  constructor(node: HTMLElement) { this.#node = node; }

  set(text: string, error = false, clearAfter = 0): void {
    window.clearTimeout(this.#timer);
    this.#timer = 0;
    this.#node.textContent = text;
    this.#node.classList.toggle("is-error", error);
    if (clearAfter <= 0) return;
    this.#timer = window.setTimeout(() => {
      this.#timer = 0;
      this.#node.textContent = "";
      this.#node.classList.remove("is-error");
    }, clearAfter);
  }

  dispose(): void { window.clearTimeout(this.#timer); this.#timer = 0; }
}

export interface CsvExportActionOptions {
  source: TableDataSource;
  headers: readonly string[];
  rowCount: number;
  exportButton: HTMLButtonElement;
  cancelButton: HTMLButtonElement;
  status: StatusLine;
  signal: AbortSignal;
  label?: string;
  /** False after disposal/detachment (may trigger owner cleanup). */
  isActive: () => boolean;
}

/** Owns the Export CSV / Cancel controls, progress text, and download URL. */
export class CsvExportAction {
  readonly #options: CsvExportActionOptions;
  #controller: AbortController | null = null;
  #download: { url: string; timer: number } | null = null;
  #disposed = false;

  constructor(options: CsvExportActionOptions) {
    this.#options = options;
    options.exportButton.addEventListener("click", () => this.start(), { signal: options.signal });
    options.cancelButton.addEventListener("click", () => this.cancel(), { signal: options.signal });
    this.#sync();
  }

  start(): void {
    const { source, headers, rowCount, status, label, isActive } = this.#options;
    if (this.#disposed || this.#controller !== null || rowCount === 0) return;
    if (!isActive()) return;
    const controller = new AbortController();
    this.#controller = controller;
    this.#sync();
    const cap = Math.min(rowCount, EXPORT_MAX_ROWS);
    const capped = rowCount > EXPORT_MAX_ROWS;
    const capText = capped ? ` (first ${cap.toLocaleString()} of ${rowCount.toLocaleString()})` : "";
    status.set(`Exporting ${cap.toLocaleString()} rows${capText}…`);
    void collectCsvBlob({
      source, headers, totalRows: rowCount, signal: controller.signal,
      onProgress: (done, total) => {
        if (this.#disposed || controller.signal.aborted || !isActive()) return;
        status.set(`Exporting ${done.toLocaleString()} / ${total.toLocaleString()} rows${capText}…`);
      },
    }).then((blob) => {
      if (this.#disposed || !isActive()) return;
      if (blob === null || controller.signal.aborted) {
        status.set("Export cancelled.", false, 2500);
        return;
      }
      try {
        this.#save(blob, csvFilename(label));
        status.set(
          capped ? `Exported first ${cap.toLocaleString()} of ${rowCount.toLocaleString()} rows.` : `Exported ${cap.toLocaleString()} rows.`,
          false, 3000,
        );
      } catch (error) {
        status.set(`Export failed: ${errorText(error)}`, true);
      }
    }, (error: unknown) => {
      if (this.#disposed || !isActive()) return;
      if (controller.signal.aborted) { status.set("Export cancelled.", false, 2500); return; }
      status.set(`Export failed: ${errorText(error)}`, true);
    }).finally(() => {
      if (this.#controller !== controller) return;
      this.#controller = null;
      if (!this.#disposed) this.#sync();
    });
  }

  cancel(): void {
    if (this.#disposed || this.#controller === null) return;
    this.#options.cancelButton.disabled = true;
    this.#options.status.set("Cancelling export…");
    this.#controller.abort();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#controller?.abort();
    this.#controller = null;
    this.#revoke();
  }

  #sync(): void {
    const { exportButton, cancelButton, rowCount } = this.#options;
    exportButton.disabled = rowCount === 0 || this.#controller !== null;
    cancelButton.hidden = this.#controller === null; cancelButton.disabled = false;
  }

  #revoke(): void {
    if (this.#download === null) return;
    window.clearTimeout(this.#download.timer); URL.revokeObjectURL(this.#download.url); this.#download = null;
  }

  #save(blob: Blob, filename: string): void {
    this.#revoke();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    try {
      anchor.click();
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    } finally {
      anchor.remove();
    }
    const timer = window.setTimeout(() => {
      if (this.#download?.url === url) this.#download = null;
      URL.revokeObjectURL(url);
    }, REVOKE_MS);
    this.#download = { url, timer };
  }
}

/** Dynamic width for the row-number column (must fit formatted rowCount). */
export function indexWidth(rowCount: number): number {
  const digits = Math.max(1, rowCount.toLocaleString().length);
  return Math.max(56, digits * 8 + 24);
}

/** Fixed pixel width for a data column, sized from its header name/unit. */
export function columnWidth(column: TableColumnMeta): number {
  const chars = Math.max(column.name.length, column.unit !== "" ? column.unit.length + 2 : 0, 8);
  const min = column.kind === "number" ? 96 : 112;
  return Math.min(column.kind === "string" ? 240 : 176, Math.max(min, chars * 7 + 24));
}

export function headerCell(column: TableColumnMeta): HTMLDivElement {
  const node = document.createElement("div");
  node.className = "vcell vhead-cell";
  node.setAttribute("role", "columnheader");
  if (column.name !== "") {
    const name = document.createElement("span");
    name.className = "col-name";
    name.textContent = column.name;
    node.appendChild(name);
  }
  if (column.unit !== "") {
    const unit = document.createElement("span");
    unit.className = "col-unit";
    unit.textContent = column.unit;
    node.appendChild(unit);
  }
  return node;
}

export function cellFor(
  column: TableColumnMeta, value: CellValue, store: WeakMap<HTMLElement, CellValue>,
): HTMLDivElement {
  const node = document.createElement("div");
  node.className = "vcell";
  node.textContent = formatCellValue(value);
  node.tabIndex = 0;
  node.title = "Click or press Enter to copy raw value";
  node.setAttribute("role", "gridcell");
  if (column.kind === "number") node.classList.add("cell-num");
  if (value === null) node.classList.add("cell-null");
  if (column.kind === "vector" || column.kind === "unsupported") node.classList.add("cell-meta");
  store.set(node, value);
  return node;
}

export function dataRow(
  schema: TableSchema, rowIndex: number, cells: readonly CellValue[],
  store: WeakMap<HTMLElement, CellValue>,
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "vrow";
  row.setAttribute("role", "row");
  const index = document.createElement("div");
  index.className = "vcell vcell-index cell-num";
  index.textContent = (rowIndex + 1).toLocaleString();
  index.setAttribute("role", "gridcell");
  row.appendChild(index);
  for (let c = 0; c < schema.columns.length; c++) {
    row.appendChild(cellFor(schema.columns[c], cells[c] ?? null, store));
  }
  return row;
}

export function placeholderRow(columnCount: number): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "vrow is-placeholder";
  row.setAttribute("aria-hidden", "true");
  for (let c = 0; c <= columnCount; c++) {
    const cell = document.createElement("div");
    cell.className = "vcell";
    row.appendChild(cell);
  }
  return row;
}
