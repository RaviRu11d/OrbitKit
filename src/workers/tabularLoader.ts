/**
 * Shared tabular cache adapter: CSV, ECSV, Parquet, and VOTable expose the
 * same schema/page/column interface to the parse worker.
 */
import type { TablePage, TableSchema } from "../core/tableTypes";
import {
  parseCsvBlob,
  readCsvNumericColumn,
  readCsvRows,
  type CsvMetadata,
} from "../parsers/csvParser";
import {
  parseEcsvBlob,
  readEcsvNumericColumn,
  readEcsvRows,
  type EcsvSummary,
} from "../parsers/ecsvParser";
import {
  parseParquetBlob,
  readParquetNumericColumn,
  readParquetRows,
  type ParquetSummary,
} from "../parsers/parquetParser";
import {
  parseVotableBlob,
  readVotableNumericColumn,
  type ParsedVotableTable,
  type VotableSummary,
} from "../parsers/votableParser";

export type TabularMetadata = CsvMetadata | EcsvSummary | ParquetSummary;

export interface ActiveTable {
  readonly schema: TableSchema;
  getRows(startRow: number, count: number): TablePage | Promise<TablePage>;
  getNumericColumn(colIndex: number): Float64Array | Promise<Float64Array>;
}

export interface LoadedTable {
  table: ActiveTable;
  metadata: TabularMetadata;
}

export async function loadCsvTable(file: File): Promise<LoadedTable> {
  const parsed = await parseCsvBlob(file, file.name);
  return {
    metadata: parsed.metadata,
    table: {
      schema: parsed.schema,
      getRows: (start, count) => readCsvRows(parsed, start, count),
      getNumericColumn: (col) => readCsvNumericColumn(parsed, col),
    },
  };
}

export async function loadEcsvTable(file: File): Promise<LoadedTable> {
  const parsed = await parseEcsvBlob(file);
  return {
    metadata: parsed.metadata,
    table: {
      schema: parsed.schema,
      getRows: (start, count) => readEcsvRows(parsed, start, count),
      getNumericColumn: (col) => readEcsvNumericColumn(parsed, col),
    },
  };
}

export async function loadParquetTable(file: File): Promise<LoadedTable> {
  const parsed = await parseParquetBlob(file);
  return {
    metadata: parsed.metadata,
    table: {
      schema: parsed.schema,
      getRows: (start, count) => readParquetRows(parsed, start, count),
      getNumericColumn: (col) => readParquetNumericColumn(parsed, col),
    },
  };
}

export interface LoadedVotable {
  metadata: VotableSummary;
  tables: ActiveTable[];
}

/** Parse every TABLE in a VOTable document into paged ActiveTable handles. */
export async function loadVotableTables(file: File): Promise<LoadedVotable> {
  const parsed = await parseVotableBlob(file);
  const asActive = (table: ParsedVotableTable): ActiveTable => ({
    schema: table.schema,
    getRows: (start, count) => table.getRows(start, count),
    getNumericColumn: (col) => readVotableNumericColumn(table, col),
  });
  return { metadata: parsed.summary, tables: parsed.tables.map(asActive) };
}

/** Validate/fetch one table by index; throws a clear error when out of range. */
export function tableAt(
  tables: readonly ActiveTable[],
  tableIndex: number,
): ActiveTable {
  const table = tables[tableIndex];
  if (table === undefined) {
    throw new Error(
      `Table ${tableIndex} not found (file has ${tables.length} tables)`,
    );
  }
  return table;
}

/** Dispatch a routed tabular format; returns null for non-table formats. */
export async function loadTabularTable(
  format: string,
  file: File,
): Promise<LoadedTable | null> {
  if (format === "CSV") return loadCsvTable(file);
  if (format === "ECSV") return loadEcsvTable(file);
  if (format === "PARQUET") return loadParquetTable(file);
  return null;
}

export type { CsvMetadata, EcsvSummary, ParquetSummary, ParsedVotableTable, VotableSummary };
