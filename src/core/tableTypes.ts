/**
 * Format-agnostic table contract shared by parsers, workers and viewers.
 *
 * FITS/CSV specifics (byte offsets, TFORM, TSCAL/TZERO, TNULL) stay inside the
 * parsers; the UI consumes only these types. See docs/phase-2.md.
 */

/** How a column's cells should be presented and whether it can be plotted. */
export type ColumnKind = "number" | "string" | "boolean" | "vector" | "unsupported";

/** Display metadata for one table column. */
export interface TableColumnMeta {
  /** 0-based position within the row. */
  index: number;
  /** Column name. */
  name: string;
  /** Physical unit, or "" when unknown. */
  unit: string;
  /** Presentation kind. */
  kind: ColumnKind;
  /** True when the column can feed the 2D plotter. */
  plottable: boolean;
}

/** Shape of a table: how many rows and what the columns are. */
export interface TableSchema {
  rowCount: number;
  columns: TableColumnMeta[];
}

/** One cell value; null means missing / NaN / TNULL. */
export type CellValue = number | string | boolean | null;

/** A paged window of decoded rows. */
export interface TablePage {
  startRow: number;
  rowCount: number;
  totalRows: number;
  rows: CellValue[][];
}

/** Row-page and column access supplied by the worker or another table source. */
export interface TableDataSource {
  label?: string;
  getPage(startRow: number, count: number): Promise<TablePage>;
  getColumn(colIndex: number): Promise<Float64Array>;
}
