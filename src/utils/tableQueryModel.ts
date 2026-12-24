/**
 * DOM-free sort/filter index engine and a lazy TableDataSource view adapter.
 * Inactive queries pass pages straight through; active queries load at most
 * MAX_QUERY_ROWS rows once, then serve logical pages from a compact index.
 */
import type { CellValue, TableColumnMeta, TableDataSource, TablePage, TableSchema } from "../core/tableTypes";

export const MAX_QUERY_ROWS = 100_000;
export const QUERY_LOAD_CHUNK_ROWS = 2_000;
export type SortDirection = "asc" | "desc";
export interface SortState { columnIndex: number; direction: SortDirection }
export interface FilterState { query: string; columnIndex: number | null }
export interface TableQuery { sort: SortState | null; filter: FilterState | null }
export interface NormalizedFilter { query: string; columnIndex: number | null }
export interface QueryViewResult { rowCount: number; active: boolean; stale: boolean }

/** Cycle a column through none -> asc -> desc -> none. */
export function nextSort(current: SortState | null, columnIndex: number): SortState | null {
  if (current === null || current.columnIndex !== columnIndex) return { columnIndex, direction: "asc" };
  return current.direction === "asc" ? { columnIndex, direction: "desc" } : null;
}

export function normalizeFilter(filter: FilterState | null): NormalizedFilter | null {
  if (filter === null) return null;
  const query = filter.query.trim().toLowerCase();
  return query === "" ? null : { query, columnIndex: filter.columnIndex };
}

export function isQueryActive(query: TableQuery): boolean {
  return query.sort !== null || normalizeFilter(query.filter) !== null;
}

function isMissing(value: CellValue | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "number") return !Number.isFinite(value);
  return typeof value === "string" && value.trim() === "";
}

function matchesFilter(row: readonly CellValue[], columns: readonly TableColumnMeta[], filter: NormalizedFilter): boolean {
  const first = filter.columnIndex === null ? 0 : filter.columnIndex;
  const last = filter.columnIndex === null ? columns.length - 1 : filter.columnIndex;
  for (let c = first; c <= last; c++) {
    const value = row[c];
    if (value === null || value === undefined) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (String(value).toLowerCase().includes(filter.query)) return true;
  }
  return false;
}

/** Build the filtered, sorted list of original row indices. */
export function buildQueryIndex(rows: readonly (readonly CellValue[])[], columns: readonly TableColumnMeta[],
  query: TableQuery): Uint32Array {
  const filter = normalizeFilter(query.filter);
  const selected: number[] = [];
  for (let r = 0; r < rows.length; r++) if (filter === null || matchesFilter(rows[r], columns, filter)) selected.push(r);
  const sort = query.sort;
  const column = sort === null ? undefined : columns[sort.columnIndex];
  if (sort === null || column === undefined) return Uint32Array.from(selected);

  const numeric = column.kind === "number";
  const missing = new Uint8Array(rows.length);
  const numbers = numeric ? new Float64Array(rows.length) : null;
  const texts: string[] = numeric ? [] : new Array<string>(rows.length).fill("");
  for (const r of selected) {
    const value = rows[r][sort.columnIndex];
    if (isMissing(value)) { missing[r] = 1; continue; }
    if (numbers !== null) {
      const key = typeof value === "number" ? value : Number(value);
      if (Number.isFinite(key)) numbers[r] = key; else missing[r] = 1;
    } else texts[r] = String(value).toLowerCase();
  }
  const direction = sort.direction === "asc" ? 1 : -1;
  selected.sort((a, b) => {
    const ma = missing[a], mb = missing[b];
    if (ma !== mb) return ma === 1 ? 1 : -1;
    if (ma === 0) {
      const order = numbers !== null
        ? (numbers[a] < numbers[b] ? -1 : numbers[a] > numbers[b] ? 1 : 0)
        : (texts[a] < texts[b] ? -1 : texts[a] > texts[b] ? 1 : 0);
      if (order !== 0) return order * direction;
    }
    return a - b; // stable, direction-independent original-index tie-break
  });
  return Uint32Array.from(selected);
}

function abortError(): Error {
  const error = new Error("table query disposed"); error.name = "AbortError"; return error;
}

function sliceView(rows: readonly (readonly CellValue[])[], indices: Uint32Array, startRow: number, count: number): TablePage {
  const total = indices.length;
  const start = Number.isFinite(startRow) ? Math.min(total, Math.max(0, Math.floor(startRow))) : 0;
  const end = Math.min(total, start + (Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0));
  const pageRows: CellValue[][] = [];
  for (let i = start; i < end; i++) pageRows.push([...(rows[indices[i]] ?? [])]);
  return { startRow: start, rowCount: pageRows.length, totalRows: total, rows: pageRows };
}

type Row = readonly CellValue[];
interface LoadRun { cancelled: boolean; promise: Promise<Row[]> }

export class TableQueryView implements TableDataSource {
  readonly #source: TableDataSource;
  readonly #schema: TableSchema;
  readonly #chunkSize: number;
  #rows: Row[] | null = null;
  #indices: Uint32Array | null = null;
  #active = false;
  #revision = 0;
  #disposed = false;
  #load: LoadRun | null = null;
  #rowCount: number;
  constructor(source: TableDataSource, schema: TableSchema, chunkSize = QUERY_LOAD_CHUNK_ROWS) {
    this.#source = source; this.#schema = schema; this.#rowCount = schema.rowCount;
    this.#chunkSize = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.max(1, Math.floor(chunkSize)) : QUERY_LOAD_CHUNK_ROWS;
  }

  get label(): string | undefined { return this.#source.label; }
  get rowCount(): number { return this.#rowCount; }
  get isActive(): boolean { return this.#active; }

  /** Apply a query. Stale calls resolve with stale=true and never publish. */
  async setQuery(query: TableQuery): Promise<QueryViewResult> {
    if (this.#disposed) throw abortError();
    const revision = ++this.#revision;
    if (!isQueryActive(query)) {
      this.#cancelLoad();
      this.#active = false; this.#rows = null; this.#indices = null; this.#rowCount = this.#schema.rowCount;
      return { rowCount: this.#rowCount, active: false, stale: false };
    }
    if (this.#schema.rowCount > MAX_QUERY_ROWS) {
      throw new Error(`Sort and filter support at most ${MAX_QUERY_ROWS.toLocaleString()} rows.`);
    }
    let rows: Row[];
    try { rows = await this.#ensureRows(); } catch (error) {
      if (this.#disposed || revision !== this.#revision) return { rowCount: this.#rowCount, active: this.#active, stale: true };
      throw error;
    }
    if (this.#disposed || revision !== this.#revision) return { rowCount: this.#rowCount, active: this.#active, stale: true };
    const indices = buildQueryIndex(rows, this.#schema.columns, query);
    this.#rows = rows; this.#indices = indices; this.#active = true; this.#rowCount = indices.length;
    return { rowCount: this.#rowCount, active: true, stale: false };
  }

  /** Direct pass-through while inactive; logical pages from memory while active. */
  getPage(startRow: number, count: number): Promise<TablePage> {
    if (this.#disposed) return Promise.reject(abortError());
    if (!this.#active || this.#rows === null || this.#indices === null) return this.#source.getPage(startRow, count);
    return Promise.resolve(sliceView(this.#rows, this.#indices, startRow, count));
  }

  /** Numeric columns always come from the source, independent of query state. */
  getColumn(colIndex: number): Promise<Float64Array> {
    return this.#disposed ? Promise.reject(abortError()) : this.#source.getColumn(colIndex);
  }

  /** Immutable export view over the current active rows/index; null when inactive. */
  snapshot(): TableDataSource | null {
    if (!this.#active || this.#rows === null || this.#indices === null || this.#disposed) return null;
    const rows = this.#rows, indices = this.#indices;
    return {
      label: this.#source.label,
      getPage: (start, count) => Promise.resolve(sliceView(rows, indices, start, count)),
      getColumn: (col) => this.#source.getColumn(col),
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true; this.#revision += 1; this.#cancelLoad();
    this.#rows = null; this.#indices = null; this.#active = false;
  }

  #cancelLoad(): void {
    if (this.#load !== null) { this.#load.cancelled = true; this.#load = null; }
  }

  #ensureRows(): Promise<Row[]> {
    if (this.#rows !== null) return Promise.resolve(this.#rows);
    if (this.#load !== null) return this.#load.promise;
    const run: LoadRun = { cancelled: false, promise: Promise.resolve([]) };
    this.#load = run;
    run.promise = (async () => {
      const rows: Row[] = [];
      const total = this.#schema.rowCount;
      while (rows.length < total) {
        const count = Math.min(this.#chunkSize, total - rows.length);
        const page = await this.#source.getPage(rows.length, count);
        if (run.cancelled || this.#disposed) throw abortError();
        rows.push(...page.rows.slice(0, count));
        if (page.rows.length === 0) break;
      }
      return rows;
    })();
    void run.promise.catch(() => undefined).finally(() => { if (this.#load === run) this.#load = null; });
    return run.promise;
  }
}
