import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import { pixelToGeo, type GeoTiffAffine } from "../src/parsers/geotiffGeo";
import { openGeoTiff, readGeoTiffBand } from "../src/parsers/geotiffParser";

type GoldenNumber = number | "NaN" | "Inf" | "-Inf";

interface GoldenPoint { col: number; row: number; x: number; y: number; }
interface GoldenBand {
  index: number;
  values: GoldenNumber[];
  maskedPositions: number[];
  finiteCount: number;
  min: number | null;
  max: number | null;
}
interface GoldenIfd {
  index: number;
  width: number;
  height: number;
  samplesPerPixel: number;
  dtype: string;
  compression: string;
  isOverview: boolean;
  georeferenceInherited: boolean;
  gdalNoData: number | "NaN" | "Inf" | "-Inf" | null;
  gdalNoDataText: string | null;
  modelType: string;
  epsg: number | null;
  geographicEpsg: number | null;
  projectedEpsg: number | null;
  citation: string | null;
  pixelIsPoint: boolean;
  transform: GeoTiffAffine | null;
  bounds: [number, number, number, number] | null;
  referencePoints: GoldenPoint[];
  bands: GoldenBand[];
}
interface GoldenGeoTiffFile { path: string; ifdCount: number; ifds: GoldenIfd[]; }

interface TestFileReaderShape {
  result: ArrayBuffer | null;
  onload: (() => void) | null;
  onerror: ((error: unknown) => void) | null;
  onabort: ((error: unknown) => void) | null;
  readAsArrayBuffer(blob: Blob): void;
}

/** Minimal browser FileReader for Node; geotiff's fromBlob reads Blob slices. */
class TestFileReader implements TestFileReaderShape {
  result: ArrayBuffer | null = null;
  onload: (() => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onabort: ((error: unknown) => void) | null = null;
  readAsArrayBuffer(blob: Blob): void {
    blob.arrayBuffer().then(
      (buffer) => { this.result = buffer; this.onload?.(); },
      (error: unknown) => this.onerror?.(error),
    );
  }
}

const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader;
beforeAll(() => { (globalThis as { FileReader?: unknown }).FileReader = TestFileReader; });
afterAll(() => {
  if (originalFileReader === undefined) delete (globalThis as { FileReader?: unknown }).FileReader;
  else (globalThis as { FileReader?: unknown }).FileReader = originalFileReader;
});

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/geotiff/tifffile-geotiff-golden.json", import.meta.url)),
    "utf8",
  ),
) as { schemaVersion: number; files: GoldenGeoTiffFile[] };

const loadBytes = (relPath: string): Uint8Array =>
  new Uint8Array(readFileSync(resolve(REPO_ROOT, relPath)));
const toBlob = (relPath: string): Blob => new Blob([loadBytes(relPath)]);
const normalizeDtype = (dtype: string): string => dtype.toLowerCase().replace(/\s+/g, "");

function decodeNumber(value: GoldenNumber): number {
  if (typeof value === "number") return value;
  if (value === "NaN") return NaN;
  return value === "Inf" ? Infinity : -Infinity;
}

function expectClose(actual: number, expected: number, context: string): void {
  const tolerance = Math.max(1e-6, 1e-5 * Math.abs(expected));
  const difference = Math.abs(actual - expected);
  expect(
    difference,
    `${context}: ${actual} vs ${expected} (diff ${difference}, tol ${tolerance})`,
  ).toBeLessThanOrEqual(tolerance);
}

function expectOptionalClose(
  actual: number | null, expected: number | "NaN" | "Inf" | "-Inf" | null, context: string,
): void {
  if (expected === null) {
    expect(actual, `${context}: expected null`).toBeNull();
    return;
  }
  expect(actual, `${context}: expected number`).not.toBeNull();
  const wanted = decodeNumber(expected);
  if (Number.isNaN(wanted)) {
    expect(Number.isNaN(actual), `${context}: expected NaN`).toBe(true);
  } else {
    expectClose(actual as number, wanted, context);
  }
}

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "tifffile GeoTIFF golden reference: %s",
  (_filePath, file) => {
    it("matches IFD metadata, CRS, affine transform, bounds and pixelToGeo points", async () => {
      const handle = await openGeoTiff(toBlob(file.path));
      const { summary } = handle;
      expect(summary.ifds).toHaveLength(file.ifdCount);
      expect(summary.bands).toBe(file.ifds.reduce((sum, ifd) => sum + ifd.samplesPerPixel, 0));
      for (const expected of file.ifds) {
        const actual = summary.ifds[expected.index];
        const context = `${file.path} IFD ${expected.index}`;
        expect(actual.width, `${context} width`).toBe(expected.width);
        expect(actual.height, `${context} height`).toBe(expected.height);
        expect(actual.samplesPerPixel, `${context} samples`).toBe(expected.samplesPerPixel);
        expect(normalizeDtype(actual.dataType), `${context} dtype`).toBe(normalizeDtype(expected.dtype));
        expect(actual.compression, `${context} compression`).toBe(expected.compression);
        expect(actual.role === "overview", `${context} overview`).toBe(expected.isOverview);
        expect(actual.georeferenceInherited, `${context} inherited`).toBe(expected.georeferenceInherited);
        expect(actual.modelType, `${context} modelType`).toBe(expected.modelType);
        expect(actual.geoKeys.epsg, `${context} epsg`).toBe(expected.epsg);
        expect(actual.geoKeys.geographicEpsg, `${context} geographicEpsg`).toBe(expected.geographicEpsg);
        expect(actual.geoKeys.projectedEpsg, `${context} projectedEpsg`).toBe(expected.projectedEpsg);
        expect(actual.geoKeys.citation, `${context} citation`).toBe(expected.citation);
        expect(actual.geoKeys.pixelIsPoint, `${context} pixelIsPoint`).toBe(expected.pixelIsPoint);
        expect(actual.gdalNoDataText, `${context} NoData text`).toBe(expected.gdalNoDataText);
        expectOptionalClose(actual.gdalNoData, expected.gdalNoData, `${context} NoData`);

        if (expected.transform === null) {
          expect(actual.transform, `${context} transform`).toBeNull();
        } else {
          expect(actual.transform, `${context} transform`).not.toBeNull();
          for (const key of ["a", "b", "c", "d", "e", "f"] as const) {
            expectClose(actual.transform![key], expected.transform[key], `${context} transform.${key}`);
          }
        }
        if (expected.bounds === null) {
          expect(actual.bounds, `${context} bounds`).toBeNull();
        } else {
          expect(actual.bounds, `${context} bounds`).not.toBeNull();
          expected.bounds.forEach((value, index) => {
            expectClose(actual.bounds![index], value, `${context} bounds[${index}]`);
          });
        }
        for (const point of expected.referencePoints) {
          expect(actual.transform, `${context} ${point.col},${point.row}`).not.toBeNull();
          const mapped = pixelToGeo(actual.transform!, point.col, point.row);
          expectClose(mapped.x, point.x, `${context} x(${point.col},${point.row})`);
          expectClose(mapped.y, point.y, `${context} y(${point.col},${point.row})`);
        }
      }
    });

    it("decodes every band with NaN masking, finite counts and min/max parity", async () => {
      const handle = await openGeoTiff(toBlob(file.path));
      for (const expectedIfd of file.ifds) {
        for (const expectedBand of expectedIfd.bands) {
          const context = `${file.path} IFD ${expectedIfd.index} band ${expectedBand.index}`;
          const raster = await readGeoTiffBand(
            handle, expectedIfd.index, expectedBand.index, 1_000_000,
          );
          expect(raster.width, `${context} width`).toBe(expectedIfd.width);
          expect(raster.height, `${context} height`).toBe(expectedIfd.height);
          expect(raster.step, `${context} step`).toBe(1);
          expect(raster.data, `${context} length`).toHaveLength(expectedBand.values.length);
          expect(expectedBand.maskedPositions.length, `${context} masked count`)
            .toBe(expectedBand.values.length - expectedBand.finiteCount);
          for (const position of expectedBand.maskedPositions) {
            expect(Number.isNaN(raster.data[position]), `${context} NaN at ${position}`).toBe(true);
          }
          let finiteCount = 0;
          let minimum = Infinity;
          let maximum = -Infinity;
          expectedBand.values.forEach((encoded, index) => {
            const actual = raster.data[index];
            const expected = decodeNumber(encoded);
            const pixel = `${context}[${index}]`;
            if (Number.isNaN(expected)) {
              expect(Number.isNaN(actual), `${pixel}: expected NaN`).toBe(true);
              return;
            }
            expect(Number.isFinite(actual), `${pixel}: not finite (${actual})`).toBe(true);
            expectClose(actual, expected, pixel);
            finiteCount += 1;
            minimum = Math.min(minimum, actual);
            maximum = Math.max(maximum, actual);
          });
          expect(finiteCount, `${context} finiteCount`).toBe(expectedBand.finiteCount);
          if (expectedBand.finiteCount > 0) {
            expectClose(minimum, expectedBand.min as number, `${context} min`);
            expectClose(maximum, expectedBand.max as number, `${context} max`);
          } else {
            expect(expectedBand.min, `${context} min`).toBeNull();
            expect(expectedBand.max, `${context} max`).toBeNull();
          }
        }
      }
    });

    it("routeFile identifies the golden file as GEOTIFF", async () => {
      const route = await routeFile(new File([loadBytes(file.path)], basename(file.path)));
      expect(route.format, file.path).toBe("GEOTIFF");
    });
  },
);
