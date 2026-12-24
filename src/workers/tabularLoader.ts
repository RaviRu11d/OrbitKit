/**
 * Shared CSV/ECSV tabular cache adapter: both formats expose the same
 * schema/page/column interface to the parse worker.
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

export interface ActiveTable {
  readonly schema: TableSchema;
  getRows(startRow: number, count: number): TablePage;
  getNumericColumn(colIndex: number): Float64Array;
}

export async function loadCsvTable(
  file: File,
): Promise<{ table: ActiveTable; metadata: CsvMetadata }> {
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

export async function loadEcsvTable(
  file: File,
): Promise<{ table: ActiveTable; metadata: EcsvSummary }> {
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
