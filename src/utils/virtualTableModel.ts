/**
 * DOM-free virtual-scroll math and a bounded LRU row-block cache for tables.
 * Spacer heights stay below browser limits; scroll positions map proportionally
 * onto the uncapped row space, anchored at both ends.
 */
import type { TablePage } from "../core/tableTypes";

export const MAX_SCROLL_PX = 10_000_000;
export const DEFAULT_BLOCK_SIZE = 200;
export const DEFAULT_MAX_BLOCKS = 25;

export interface VisibleRange {
  startRow: number; // inclusive, includes overscan
  endRow: number; // exclusive
  spacerHeight: number;
  rowOffsetPx: number; // aligns startRow's virtual position with scrollTop
}

export interface RowBlockCacheOptions { blockSize?: number; maxBlocks?: number }

interface Metrics {
  rows: number; rowHeight: number; viewportHeight: number; contentHeight: number;
  spacerHeight: number; maxScrollTop: number; maxContentTop: number;
}

interface PendingBlock {
  generation: number; promise: Promise<TablePage>;
  resolve: (page: TablePage) => void; reject: (error: unknown) => void;
}

const nonNegative = (v: number): number => Number.isFinite(v) && v > 0 ? v : 0;
const positive = (v: number, fallback: number): number => Number.isFinite(v) && v > 0 ? v : fallback;
const clamp = (v: number, min: number, max: number): number => Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min;

function metrics(totalRows: number, rowHeight: number, viewportHeight: number): Metrics {
  const rows = Number.isFinite(totalRows) ? Math.max(0, Math.floor(totalRows)) : 0;
  const rh = positive(rowHeight, 1);
  const vh = nonNegative(viewportHeight);
  const contentHeight = rows * rh;
  const spacerHeight = Math.min(contentHeight, MAX_SCROLL_PX);
  return { rows, rowHeight: rh, viewportHeight: vh, contentHeight, spacerHeight, maxScrollTop: Math.max(0, spacerHeight - vh), maxContentTop: Math.max(0, contentHeight - vh) };
}

/** Visible/rendered row window and spacer geometry for one viewport. */
export function computeVisibleRange(
  scrollTop: number, viewportHeight: number, totalRows: number, rowHeight: number, overscan: number,
): VisibleRange {
  const m = metrics(totalRows, rowHeight, viewportHeight);
  if (m.rows === 0) {
    return { startRow: 0, endRow: 0, spacerHeight: m.spacerHeight, rowOffsetPx: 0 };
  }
  const top = clamp(scrollTop, 0, m.maxScrollTop);
  const virtualTop = m.maxScrollTop === 0 ? 0 : (top / m.maxScrollTop) * m.maxContentTop;
  const over = Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 0;
  const first = Math.min(m.rows - 1, Math.floor(virtualTop / m.rowHeight));
  const visibleEnd = Math.min(m.rows, Math.ceil((virtualTop + m.viewportHeight) / m.rowHeight));
  const startRow = Math.max(0, first - over);
  const endRow = Math.min(m.rows, Math.max(first, visibleEnd) + over);
  return {
    startRow, endRow, spacerHeight: m.spacerHeight, rowOffsetPx: top - (virtualTop - startRow * m.rowHeight),
  };
}

/** Scroll position bringing a 0-based row into view; the bottom limit wins. */
export function scrollTopForRow(rowIndex: number, totalRows: number, rowHeight: number, viewportHeight: number): number {
  const m = metrics(totalRows, rowHeight, viewportHeight);
  if (m.rows === 0 || m.maxScrollTop === 0 || m.maxContentTop === 0) return 0;
  const row = Math.floor(clamp(rowIndex, 0, m.rows - 1));
  const target = Math.min(row * m.rowHeight, m.maxContentTop);
  return (target / m.maxContentTop) * m.maxScrollTop;
}

function abortError(message: string): Error {
  const error = new Error(message); error.name = "AbortError"; return error;
}

/** Deduplicated LRU cache of fixed-size blocks with logical abort invalidation. */
export class RowBlockCache {
  readonly blockSize: number;
  readonly maxBlocks: number;
  readonly #loader: (startRow: number, count: number) => Promise<TablePage>;
  readonly #totalRows: number;
  readonly #cache = new Map<number, TablePage>();
  readonly #pending = new Map<number, PendingBlock>();
  #generation = 0;
  #disposed = false;

  constructor(loader: (startRow: number, count: number) => Promise<TablePage>,
    totalRows: number, options: RowBlockCacheOptions = {}) {
    this.#loader = loader;
    this.#totalRows = Number.isFinite(totalRows) ? Math.max(0, Math.floor(totalRows)) : 0;
    this.blockSize = Math.max(1, Math.floor(positive(options.blockSize ?? DEFAULT_BLOCK_SIZE, DEFAULT_BLOCK_SIZE)));
    this.maxBlocks = Math.max(1, Math.floor(positive(options.maxBlocks ?? DEFAULT_MAX_BLOCKS, DEFAULT_MAX_BLOCKS)));
  }

  get generation(): number { return this.#generation; }
  get cachedBlockCount(): number { return this.#cache.size; }

  #normalizeBlock(blockIndex: number): number {
    const last = Math.max(0, Math.ceil(this.#totalRows / this.blockSize) - 1);
    const index = Number.isFinite(blockIndex) ? Math.floor(blockIndex) : 0;
    return Math.min(last, Math.max(0, index));
  }

  #touch(blockIndex: number): TablePage | undefined {
    const page = this.#cache.get(blockIndex);
    if (page !== undefined) {
      this.#cache.delete(blockIndex);
      this.#cache.set(blockIndex, page);
    }
    return page;
  }

  /** Read a cached block (promoting it in LRU order) without loading. */
  peek(blockIndex: number): TablePage | undefined {
    if (this.#disposed || this.#totalRows === 0) return undefined;
    return this.#touch(this.#normalizeBlock(blockIndex));
  }

  /** Load a block, sharing an existing in-flight request for the same index. */
  getBlock(blockIndex: number): Promise<TablePage> {
    if (this.#disposed) return Promise.reject(abortError("table cache disposed"));
    if (this.#totalRows === 0) return Promise.resolve({ startRow: 0, rowCount: 0, totalRows: 0, rows: [] });
    const index = this.#normalizeBlock(blockIndex);
    const cached = this.#touch(index);
    if (cached !== undefined) return Promise.resolve(cached);
    const existing = this.#pending.get(index);
    if (existing !== undefined && existing.generation === this.#generation) return existing.promise;

    const startRow = index * this.blockSize;
    const count = Math.min(this.blockSize, this.#totalRows - startRow);
    let resolve!: (page: TablePage) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<TablePage>((res, rej) => { resolve = res; reject = rej; });
    const entry: PendingBlock = { generation: this.#generation, promise, resolve, reject };
    this.#pending.set(index, entry);

    let request: Promise<TablePage>;
    try { request = this.#loader(startRow, count); } catch (error) { request = Promise.reject(error); }
    request.then((page) => {
      if (this.#pending.get(index) !== entry || this.#disposed) return;
      this.#pending.delete(index);
      this.#cache.delete(index); this.#cache.set(index, page);
      for (const oldest of [...this.#cache.keys()].slice(0, Math.max(0, this.#cache.size - this.maxBlocks))) {
        this.#cache.delete(oldest);
      }
      entry.resolve(page);
    }, (error: unknown) => {
      if (this.#pending.get(index) !== entry || this.#disposed) return;
      this.#pending.delete(index);
      entry.reject(error);
    });
    return promise;
  }

  /** Bump generation, clear cached rows and logically abort pending waiters. */
  invalidate(): void {
    if (this.#disposed) return;
    this.#generation += 1; this.#cache.clear();
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of pending) entry.reject(abortError("table cache invalidated"));
  }

  /** Permanently close the cache after invalidating all pending work. */
  dispose(): void {
    if (!this.#disposed) { this.invalidate(); this.#disposed = true; }
  }
}
