import { describe, expect, it } from "vitest";
import type {
  TableColumnMeta,
  TableSchema,
} from "../src/core/tableTypes";
import {
  computePageWindow,
  countPlottableColumns,
  formatCellValue,
} from "../src/utils/tableFormat";

function column(plottable: boolean): TableColumnMeta {
  return {
    index: 0,
    name: "COL",
    unit: "",
    kind: plottable ? "number" : "string",
    plottable,
  };
}

describe("computePageWindow", () => {
  it("keeps one empty page for a 0-row table", () => {
    expect(computePageWindow(0, 0, 100)).toEqual({
      page: 0,
      totalPages: 1,
      startRow: 0,
      endRow: 0,
    });
  });

  it("splits an exact multiple into the right number of pages", () => {
    expect(computePageWindow(200, 0, 100)).toEqual({
      page: 0,
      totalPages: 2,
      startRow: 0,
      endRow: 100,
    });
    expect(computePageWindow(200, 1, 100)).toEqual({
      page: 1,
      totalPages: 2,
      startRow: 100,
      endRow: 200,
    });
  });

  it("handles a partial last page", () => {
    expect(computePageWindow(1639, 16, 100)).toEqual({
      page: 16,
      totalPages: 17,
      startRow: 1600,
      endRow: 1639,
    });
  });

  it("clamps negative and out-of-range page requests", () => {
    expect(computePageWindow(1639, -3, 100).page).toBe(0);
    expect(computePageWindow(1639, 99, 100)).toEqual({
      page: 16,
      totalPages: 17,
      startRow: 1600,
      endRow: 1639,
    });
  });

  it("clamps invalid page sizes and negative row counts", () => {
    expect(computePageWindow(5, 0, 0)).toEqual({
      page: 0,
      totalPages: 5,
      startRow: 0,
      endRow: 1,
    });
    expect(computePageWindow(-10, 0, 100)).toEqual({
      page: 0,
      totalPages: 1,
      startRow: 0,
      endRow: 0,
    });
  });
});

describe("formatCellValue", () => {
  it("formats missing and non-finite numbers as an em dash", () => {
    expect(formatCellValue(null)).toBe("—");
    expect(formatCellValue(Number.NaN)).toBe("—");
    expect(formatCellValue(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatCellValue(Number.NEGATIVE_INFINITY)).toBe("—");
  });

  it("formats booleans and preserves strings", () => {
    expect(formatCellValue(true)).toBe("true");
    expect(formatCellValue(false)).toBe("false");
    expect(formatCellValue("KIC 8462852")).toBe("KIC 8462852");
    expect(formatCellValue("")).toBe("");
  });

  it("keeps safe integers exact", () => {
    expect(formatCellValue(0)).toBe("0");
    expect(formatCellValue(-42)).toBe("-42");
    expect(formatCellValue(123456789012345)).toBe("123456789012345");
  });

  it("formats floats compactly without binary tails", () => {
    expect(formatCellValue(0.1 + 0.2)).toBe("0.3");
    expect(formatCellValue(1.23456789)).toBe("1.23457");
    expect(formatCellValue(1.5)).toBe("1.5");
  });

  it("uses exponential notation for very large and very small values", () => {
    expect(formatCellValue(1.23456789e20)).toBe("1.23457e+20");
    expect(formatCellValue(1e-7)).toBe("1e-7");
  });
});

describe("countPlottableColumns", () => {
  it("counts only columns explicitly marked plottable", () => {
    const schema: TableSchema = {
      rowCount: 10,
      columns: [column(true), column(false), column(true), column(false)],
    };
    expect(countPlottableColumns(schema)).toBe(2);
  });

  it("returns zero when no column is plottable", () => {
    const schema: TableSchema = {
      rowCount: 10,
      columns: [column(false), column(false)],
    };
    expect(countPlottableColumns(schema)).toBe(0);
  });
});
