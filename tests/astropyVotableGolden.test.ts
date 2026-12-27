import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import {
  parseVotableBlob,
  readVotableNumericColumn,
} from "../src/parsers/votableParser";

type GoldenScalar = number | string | boolean | null;

interface GoldenField {
  name: string;
  id: string | null;
  datatype: string;
  arraysize: string;
  unit: string;
  ucd: string;
  utype: string;
  xtype: string;
  description: string;
}

interface GoldenPosition { row: number; column: number; name: string; value?: string; }
interface GoldenRow { row: number; values: GoldenScalar[]; }

interface GoldenNumericColumn {
  index: number;
  name: string;
  unsafeLong: boolean;
  finiteCount: number;
  nullCount: number;
  min: number | string | null;
  max: number | string | null;
  values: (number | string | null)[];
}

interface GoldenTable {
  index: number;
  name: string | null;
  id: string | null;
  encoding: string;
  rowCount: number;
  columnCount: number;
  fields: GoldenField[];
  rows: GoldenRow[];
  maskedPositions: GoldenPosition[];
  nonFinitePositions: GoldenPosition[];
  numericColumns: GoldenNumericColumn[];
}

interface GoldenVotableFile {
  path: string;
  version: string;
  tableCount: number;
  tables: GoldenTable[];
}

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/votable/astropy-votable-golden.json", import.meta.url)),
    "utf8",
  ),
) as { schemaVersion: number; files: GoldenVotableFile[] };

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

function expectCell(actual: unknown, expected: GoldenScalar, context: string): void {
  if (expected === null) {
    expect(actual, `${context}: expected null`).toBeNull();
    return;
  }
  if (typeof expected === "number") {
    expect(typeof actual, `${context}: expected number`).toBe("number");
    expectClose(actual as number, expected, context);
    return;
  }
  expect(actual, context).toBe(expected);
}

function specialMap(positions: GoldenPosition[]): Map<string, string> {
  return new Map(positions.map((position) => [
    keyOf(position.row, position.column),
    position.value ?? "NaN",
  ]));
}

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "Astropy VOTable golden reference: %s",
  (_filePath, file) => {
    it("matches version, table order, encodings, fields and counts", async () => {
      const parsed = await parseVotableBlob(toBlob(file.path));
      expect(parsed.version).toBe(file.version);
      expect(parsed.summary.version).toBe(file.version);
      expect(parsed.tables).toHaveLength(file.tableCount);
      expect(parsed.summary.tables).toHaveLength(file.tableCount);
      for (const expectedTable of file.tables) {
        const actual = parsed.tables[expectedTable.index];
        const summary = actual.summary;
        expect(summary.index, file.path).toBe(expectedTable.index);
        expect(summary.name, file.path).toBe(
          expectedTable.name ?? `Table ${expectedTable.index + 1}`,
        );
        expect(summary.id, file.path).toBe(expectedTable.id ?? "");
        expect(summary.encoding, file.path).toBe(expectedTable.encoding);
        expect(summary.rowCount, file.path).toBe(expectedTable.rowCount);
        expect(summary.columnCount, file.path).toBe(expectedTable.columnCount);
        expect(actual.schema.rowCount, file.path).toBe(expectedTable.rowCount);
        expect(summary.fields).toHaveLength(expectedTable.fields.length);
        expectedTable.fields.forEach((expectedField, fieldIndex) => {
          expect(summary.fields[fieldIndex], `${file.path} field ${expectedField.name}`).toEqual({
            ...expectedField,
            id: expectedField.id ?? "",
          });
        });
        expect(actual.schema.columns.map((column) => column.name)).toEqual(
          expectedTable.fields.map((field) => field.name),
        );
        expect(actual.schema.columns.map((column) => column.unit)).toEqual(
          expectedTable.fields.map((field) => field.unit),
        );
      }
    });

    it("table rows match golden cells, bad-value nulls and Infinity positions", async () => {
      const parsed = await parseVotableBlob(toBlob(file.path));
      for (const expectedTable of file.tables) {
        const table = parsed.tables[expectedTable.index];
        const page = table.getRows(0, expectedTable.rowCount + 3);
        expect(page).toMatchObject({
          startRow: 0,
          rowCount: expectedTable.rowCount,
          totalRows: expectedTable.rowCount,
        });
        expect(page.rows).toHaveLength(expectedTable.rowCount);
        const specials = specialMap(expectedTable.nonFinitePositions);
        for (const expectedRow of expectedTable.rows) {
          const actualRow = page.rows[expectedRow.row];
          expect(actualRow, `row ${expectedRow.row}`).toHaveLength(expectedTable.columnCount);
          expectedRow.values.forEach((expected, columnIndex) => {
            const context = `${file.path} table ${expectedTable.index} row ${expectedRow.row} ` +
              `${expectedTable.fields[columnIndex].name}`;
            const special = specials.get(keyOf(expectedRow.row, columnIndex));
            if (special !== undefined) {
              expectSpecial(actualRow[columnIndex], special, context);
            } else {
              expectCell(actualRow[columnIndex], expected, context);
            }
          });
        }
        for (const position of expectedTable.maskedPositions) {
          expect(
            page.rows[position.row][position.column],
            `${file.path} null row ${position.row} ${position.name}`,
          ).toBeNull();
        }
      }
    });

    it("numeric columns match values, NaN/null positions and rejection rules", async () => {
      const parsed = await parseVotableBlob(toBlob(file.path));
      for (const expectedTable of file.tables) {
        const table = parsed.tables[expectedTable.index];
        const numericByIndex = new Map(
          expectedTable.numericColumns.map((column) => [column.index, column]),
        );
        const specials = specialMap(expectedTable.nonFinitePositions);
        for (const [columnIndex, field] of expectedTable.fields.entries()) {
          const expectedNumeric = numericByIndex.get(columnIndex);
          if (expectedNumeric !== undefined && !expectedNumeric.unsafeLong) continue;
          const context = `${file.path} table ${expectedTable.index} column ${field.name}`;
          expect(table.schema.columns[columnIndex].plottable, `${context} non-plottable`).toBe(false);
          expect(
            () => readVotableNumericColumn(table, columnIndex),
            context,
          ).toThrow(/not numeric/);
        }
        for (const expectedColumn of expectedTable.numericColumns) {
          if (expectedColumn.unsafeLong) continue;
          const context = `${file.path} table ${expectedTable.index} column ${expectedColumn.name}`;
          expect(table.schema.columns[expectedColumn.index].plottable, `${context} plottable`).toBe(true);
          const values = readVotableNumericColumn(table, expectedColumn.index);
          expect(values).toHaveLength(expectedTable.rowCount);
          let finiteCount = 0;
          let minimum = Infinity;
          let maximum = -Infinity;
          for (let row = 0; row < expectedTable.rowCount; row++) {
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
          expect(expectedTable.rowCount - finiteCount, `${context} nullCount`)
            .toBe(expectedColumn.nullCount);
          if (expectedColumn.finiteCount > 0) {
            expectClose(minimum, expectedColumn.min as number, `${context} min`);
            expectClose(maximum, expectedColumn.max as number, `${context} max`);
          }
        }
        for (const position of expectedTable.maskedPositions) {
          if (!table.schema.columns[position.column].plottable) continue;
          const values = readVotableNumericColumn(table, position.column);
          expect(
            Number.isNaN(values[position.row]),
            `${file.path} NaN row ${position.row} ${position.name}`,
          ).toBe(true);
        }
      }
    });

    it("routeFile identifies the fixture as VOTABLE", async () => {
      const route = await routeFile(new File([loadBytes(file.path)], basename(file.path)));
      expect(route.format, file.path).toBe("VOTABLE");
    });
  },
);
