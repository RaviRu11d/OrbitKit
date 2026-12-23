import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { scanHdus } from "../src/parsers/fitsHdus";
import { readPreview } from "../src/parsers/fitsPreview";
import { readSpectrum1D } from "../src/parsers/fitsPixels";
import {
  parseFitsTableSchema,
  readFitsNumericColumn,
  readFitsTableRows,
} from "../src/parsers/fitsTable";
import { parseWcs, pixelToSky } from "../src/utils/wcs";

interface GoldenPixel {
  x: number;
  y: number;
  value: number | null;
}

interface GoldenWcsPoint {
  x: number;
  y: number;
  raDeg: number;
  decDeg: number;
}

interface GoldenSpectrum {
  length: number;
  finiteCount: number;
  samples: { index: number; value: number | null }[];
  linearWcs?: {
    crpix1: number;
    crval1: number;
    cdelt1: number;
    ctype1: string;
    cunit1: string;
    axis: { index: number; value: number }[];
  };
}

interface GoldenCube {
  shape: number[];
  slices: { slice: number; x: number; y: number; value: number | null }[];
}

interface GoldenColumn {
  index: number;
  name: string;
  unit: string;
  format: string;
}

interface GoldenTable {
  rowCount: number;
  columns: GoldenColumn[];
  rows: { row: number; values: (number | string | boolean | null | unknown[])[] }[];
  numericColumns: {
    index: number;
    name: string;
    finiteCount: number;
    nullCount: number;
    min: number | null;
    max: number | null;
    samples: { row: number; value: number | null }[];
  }[];
}

interface GoldenHdu {
  index: number;
  name: string;
  kind: string;
  bitpix: number | null;
  axes: number[];
  min?: number | null;
  max?: number | null;
  finiteCount?: number;
  pixels?: GoldenPixel[];
  wcs?: { points: GoldenWcsPoint[] };
  spectrum?: GoldenSpectrum;
  cube?: GoldenCube;
  table?: GoldenTable;
}

interface GoldenFile {
  path: string;
  hdus: GoldenHdu[];
}

interface GoldenDocument {
  schemaVersion: number;
  files: GoldenFile[];
}

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/astropy-golden.json", import.meta.url)),
    "utf8",
  ),
) as GoldenDocument;

function loadBlob(relPath: string): Blob {
  return new Blob([readFileSync(resolve(REPO_ROOT, relPath))]);
}

function expectClose(actual: number, expected: number, context: string): void {
  expect(Number.isFinite(actual), `${context}: not finite (${actual})`).toBe(true);
  const tolerance = Math.max(1e-6, 1e-5 * Math.abs(expected));
  const difference = Math.abs(actual - expected);
  expect(
    difference,
    `${context}: ${actual} vs ${expected} (diff ${difference}, tol ${tolerance})`,
  ).toBeLessThanOrEqual(tolerance);
}

function countFinite(values: ArrayLike<number>): number {
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    if (Number.isFinite(values[i])) count += 1;
  }
  return count;
}

function expectCell(
  actual: unknown,
  expected: number | string | boolean | null,
  context: string,
): void {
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

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "Astropy golden reference: %s",
  (_filePath, file) => {
    it("scanHdus matches HDU count, kind, bitpix and axes", async () => {
      const hdus = await scanHdus(loadBlob(file.path));
      expect(hdus).toHaveLength(file.hdus.length);
      for (const goldenHdu of file.hdus) {
        const hdu = hdus[goldenHdu.index];
        const context = `${file.path} HDU ${goldenHdu.index}`;
        expect(hdu, context).toBeDefined();
        expect(hdu.kind, context).toBe(goldenHdu.kind);
        expect(hdu.bitpix, context).toBe(goldenHdu.bitpix);
        expect(hdu.axes, context).toEqual(goldenHdu.axes);
      }
    });

    it("image previews and WCS match Astropy pixels and sky coordinates", async () => {
      const blob = loadBlob(file.path);
      const hdus = await scanHdus(blob);

      for (const goldenHdu of file.hdus) {
        const hdu = hdus[goldenHdu.index];
        const context = `${file.path} HDU ${goldenHdu.index}`;

        if (goldenHdu.pixels !== undefined && goldenHdu.finiteCount !== undefined) {
          const maxDim = Math.max(goldenHdu.axes[0] ?? 0, goldenHdu.axes[1] ?? 0);
          const preview = await readPreview(blob, hdu, maxDim);
          expect(preview.step, context).toBe(1);
          expect(preview.width, context).toBe(goldenHdu.axes[0]);
          expect(preview.height, context).toBe(goldenHdu.axes[1]);
          expect(countFinite(preview.data), `${context} finiteCount`).toBe(
            goldenHdu.finiteCount,
          );

          if (goldenHdu.finiteCount === 0) {
            expect(preview.min, `${context} empty min`).toBe(0);
            expect(preview.max, `${context} empty max`).toBe(1);
          } else {
            expectClose(preview.min, goldenHdu.min as number, `${context} min`);
            expectClose(preview.max, goldenHdu.max as number, `${context} max`);
          }

          for (const pixel of goldenHdu.pixels) {
            const actual = preview.data[pixel.y * preview.width + pixel.x];
            const pixelContext = `${context} pixel (${pixel.x}, ${pixel.y})`;
            if (pixel.value === null) {
              expect(Number.isNaN(actual), `${pixelContext}: expected NaN`).toBe(true);
            } else {
              expectClose(actual, pixel.value, pixelContext);
            }
          }
        }

        if (goldenHdu.wcs !== undefined) {
          const parsed = parseWcs(hdu.cards);
          expect(parsed.status, `${context} WCS status`).toBe("ok");
          if (parsed.status !== "ok") continue;
          for (const point of goldenHdu.wcs.points) {
            const pointContext = `${context} WCS (${point.x}, ${point.y})`;
            // OrbitKit's pixelToSky uses 1-based FITS pixel coordinates;
            // Astropy golden points are 0-based.
            const sky = pixelToSky(parsed.wcs, point.x + 1, point.y + 1);
            expect(sky, `${pointContext}: null sky`).not.toBeNull();
            if (sky === null) continue;
            const rawRa = Math.abs(sky.lon - point.raDeg);
            const deltaRa = Math.min(rawRa, Math.abs(360 - rawRa));
            expect(
              deltaRa,
              `${pointContext}: RA ${sky.lon} vs ${point.raDeg}`,
            ).toBeLessThanOrEqual(1e-4);
            expect(
              Math.abs(sky.lat - point.decDeg),
              `${pointContext}: Dec ${sky.lat} vs ${point.decDeg}`,
            ).toBeLessThanOrEqual(1e-4);
          }
        }

        if (goldenHdu.spectrum !== undefined) {
          const spectrum = await readSpectrum1D(blob, hdu, hdu.cards);
          expect(spectrum.length, `${context} spectrum length`).toBe(
            goldenHdu.spectrum.length,
          );
          expect(countFinite(spectrum.values), `${context} spectrum finite`).toBe(
            goldenHdu.spectrum.finiteCount,
          );
          for (const sample of goldenHdu.spectrum.samples) {
            const actual = spectrum.values[sample.index];
            const sampleContext = `${context} spectrum[${sample.index}]`;
            if (sample.value === null) {
              expect(Number.isNaN(actual), `${sampleContext}: expected NaN`).toBe(true);
            } else {
              expectClose(actual, sample.value, sampleContext);
            }
          }
          if (goldenHdu.spectrum.linearWcs !== undefined) {
            for (const point of goldenHdu.spectrum.linearWcs.axis) {
              expectClose(
                spectrum.axis[point.index],
                point.value,
                `${context} spectrum axis[${point.index}]`,
              );
            }
          } else {
            for (let i = 0; i < spectrum.length; i++) {
              expect(spectrum.axis[i], `${context} pixel axis[${i}]`).toBe(i + 1);
            }
          }
        }

        if (goldenHdu.cube !== undefined) {
          const maxDim = Math.max(goldenHdu.axes[0] ?? 0, goldenHdu.axes[1] ?? 0);
          for (const slice of goldenHdu.cube.slices) {
            const preview = await readPreview(blob, hdu, maxDim, slice.slice);
            expect(preview.step, `${context} slice ${slice.slice}`).toBe(1);
            const actual = preview.data[slice.y * preview.width + slice.x];
            const sliceContext = `${context} slice ${slice.slice} (${slice.x}, ${slice.y})`;
            if (slice.value === null) {
              expect(Number.isNaN(actual), `${sliceContext}: expected NaN`).toBe(true);
            } else {
              expectClose(actual, slice.value, sliceContext);
            }
          }
        }
      }
    });

    it("table schema, rows and numeric columns match Astropy", async () => {
      const blob = loadBlob(file.path);
      const hdus = await scanHdus(blob);

      for (const goldenHdu of file.hdus) {
        if (goldenHdu.table === undefined) continue;
        const hdu = hdus[goldenHdu.index];
        const context = `${file.path} HDU ${goldenHdu.index}`;
        const schema = parseFitsTableSchema(hdu, hdu.cards);
        const table = goldenHdu.table;

        expect(schema.rowCount, `${context} rowCount`).toBe(table.rowCount);
        expect(schema.columns.map((column) => column.name), `${context} names`).toEqual(
          table.columns.map((column) => column.name),
        );
        expect(schema.columns.map((column) => column.unit), `${context} units`).toEqual(
          table.columns.map((column) => column.unit),
        );

        for (const goldenRow of table.rows) {
          const page = await readFitsTableRows(blob, hdu, schema, goldenRow.row, 1);
          expect(page.rows, `${context} row ${goldenRow.row}`).toHaveLength(1);
          const row = page.rows[0];
          for (let col = 0; col < table.columns.length; col++) {
            const cell = schema.columns[col];
            const expected = goldenRow.values[col];
            if (cell.kind === "vector" || cell.kind === "unsupported") continue;
            if (Array.isArray(expected)) continue;
            expectCell(
              row[col],
              expected,
              `${context} row ${goldenRow.row} col ${col} (${cell.name})`,
            );
          }
        }

        for (const goldenColumn of table.numericColumns) {
          const columnContext = `${context} numeric column ${goldenColumn.name}`;
          const values = await readFitsNumericColumn(
            blob,
            hdu,
            schema,
            goldenColumn.index,
          );
          expect(values.length, `${columnContext} length`).toBe(table.rowCount);
          expect(countFinite(values), `${columnContext} finiteCount`).toBe(
            goldenColumn.finiteCount,
          );
          const nanCount = Array.from(values).filter(Number.isNaN).length;
          expect(nanCount, `${columnContext} nullCount`).toBe(goldenColumn.nullCount);

          if (goldenColumn.finiteCount === 0) {
            expect(Array.from(values).every(Number.isNaN), columnContext).toBe(true);
          } else {
            const finite = Array.from(values).filter(Number.isFinite);
            expectClose(
              Math.min(...finite),
              goldenColumn.min as number,
              `${columnContext} min`,
            );
            expectClose(
              Math.max(...finite),
              goldenColumn.max as number,
              `${columnContext} max`,
            );
          }

          for (const sample of goldenColumn.samples) {
            const actual = values[sample.row];
            const sampleContext = `${columnContext}[${sample.row}]`;
            if (sample.value === null) {
              expect(Number.isNaN(actual), `${sampleContext}: expected NaN`).toBe(true);
            } else {
              expectClose(actual, sample.value, sampleContext);
            }
          }
        }
      }
    });
  },
);
