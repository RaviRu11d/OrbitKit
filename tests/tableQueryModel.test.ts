import { describe, expect, it } from "vitest";
import type { CellValue, TableColumnMeta, TableDataSource, TablePage, TableSchema } from "../src/core/tableTypes";
import {
  buildQueryIndex, isQueryActive, MAX_QUERY_ROWS, nextSort, normalizeFilter,
  TableQueryView, type TableQuery,
} from "../src/utils/tableQueryModel";

type Row = CellValue[];

function columns(...kinds: TableColumnMeta["kind"][]): TableColumnMeta[] {
  return kinds.map((kind, index) => ({
    index, name: `C${index}`, unit: "", kind, plottable: kind === "number",
  }));
}

function schemaFor(rows: readonly Row[], cols: TableColumnMeta[]): TableSchema {
  return { rowCount: rows.length, columns: cols };
}

function query(partial: Partial<TableQuery>): TableQuery {
  return { sort: null, filter: null, ...partial };
}

function makeSource(rows: readonly Row[], cols: TableColumnMeta[]) {
  const calls: { start: number; count: number }[] = [];
  const columnCalls: number[] = [];
  const source: TableDataSource = {
    label: "test.csv",
    getPage(start, count): Promise<TablePage> {
      calls.push({ start, count });
      const pageRows = rows.slice(start, start + count).map((row) => row.slice());
      return Promise.resolve({ startRow: start, rowCount: pageRows.length, totalRows: rows.length, rows: pageRows });
    },
    getColumn(col): Promise<Float64Array> {
      columnCalls.push(col);
      return Promise.resolve(Float64Array.from(rows, (row) => {
        const value = row[col];
        return typeof value === "number" ? value : Number.NaN;
      }));
    },
  };
  return { source, schema: schemaFor(rows, cols), calls, columnCalls };
}

describe("sort state and filters", () => {
  it("cycles none -> asc -> desc -> none and starts asc on a new column", () => {
    expect(nextSort(null, 0)).toEqual({ columnIndex: 0, direction: "asc" });
    expect(nextSort({ columnIndex: 0, direction: "asc" }, 0)).toEqual({ columnIndex: 0, direction: "desc" });
    expect(nextSort({ columnIndex: 0, direction: "desc" }, 0)).toBeNull();
    expect(nextSort({ columnIndex: 0, direction: "desc" }, 1)).toEqual({ columnIndex: 1, direction: "asc" });
  });

  it("normalizes filters and treats blank or missing filters as inactive", () => {
    expect(isQueryActive(query({}))).toBe(false);
    expect(isQueryActive(query({ filter: { query: "   ", columnIndex: null } }))).toBe(false);
    expect(normalizeFilter({ query: "  Ada  ", columnIndex: 1 })).toEqual({ query: "ada", columnIndex: 1 });
  });
});

describe("buildQueryIndex", () => {
  it("sorts numerics asc/desc and resets to original order", () => {
    const rows: Row[] = [[10], [2], [null], [1], [Number.NaN], [2]];
    const cols = columns("number");
    expect(Array.from(buildQueryIndex(rows, cols, query({})))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ sort: { columnIndex: 0, direction: "asc" } }))))
      .toEqual([3, 1, 5, 0, 2, 4]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ sort: { columnIndex: 0, direction: "desc" } }))))
      .toEqual([0, 1, 5, 3, 2, 4]);
  });

  it("keeps null, NaN, and empty strings last in both directions", () => {
    const rows: Row[] = [[null], [""], [Number.NaN], [5], [2], [4]];
    const cols = columns("number");
    for (const direction of ["asc", "desc"] as const) {
      const index = Array.from(buildQueryIndex(rows, cols, query({ sort: { columnIndex: 0, direction } })));
      expect(index.slice(-3)).toEqual([0, 1, 2]);
      expect(index.slice(0, 3)).toEqual(direction === "asc" ? [4, 5, 3] : [3, 5, 4]);
    }
  });

  it("sorts strings case-insensitively with original-index tie breaks", () => {
    const rows: Row[] = [["beta"], ["Alpha"], ["alpha"], [""], ["charlie"], [null]];
    const cols = columns("string");
    expect(Array.from(buildQueryIndex(rows, cols, query({ sort: { columnIndex: 0, direction: "asc" } }))))
      .toEqual([1, 2, 0, 4, 3, 5]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ sort: { columnIndex: 0, direction: "desc" } }))))
      .toEqual([4, 0, 1, 2, 3, 5]);
  });

  it("filters all columns or one column, case-insensitively, skipping missing cells", () => {
    const rows: Row[] = [["Ada", "Lovelace", 10], ["Grace", "Hopper", 20], ["Alan", "Turing", 30], [null, "ada", null], ["", ""]];
    const cols = columns("string", "string", "number");
    expect(Array.from(buildQueryIndex(rows, cols, query({ filter: { query: "ADA", columnIndex: null } })))).toEqual([0, 3]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ filter: { query: "ada", columnIndex: 0 } })))).toEqual([0]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ filter: { query: "ada", columnIndex: 1 } })))).toEqual([3]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ filter: { query: "10", columnIndex: null } })))).toEqual([0]);
    expect(Array.from(buildQueryIndex(rows, cols, query({ filter: { query: "null", columnIndex: null } })))).toEqual([]);
  });

  it("combines filtering and sorting, including zero matches", () => {
    const rows: Row[] = [["a", 3], ["b", 1], ["alpha", 2], ["c", null], ["apricot", 1], ["apple", 1]];
    const cols = columns("string", "number");
    const combined = buildQueryIndex(rows, cols, {
      filter: { query: "a", columnIndex: 0 }, sort: { columnIndex: 1, direction: "desc" },
    });
    expect(Array.from(combined)).toEqual([0, 2, 4, 5]);
    expect(Array.from(buildQueryIndex(rows, cols, {
      filter: { query: "zzz", columnIndex: null }, sort: { columnIndex: 1, direction: "asc" },
    }))).toEqual([]);
  });
});

describe("TableQueryView", () => {
  it("passes pages and columns straight through while inactive", async () => {
    const rows: Row[] = [[3], [1], [2]];
    const cols = columns("number");
    const fake = makeSource(rows, cols);
    const view = new TableQueryView(fake.source, fake.schema, 1);
    const page = await view.getPage(1, 2);
    expect(page.rows).toEqual([[1], [2]]);
    expect(fake.calls).toEqual([{ start: 1, count: 2 }]);
    const column = await view.getColumn(0);
    expect(Array.from(column)).toEqual([3, 1, 2]);
    expect(fake.calls).toHaveLength(1);
    expect(view.isActive).toBe(false);
    view.dispose();
  });

  it("loads in chunks only on first active query and maps logical pages", async () => {
    const rows: Row[] = [["b", 3], ["a", 1], ["c", 2], ["d", 4], ["e", 5]];
    const cols = columns("string", "number");
    const fake = makeSource(rows, cols);
    const view = new TableQueryView(fake.source, fake.schema, 2);
    const first = await view.setQuery(query({ sort: { columnIndex: 1, direction: "asc" } }));
    expect(first).toEqual({ rowCount: 5, active: true, stale: false });
    expect(fake.calls).toEqual([{ start: 0, count: 2 }, { start: 2, count: 2 }, { start: 4, count: 1 }]);
    expect(view.rowCount).toBe(5);
    const page = await view.getPage(1, 2);
    expect(page).toMatchObject({ startRow: 1, rowCount: 2, totalRows: 5 });
    expect(page.rows).toEqual([["c", 2], ["b", 3]]);

    const second = await view.setQuery(query({ filter: { query: "a", columnIndex: null } }));
    expect(second.rowCount).toBe(1);
    expect(fake.calls).toHaveLength(3); // loaded rows are reused
    expect((await view.getPage(0, 5)).rows).toEqual([["a", 1]]);
    await view.getColumn(1);
    expect(fake.columnCalls).toEqual([1]);
    expect(fake.calls).toHaveLength(3);
    view.dispose();
  });

  it("returns to direct pass-through and releases cached rows when cleared", async () => {
    const rows: Row[] = [[3], [1], [2]];
    const cols = columns("number");
    const fake = makeSource(rows, cols);
    const view = new TableQueryView(fake.source, fake.schema, 2);
    await view.setQuery(query({ sort: { columnIndex: 0, direction: "asc" } }));
    expect(fake.calls).toHaveLength(2);
    const snapshot = view.snapshot();
    expect(snapshot).not.toBeNull();
    const cleared = await view.setQuery(query({}));
    expect(cleared).toEqual({ rowCount: 3, active: false, stale: false });
    expect(view.isActive).toBe(false);
    expect(view.snapshot()).toBeNull();
    const page = await view.getPage(0, 2);
    expect(page.rows).toEqual([[3], [1]]);
    expect(fake.calls).toHaveLength(3);
    expect((await snapshot!.getPage(0, 3)).rows).toEqual([[1], [2], [3]]); // export view stays stable
    view.dispose();
  });

  it("marks the older of two concurrent queries stale and shares one load", async () => {
    const rows: Row[] = [["b", 2], ["a", 1], ["c", 3]];
    const cols = columns("string", "number");
    const fake = makeSource(rows, cols);
    const view = new TableQueryView(fake.source, fake.schema, 2);
    const older = view.setQuery(query({ sort: { columnIndex: 0, direction: "asc" } }));
    const newer = view.setQuery(query({ filter: { query: "a", columnIndex: null } }));
    const [oldResult, newResult] = await Promise.all([older, newer]);
    expect(oldResult.stale).toBe(true);
    expect(newResult).toMatchObject({ rowCount: 1, active: true, stale: false });
    expect(fake.calls).toHaveLength(2);
    expect(view.rowCount).toBe(1);
    expect((await view.getPage(0, 10)).rows).toEqual([["a", 1]]);
    view.dispose();
  });

  it("invalidates an in-flight load when cleared and guards disposal", async () => {
    const rows: Row[] = [[2], [1], [3]];
    const cols = columns("number");
    let release!: () => void;
    let calls = 0;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const source: TableDataSource = {
      getPage(start, count): Promise<TablePage> {
        calls += 1;
        const result = { startRow: start, rowCount: 1, totalRows: 3, rows: [rows[start]] };
        if (calls === 1) return gate.then(() => result);
        return Promise.resolve(result);
      },
      getColumn: () => Promise.resolve(new Float64Array(3)),
    };
    const view = new TableQueryView(source, schemaFor(rows, cols), 1);
    const pending = view.setQuery(query({ sort: { columnIndex: 0, direction: "asc" } }));
    const cleared = await view.setQuery(query({}));
    expect(cleared.active).toBe(false);
    release();
    expect((await pending).stale).toBe(true);
    const direct = await view.getPage(0, 1);
    expect(direct.rows).toEqual([[2]]);
    expect(calls).toBe(2);
    view.dispose();
    await expect(view.getPage(0, 1)).rejects.toMatchObject({ name: "AbortError" });
    await expect(view.setQuery(query({}))).rejects.toMatchObject({ name: "AbortError" });
  });

  it("enforces MAX_QUERY_ROWS for active queries while columns still pass through", async () => {
    const rows: Row[] = [[1], [2]];
    const bigSchema: TableSchema = { rowCount: MAX_QUERY_ROWS + 1, columns: columns("number") };
    let pageCalls = 0;
    const source: TableDataSource = {
      getPage: () => { pageCalls += 1; return makeSource(rows, columns("number")).source.getPage(0, 1); },
      getColumn: (col) => makeSource(rows, columns("number")).source.getColumn(col),
    };
    const view = new TableQueryView(source, bigSchema, 1);
    await expect(view.setQuery(query({ sort: { columnIndex: 0, direction: "asc" } })))
      .rejects.toThrow(/at most 100,000 rows/);
    expect(pageCalls).toBe(0);
    expect(Array.from(await view.getColumn(0))).toEqual([1, 2]);
    view.dispose();
  });
});
