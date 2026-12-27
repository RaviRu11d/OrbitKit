import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import {
  parseParquetBlob,
  readParquetNumericColumn,
  readParquetRows,
} from "../src/parsers/parquetParser";

type GoldenCell = number | string | boolean | null | GoldenCell[] | { [key: string]: GoldenCell };

interface GoldenColumn {
  index: number;
  name: string;
  arrowType: string;
  physicalType: string;
  logicalType: string;
  type: string;
  nullable: boolean;
  compression: string;
  unsafeInt64: boolean;
  kind: string;
  plottable: boolean;
}

interface GoldenPosition { row: number; column: number; name: string; value?: string; }
interface GoldenRow { row: number; values: GoldenCell[]; }

interface GoldenNumericColumn {
  index: number;
  name: string;
  finiteCount: number;
  nullCount: number;
  min: number | null;
  max: number | null;
  values: (number | null)[];
}

interface GoldenParquetFile {
  path: string;
  rowCount: number;
  columnCount: number;
  rowGroupCount: number;
  createdBy: string;
  codecs: string[];
  columns: GoldenColumn[];
  rows: GoldenRow[];
  nullPositions: GoldenPosition[];
  nonFinitePositions: GoldenPosition[];
  numericColumns: GoldenNumericColumn[];
}

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/parquet/pyarrow-parquet-golden.json", import.meta.url)),
    "utf8",
  ),
) as { schemaVersion: number; files: GoldenParquetFile[] };

const loadBytes = (relPath: string): Uint8Array =>
  new Uint8Array(readFileSync(resolve(REPO_ROOT, relPath)));
const toBlob = (relPath: string): Blob => new Blob([loadBytes(relPath)]);
const keyOf = (row: number, column: number): string => `${row}:${column}`;

function expectClose(actual: number, expected: number, context: string): void {
  expect(Number.isFinite(actual), `${context}: not finite (${actual})`).toBe(true);
  const tolerance = Math.max(1e-6, 1e-5 * Math.abs(expected));
  const difference = Math.abs(actual - expected);
  expect(
    difference,
    `${context}: ${actual} vs ${expected} (diff ${difference}, tol ${tolerance})`,
  ).toBeLessThanOrEqual(tolerance);
}

function expectSpecial(actual: unknown, special: string, context: string): void {
  if (special === "NaN") {
    expect(Number.isNaN(actual), `${context}: expected NaN`).toBe(true);
    return;
  }
  expect(actual, `${context}: expected ${special}`).toBe(
    special === "Infinity" ? Infinity : -Infinity,
  );
}

function expectCell(actual: unknown, expected: GoldenCell, context: string): void {
  if (expected === null) {
    expect(actual, `${context}: expected null`).toBeNull();
    return;
  }
  if (typeof expected === "number") {
    expect(typeof actual, `${context}: expected number`).toBe("number");
    expectClose(actual as number, expected, context);
    return;
  }
  if (typeof expected === "string" || typeof expected === "boolean") {
    expect(actual, context).toBe(expected);
    return;
  }
  // Nested lists, structs and maps are returned by OrbitKit as JSON strings.
  expect(typeof actual, `${context}: nested cell must be a JSON string`).toBe("string");
  expect(JSON.parse(actual as string), context).toEqual(expected);
}

function specialMap(positions: GoldenPosition[]): Map<string, string> {
  return new Map(positions.map((position) => [
    keyOf(position.row, position.column),
    position.value ?? "NaN",
  ]));
}

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "PyArrow Parquet golden reference: %s",
  (_filePath, file) => {
    it("matches metadata counts, codecs, column specs and schema plottability", async () => {
      const table = await parseParquetBlob(toBlob(file.path));
      expect(table.metadata).toMatchObject({
        format: "PARQUET",
        rowCount: file.rowCount,
        columnCount: file.columnCount,
        rowGroupCount: file.rowGroupCount,
        createdBy: file.createdBy,
        codecs: file.codecs,
      });
      expect(table.schema.rowCount).toBe(file.rowCount);
      expect(table.schema.columns.map((column) => column.name)).toEqual(
        file.columns.map((column) => column.name),
      );
      expect(table.metadata.columnSpecs).toEqual(
        file.columns.map((column) => ({
          name: column.name,
          type: column.type,
          physicalType: column.physicalType,
          logicalType: column.logicalType,
          nullable: column.nullable,
          compression: column.compression,
        })),
      );
      expect(
        table.schema.columns.map((column) => [column.name, column.kind, column.plottable]),
      ).toEqual(file.columns.map((column) => [column.name, column.kind, column.plottable]));
    });

    it("rows match every cell, null position, ISO temporal and nested JSON value", async () => {
      const table = await parseParquetBlob(toBlob(file.path));
      const page = await readParquetRows(table, 0, file.rowCount + 3);
      expect(page).toMatchObject({
        startRow: 0,
        rowCount: file.rowCount,
        totalRows: file.rowCount,
      });
      expect(page.rows).toHaveLength(file.rowCount);
      const specials = specialMap(file.nonFinitePositions);
      for (const expectedRow of file.rows) {
        const actualRow = page.rows[expectedRow.row];
        expect(actualRow, `row ${expectedRow.row}`).toHaveLength(file.columnCount);
        expectedRow.values.forEach((expected, columnIndex) => {
          const context = `${file.path} row ${expectedRow.row} ${file.columns[columnIndex].name}`;
          const special = specials.get(keyOf(expectedRow.row, columnIndex));
          if (special !== undefined) {
            expectSpecial(actualRow[columnIndex], special, context);
          } else {
            expectCell(actualRow[columnIndex], expected, context);
          }
        });
      }
      for (const position of file.nullPositions) {
        expect(
          page.rows[position.row][position.column],
          `${file.path} null row ${position.row} ${position.name}`,
        ).toBeNull();
      }
      for (const column of file.columns) {
        if (!column.unsafeInt64) continue;
        for (const row of page.rows) {
          const actual = row[column.index];
          if (actual !== null) {
            expect(typeof actual, `${file.path} ${column.name} unsafe int64 string`).toBe("string");
          }
        }
      }
    });

    it("numeric columns match values, NaN/null positions and rejection rules", async () => {
      const table = await parseParquetBlob(toBlob(file.path));
      const specials = specialMap(file.nonFinitePositions);
      for (const column of file.columns) {
        if (column.plottable) continue;
        const context = `${file.path} column ${column.name}`;
        await expect(readParquetNumericColumn(table, column.index), context)
          .rejects.toThrow(/not numeric/);
      }
      for (const expectedColumn of file.numericColumns) {
        const goldenColumn = file.columns[expectedColumn.index];
        const context = `${file.path} column ${expectedColumn.name}`;
        expect(goldenColumn.plottable, `${context} plottable`).toBe(true);
        const values = await readParquetNumericColumn(table, expectedColumn.index);
        expect(values).toHaveLength(file.rowCount);
        let finiteCount = 0;
        let minimum = Infinity;
        let maximum = -Infinity;
        for (let row = 0; row < file.rowCount; row++) {
          const actual = values[row];
          const expected = expectedColumn.values[row];
          const rowContext = `${context}[${row}]`;
          const special = specials.get(keyOf(row, expectedColumn.index));
          if (special !== undefined) {
            expectSpecial(actual, special, rowContext);
          } else if (expected === null) {
            expect(Number.isNaN(actual), `${rowContext}: expected NaN`).toBe(true);
          } else {
            expect(typeof expected, `${rowContext}: expected number`).toBe("number");
            expectClose(actual, expected as number, rowContext);
            finiteCount += 1;
            minimum = Math.min(minimum, actual);
            maximum = Math.max(maximum, actual);
          }
        }
        expect(finiteCount, `${context} finiteCount`).toBe(expectedColumn.finiteCount);
        expect(file.rowCount - finiteCount, `${context} nullCount`).toBe(expectedColumn.nullCount);
        if (expectedColumn.finiteCount > 0) {
          expectClose(minimum, expectedColumn.min as number, `${context} min`);
          expectClose(maximum, expectedColumn.max as number, `${context} max`);
        }
      }
      for (const position of file.nullPositions) {
        if (!file.columns[position.column].plottable) continue;
        const values = await readParquetNumericColumn(table, position.column);
        expect(
          Number.isNaN(values[position.row]),
          `${file.path} NaN row ${position.row} ${position.name}`,
        ).toBe(true);
      }
    });

    it("routeFile identifies the fixture as PARQUET", async () => {
      const route = await routeFile(new File([loadBytes(file.path)], basename(file.path)));
      expect(route.format, file.path).toBe("PARQUET");
    });
  },
);
