/**
 * Pure table formatting and pagination helpers. No DOM access so Vitest can
 * exercise them directly in Node.
 */

import type { CellValue, TableSchema } from "../core/tableTypes";

/** A clamped page window; row indexes are 0-based and endRow is exclusive. */
export interface PageWindow {
  page: number;
  totalPages: number;
  startRow: number;
  endRow: number;
}

export function computePageWindow(
  totalRows: number,
  requestedPage: number,
  pageSize: number,
): PageWindow {
  const rows = Number.isFinite(totalRows)
    ? Math.max(0, Math.floor(totalRows))
    : 0;
  const size = Number.isFinite(pageSize)
    ? Math.max(1, Math.floor(pageSize))
    : 1;
  const totalPages = Math.max(1, Math.ceil(rows / size));
  const requested = Number.isFinite(requestedPage)
    ? Math.floor(requestedPage)
    : 0;
  const page = Math.min(Math.max(0, requested), totalPages - 1);
  const startRow = page * size;
  return {
    page,
    totalPages,
    startRow,
    endRow: Math.min(rows, startRow + size),
  };
}

/** Remove trailing fractional zeros without touching integer digits. */
function trimMantissa(text: string): string {
  if (!text.includes(".")) {
    return text;
  }
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

export function formatCellValue(value: CellValue): string {
  if (value === null) {
    return "—";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "string") {
    return value;
  }
  if (!Number.isFinite(value)) {
    return "—";
  }
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    return String(value);
  }
  const [mantissa, exponent] = value.toPrecision(6).split("e");
  const trimmed = trimMantissa(mantissa);
  return exponent === undefined ? trimmed : `${trimmed}e${exponent}`;
}

export function countPlottableColumns(schema: TableSchema): number {
  return schema.columns.filter((column) => column.plottable === true).length;
}
