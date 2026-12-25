import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import {
  parseEcsv,
  parseEcsvBlob,
  readEcsvNumericColumn,
  readEcsvRows,
} from "../src/parsers/ecsvParser";

type GoldenScalar = number | string | boolean | null;
type GoldenCell = GoldenScalar | GoldenScalar[];

interface GoldenColumn {
  index: number;
  name: string;
  datatype: string;
  subtype: string | null;
  unit: string;
  description: string;
  unsafeInt64: boolean;
}

interface GoldenPosition {
  row: number;
  column: number;
  name: string;
}

interface GoldenRow {
  row: number;
  values: GoldenCell[];
}

interface GoldenNumericColumn {
  index: number;
  name: string;
  finiteCount: number;
  nullCount: number;
  min: number | string | null;
  max: number | string | null;
  values: (number | string | null)[];
}

interface GoldenEcsvFile {
  path: string;
  rowCount: number;
  columnCount: number;
  columns: GoldenColumn[];
  meta: { key: string; value: string }[];
  maskedPositions: GoldenPosition[];
  nanPositions: GoldenPosition[];
  rows: GoldenRow[];
  numericColumns: GoldenNumericColumn[];
}

interface GoldenEcsvDocument {
  schemaVersion: number;
  files: GoldenEcsvFile[];
}

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/ecsv_golden/astropy-ecsv-golden.json", import.meta.url)),
    "utf8",
  ),
) as GoldenEcsvDocument;

const loadBytes = (relPath: string): Uint8Array =>
  new Uint8Array(readFileSync(resolve(REPO_ROOT, relPath)));
const toBlob = (relPath: string): Blob => new Blob([loadBytes(relPath)]);

function expectClose(actual: number, expected: number, context: string): void {
  expect(Number.isFinite(actual), `${context}: not finite (${actual})`).toBe(true);
  const tolerance = Math.max(1e-6, 1e-5 * Math.abs(expected));
  const difference = Math.abs(actual - expected);
  expect(
    difference,
    `${context}: ${actual} vs ${expected} (diff ${difference}, tol ${tolerance})`,
  ).toBeLessThanOrEqual(tolerance);
}

function expectScalar(actual: unknown, expected: GoldenScalar, context: string): void {
  if (expected === null) {
    expect(actual, `${context}: expected null`).toBeNull();
    return;
  }
  if (typeof expected === "number") {
    expect(typeof actual, `${context}: expected number, got ${typeof actual}`).toBe("number");
    expectClose(actual as number, expected, context);
    return;
  }
  expect(actual, context).toBe(expected);
}

function expectCell(actual: unknown, expected: GoldenCell, context: string): void {
  if (!Array.isArray(expected)) {
    expectScalar(actual, expected, context);
    return;
  }
  expect(typeof actual, `${context}: array cell must be a JSON string`).toBe("string");
  const parsed: unknown = JSON.parse(actual as string);
  expect(Array.isArray(parsed), `${context}: parsed array`).toBe(true);
  const values = parsed as unknown[];
  expect(values.length, `${context}: array length`).toBe(expected.length);
  values.forEach((item, i) => expectScalar(item, expected[i], `${context}[${i}]`));
}

const NUMERIC_DATATYPE = /^(?:u?int(?:8|16|32|64)|float(?:16|32|64))$/;

function expectedColumn(column: GoldenColumn): { kind: string; plottable: boolean } {
  if (column.datatype === "bool") return { kind: "boolean", plottable: false };
  if (column.subtype !== null || column.datatype === "string") {
    return { kind: "string", plottable: false };
  }
  if (!NUMERIC_DATATYPE.test(column.datatype)) return { kind: "string", plottable: false };
  if (column.unsafeInt64) return { kind: "string", plottable: false };
  return { kind: "number", plottable: true };
}

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "Astropy ECSV golden reference: %s",
  (_filePath, file) => {
    it("matches column schema, units, descriptions and flattened meta", async () => {
      const bytes = loadBytes(file.path);
      const fromText = parseEcsv(new TextDecoder().decode(bytes));
      const fromBlob = await parseEcsvBlob(new Blob([bytes]));

      for (const table of [fromText, fromBlob]) {
        expect(table.schema.rowCount).toBe(file.rowCount);
        expect(table.metadata.rowCount).toBe(file.rowCount);
        expect(table.metadata.columnCount).toBe(file.columnCount);
        expect(table.schema.columns.map((c) => c.name)).toEqual(
          file.columns.map((c) => c.name),
        );
        expect(table.metadata.columnSpecs).toEqual(
          file.columns.map(({ name, datatype, unit, description }) => ({
            name,
            datatype,
            unit,
            description,
          })),
        );
        expect(table.schema.columns.map((c) => c.unit)).toEqual(file.columns.map((c) => c.unit));
        expect(table.metadata.tableMeta).toEqual(file.meta);
        for (const column of file.columns) {
          const actual = table.schema.columns[column.index];
          const expected = expectedColumn(column);
          expect(actual.kind, `column ${column.name} kind`).toBe(expected.kind);
          expect(actual.plottable, `column ${column.name} plottable`).toBe(expected.plottable);
        }
      }
    });

    it("readEcsvRows matches Astropy cell values, strings and null positions", async () => {
      const table = await parseEcsvBlob(toBlob(file.path));
      const page = readEcsvRows(table, 0, file.rowCount + 3);
      expect(page).toMatchObject({
        startRow: 0,
        rowCount: file.rowCount,
        totalRows: file.rowCount,
      });
      expect(page.rows).toHaveLength(file.rowCount);
      for (const goldenRow of file.rows) {
        const actualRow = page.rows[goldenRow.row];
        expect(actualRow, `row ${goldenRow.row}`).toBeDefined();
        expect(actualRow).toHaveLength(file.columnCount);
        for (const column of file.columns) {
          expectCell(
            actualRow[column.index],
            goldenRow.values[column.index],
            `${file.path} row ${goldenRow.row} ${column.name}`,
          );
        }
      }
      for (const position of [...file.maskedPositions, ...file.nanPositions]) {
        expect(
          page.rows[position.row][position.column],
          `${file.path} null row ${position.row} ${position.name}`,
        ).toBeNull();
      }
    });

    it("readEcsvNumericColumn matches finite ranges and mask/NaN positions", async () => {
      const table = await parseEcsvBlob(toBlob(file.path));
      for (const goldenColumn of file.numericColumns) {
        const context = `${file.path} numeric column ${goldenColumn.name}`;
        const column = table.schema.columns[goldenColumn.index];
        if (file.columns[goldenColumn.index].unsafeInt64) {
          expect(column.plottable, `${context} is non-plottable`).toBe(false);
          expect(
            () => readEcsvNumericColumn(table, goldenColumn.index),
            context,
          ).toThrow(/not numeric/);
          continue;
        }
        expect(column.plottable, `${context} plottable`).toBe(true);
        const values = readEcsvNumericColumn(table, goldenColumn.index);
        expect(values).toHaveLength(file.rowCount);
        let finiteCount = 0;
        let minimum = Infinity;
        let maximum = -Infinity;
        for (let row = 0; row < file.rowCount; row++) {
          const expected = goldenColumn.values[row];
          const actual = values[row];
          if (expected === null) {
            expect(Number.isNaN(actual), `${context}[${row}] expected NaN`).toBe(true);
          } else {
            expect(typeof expected, `${context}[${row}] expected number`).toBe("number");
            expectClose(actual, expected as number, `${context}[${row}]`);
            finiteCount += 1;
            minimum = Math.min(minimum, actual);
            maximum = Math.max(maximum, actual);
          }
        }
        expect(finiteCount, `${context} finiteCount`).toBe(goldenColumn.finiteCount);
        expect(file.rowCount - finiteCount, `${context} nullCount`).toBe(goldenColumn.nullCount);
        if (goldenColumn.finiteCount > 0) {
          expectClose(minimum, goldenColumn.min as number, `${context} min`);
          expectClose(maximum, goldenColumn.max as number, `${context} max`);
        }
      }
      for (const position of [...file.maskedPositions, ...file.nanPositions]) {
        if (!table.schema.columns[position.column].plottable) continue;
        const values = readEcsvNumericColumn(table, position.column);
        expect(
          Number.isNaN(values[position.row]),
          `${file.path} NaN row ${position.row} ${position.name}`,
        ).toBe(true);
      }
    });

    it("routeFile identifies the fixture as ECSV", async () => {
      const route = await routeFile(new File([loadBytes(file.path)], basename(file.path)));
      expect(route.format, file.path).toBe("ECSV");
    });
  },
);
