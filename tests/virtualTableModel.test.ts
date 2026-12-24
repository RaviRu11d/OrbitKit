import { describe, expect, it, vi } from "vitest";
import type { TablePage } from "../src/core/tableTypes";
import {
  computeVisibleRange,
  DEFAULT_BLOCK_SIZE,
  DEFAULT_MAX_BLOCKS,
  MAX_SCROLL_PX,
  RowBlockCache,
  scrollTopForRow,
} from "../src/utils/virtualTableModel";

function makePage(startRow: number, rowCount: number, totalRows: number): TablePage {
  return {
    startRow,
    rowCount,
    totalRows,
    rows: Array.from({ length: rowCount }, (_, i) => [startRow + i]),
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("computeVisibleRange", () => {
  it("handles a 0-row table without dividing by zero", () => {
    expect(computeVisibleRange(0, 280, 0, 28, 5)).toEqual({
      startRow: 0,
      endRow: 0,
      spacerHeight: 0,
      rowOffsetPx: 0,
    });
    expect(computeVisibleRange(500, 280, 0, 28, 5).endRow).toBe(0);
    expect(scrollTopForRow(0, 0, 28, 280)).toBe(0);
  });

  it("shows every row of a table shorter than the viewport", () => {
    const range = computeVisibleRange(999, 280, 3, 28, 6);
    expect(range.startRow).toBe(0);
    expect(range.endRow).toBe(3);
    expect(range.spacerHeight).toBe(84);
    expect(range.rowOffsetPx).toBe(0);
    expect(scrollTopForRow(2, 3, 28, 280)).toBe(0);
  });

  it("applies overscan and a partial viewport consistently", () => {
    const top = computeVisibleRange(0, 300, 25, 28, 4);
    expect([top.startRow, top.endRow]).toEqual([0, 15]); // 11 visible + 4 below
    const middle = computeVisibleRange(28 * 7, 300, 25, 28, 4);
    expect([middle.startRow, middle.endRow]).toEqual([3, 22]);
    expect(middle.rowOffsetPx).toBe(3 * 28);
    const bottom = computeVisibleRange(20_000, 300, 25, 28, 4);
    expect([bottom.startRow, bottom.endRow]).toEqual([10, 25]);
    expect(
      bottom.rowOffsetPx + (bottom.endRow - bottom.startRow) * 28,
    ).toBeCloseTo(bottom.spacerHeight, 6);
  });

  it("clamps negative and excessive scroll offsets", () => {
    expect(computeVisibleRange(-100, 280, 25, 28, 0).startRow).toBe(0);
    const bottom = computeVisibleRange(1_000_000, 280, 25, 28, 0);
    expect([bottom.startRow, bottom.endRow]).toEqual([15, 25]);
    expect(bottom.rowOffsetPx).toBe(420); // maxScroll for 25*28 - 280
  });

  it("caps the spacer at MAX_SCROLL_PX for a 1,000,000-row table", () => {
    const range = computeVisibleRange(0, 280, 1_000_000, 28, 0);
    expect(MAX_SCROLL_PX).toBe(10_000_000);
    expect(range.spacerHeight).toBe(MAX_SCROLL_PX);
    expect(range.spacerHeight).toBeLessThan(1_000_000 * 28);
    expect([range.startRow, range.endRow]).toEqual([0, 10]);
    expect(range.rowOffsetPx).toBe(0);
  });

  it("round-trips row jumps across a scaled 1,000,000-row table", () => {
    const rows = 1_000_000;
    const rowHeight = 28;
    const viewport = 280;
    const maxScroll = MAX_SCROLL_PX - viewport;
    for (const row of [0, 1, 250_000, 500_000, 999_990, 999_999]) {
      const scrollTop = scrollTopForRow(row, rows, rowHeight, viewport);
      expect(scrollTop).toBeGreaterThanOrEqual(0);
      expect(scrollTop).toBeLessThanOrEqual(maxScroll);
      const range = computeVisibleRange(scrollTop, viewport, rows, rowHeight, 2);
      expect(range.startRow).toBeLessThanOrEqual(row);
      expect(range.endRow).toBeGreaterThan(row);
    }
    expect(scrollTopForRow(999_999, rows, rowHeight, viewport)).toBe(maxScroll);
  });

  it("uses the scrollTop-anchored offset formula while scaled", () => {
    const rows = 1_000_000;
    const rowHeight = 28;
    const viewport = 280;
    const scrollTop = scrollTopForRow(500_000, rows, rowHeight, viewport);
    const range = computeVisibleRange(scrollTop, viewport, rows, rowHeight, 8);
    const maxScroll = MAX_SCROLL_PX - viewport;
    const maxContent = rows * rowHeight - viewport;
    const virtualTop = (scrollTop / maxScroll) * maxContent;
    expect(range.rowOffsetPx).toBeCloseTo(
      scrollTop - (virtualTop - range.startRow * rowHeight),
      6,
    );
  });

  it("ends flush with the spacer at max scroll on the 1M-row table", () => {
    const rows = 1_000_000;
    const rowHeight = 28;
    const viewport = 280;
    const maxScroll = MAX_SCROLL_PX - viewport;
    for (const overscan of [0, 8]) {
      const range = computeVisibleRange(maxScroll, viewport, rows, rowHeight, overscan);
      expect(range.endRow).toBe(rows);
      expect(
        range.rowOffsetPx + (range.endRow - range.startRow) * rowHeight,
      ).toBeCloseTo(range.spacerHeight, 6);
    }
    const bottom = computeVisibleRange(maxScroll, viewport, rows, rowHeight, 8);
    expect(bottom.startRow).toBe(999_982);
    expect(bottom.rowOffsetPx).toBe(9_999_496);
  });
});

describe("RowBlockCache", () => {
  it("uses 200-row blocks and a 25-block LRU by default", () => {
    const cache = new RowBlockCache(async (start, count) => makePage(start, count, 0), 0);
    expect(cache.blockSize).toBe(DEFAULT_BLOCK_SIZE);
    expect(cache.maxBlocks).toBe(DEFAULT_MAX_BLOCKS);
    expect([cache.blockSize, cache.maxBlocks]).toEqual([200, 25]);
  });

  it("clamps the last block and returns an empty page for a 0-row table", async () => {
    const loader = vi.fn(async (start: number, count: number) =>
      makePage(start, count, 450),
    );
    const cache = new RowBlockCache(loader, 450, { blockSize: 200 });
    await cache.getBlock(9);
    expect(loader).toHaveBeenLastCalledWith(400, 50);

    const emptyLoader = vi.fn(async () => makePage(0, 0, 0));
    const empty = new RowBlockCache(emptyLoader, 0);
    await expect(empty.getBlock(0)).resolves.toEqual({
      startRow: 0,
      rowCount: 0,
      totalRows: 0,
      rows: [],
    });
    expect(emptyLoader).not.toHaveBeenCalled();
    expect(empty.peek(0)).toBeUndefined();
  });

  it("deduplicates concurrent in-flight fetches for one block", async () => {
    const calls: Deferred<TablePage>[] = [];
    const cache = new RowBlockCache(() => {
      const d = deferred<TablePage>();
      calls.push(d);
      return d.promise;
    }, 1_000);
    const p1 = cache.getBlock(2);
    const p2 = cache.getBlock(2);
    const p3 = cache.getBlock(3);
    expect(p1).toBe(p2);
    expect(p3).not.toBe(p1);
    expect(calls).toHaveLength(2);

    const page = makePage(400, 200, 1_000);
    calls[0].resolve(page);
    await expect(p1).resolves.toBe(page);
    expect(cache.peek(2)).toBe(page);
    expect(cache.cachedBlockCount).toBe(1);

    const p4 = cache.getBlock(2);
    await expect(p4).resolves.toBe(page);
    expect(calls).toHaveLength(2);
  });

  it("evicts the least recently used untouched block", async () => {
    const loader = vi.fn(async (start: number, count: number) =>
      makePage(start, count, 2_000),
    );
    const cache = new RowBlockCache(loader, 2_000, { blockSize: 100, maxBlocks: 3 });
    await cache.getBlock(0);
    await cache.getBlock(1);
    await cache.getBlock(2);
    await cache.getBlock(0); // promote 0
    expect(cache.peek(2)).toBeDefined(); // promote 2; LRU is now 1
    await cache.getBlock(3); // evicts 1
    expect(cache.cachedBlockCount).toBe(3);
    expect(cache.peek(0)).toBeDefined();
    expect(cache.peek(1)).toBeUndefined();
    expect(cache.peek(2)).toBeDefined();
    expect(cache.peek(3)).toBeDefined();
    expect(loader).toHaveBeenCalledTimes(4);

    await cache.getBlock(1);
    expect(loader).toHaveBeenCalledTimes(5);
    expect(cache.cachedBlockCount).toBe(3);
  });

  it("invalidates pending work and ignores old-generation completions", async () => {
    const calls: Deferred<TablePage>[] = [];
    const cache = new RowBlockCache(() => {
      const d = deferred<TablePage>();
      calls.push(d);
      return d.promise;
    }, 1_000, { blockSize: 100 });
    const oldPromise = cache.getBlock(0);
    const oldRejected = oldPromise.catch((error: unknown) => error);
    expect(calls).toHaveLength(1);

    cache.invalidate();
    expect(cache.generation).toBe(1);
    expect(cache.cachedBlockCount).toBe(0);
    await expect(oldRejected).resolves.toMatchObject({ name: "AbortError" });

    const newPromise = cache.getBlock(0);
    expect(calls).toHaveLength(2); // not deduplicated against the old generation
    calls[0].resolve(makePage(0, 100, 1_000));
    await Promise.resolve();
    expect(cache.peek(0)).toBeUndefined();
    expect(cache.cachedBlockCount).toBe(0);

    const newPage = makePage(0, 100, 1_000);
    calls[1].resolve(newPage);
    await expect(newPromise).resolves.toBe(newPage);
    expect(cache.peek(0)).toBe(newPage);
  });

  it("clears failed fetches so the next request retries", async () => {
    let shouldFail = true;
    const loader = vi.fn(async (start: number, count: number) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("worker failed");
      }
      return makePage(start, count, 500);
    });
    const cache = new RowBlockCache(loader, 500, { blockSize: 100 });
    await expect(cache.getBlock(0)).rejects.toThrow("worker failed");
    expect(cache.cachedBlockCount).toBe(0);
    await expect(cache.getBlock(0)).resolves.toMatchObject({ startRow: 0, rowCount: 100 });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("disposes idempotently, rejects waiters, and refuses later requests", async () => {
    const pending = deferred<TablePage>();
    const cache = new RowBlockCache(() => pending.promise, 500, { blockSize: 100 });
    const waiting = cache.getBlock(0).catch((error: unknown) => error);
    const waitingLast = cache.getBlock(9).catch((error: unknown) => error);
    expect(cache.cachedBlockCount).toBe(0);
    cache.dispose();
    await expect(waiting).resolves.toMatchObject({ name: "AbortError" });
    await expect(waitingLast).resolves.toMatchObject({ name: "AbortError" });
    expect(cache.generation).toBe(1);
    expect(cache.cachedBlockCount).toBe(0);
    cache.dispose();
    expect(cache.generation).toBe(1);
    await expect(cache.getBlock(0)).rejects.toMatchObject({ name: "AbortError" });
  });
});
