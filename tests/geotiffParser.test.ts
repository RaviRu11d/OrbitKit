import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  affineFromTags, crsLabel, formatGeoCoordinate, geoBounds, pixelToGeo,
  previewToGeoTiffPixel, readGeoKeys,
} from "../src/parsers/geotiffGeo";
import {
  openGeoTiff, readGeoTiffBand, type GeoTiffHandle,
} from "../src/parsers/geotiffParser";
import {
  geoTiffRasterToPreview, loadGeoTiff, readGeoTiffPreview, resetGeoTiff,
} from "../src/workers/rasterLoader";

const FIXTURES = fileURLToPath(new URL("./fixtures/geotiff/", import.meta.url));
const fixtureBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(`${FIXTURES}${name}`));
const fixtureBlob = (name: string): Blob => new Blob([fixtureBytes(name)]);
const open = (name: string): Promise<GeoTiffHandle> => openGeoTiff(fixtureBlob(name));

/** Minimal browser FileReader for Node; geotiff's fromBlob uses it on Blob slices. */
class TestFileReader {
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

  abort(): void { this.onabort?.(new Error("aborted")); }
}

const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader;

beforeAll(() => {
  (globalThis as { FileReader?: unknown }).FileReader = TestFileReader;
});

afterAll(() => {
  if (originalFileReader === undefined) delete (globalThis as { FileReader?: unknown }).FileReader;
  else (globalThis as { FileReader?: unknown }).FileReader = originalFileReader;
});

describe("GeoTIFF affine, GeoKeys and pixel mapping", () => {
  it("converts pixel centres for tiepoint/scale and rotated ModelTransformation", () => {
    const keys = readGeoKeys({
      GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326,
      GeogCitationGeoKey: "WGS 84", GeogAngularUnitsGeoKey: 9102,
    });
    expect(keys.modelType).toBe("geographic");
    expect(keys.pixelIsPoint).toBe(false);
    expect(crsLabel(keys)).toBe("EPSG:4326 (WGS 84)");
    const t = affineFromTags({ pixelScale: [0.5, 0.25, 0], tiepoint: [0, 0, 0, -10, 50, 0] });
    expect(t).not.toBeNull();
    expect(pixelToGeo(t!, 0, 0)).toEqual({ x: -9.75, y: 49.875 });
    expect(pixelToGeo(t!, 3, 2)).toEqual({ x: -8.25, y: 49.375 });
    expect(geoBounds(t!, 4, 3)).toEqual([-10, 49.25, -8, 50]);
    expect(formatGeoCoordinate(keys, t, 0, 0)).toBe("Lon -9.750000°  Lat 49.875000°");

    const point = affineFromTags({ pixelScale: [1, 1, 0], tiepoint: [0, 0, 0, 10, 20, 0], pixelIsPoint: true });
    expect(pixelToGeo(point!, 0, 0)).toEqual({ x: 10, y: 20 });
    const matrix = [0.01, 0.002, 0, 12, 0.002, -0.01, 0, 45, 0, 0, 0, 0, 0, 0, 0, 1];
    const rotated = affineFromTags({ transformation: matrix });
    expect(pixelToGeo(rotated!, 0, 0).x).toBeCloseTo(12.006, 12);
    expect(pixelToGeo(rotated!, 0, 0).y).toBeCloseTo(44.996, 12);
    expect(pixelToGeo(rotated!, 1, 1).x).toBeCloseTo(12.018, 12);
    expect(pixelToGeo(rotated!, 1, 1).y).toBeCloseTo(44.988, 12);
  });

  it("maps scaled preview boundary pixels to in-bounds top-origin GeoTIFF pixels", () => {
    expect(previewToGeoTiffPixel(4, 3, 4, 3, 0, 2)).toEqual({ col: 0, row: 0 });
    expect(previewToGeoTiffPixel(4, 3, 4, 3, 3, 0)).toEqual({ col: 3, row: 2 });
    for (const [px, py] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const mapped = previewToGeoTiffPixel(2, 2, 4, 3, px, py);
      expect(mapped.col).toBeGreaterThanOrEqual(0);
      expect(mapped.col).toBeLessThan(4);
      expect(mapped.row).toBeGreaterThanOrEqual(0);
      expect(mapped.row).toBeLessThan(3);
      expect(mapped.col).toBeLessThanOrEqual(3);
    }
    expect(previewToGeoTiffPixel(2, 2, 4, 3, 0, 1).row).toBe(0);
  });
});

describe("GeoTIFF fixtures", () => {
  it("reads the EPSG:4326 float32 DEM, GDAL_NODATA and Preview Y-flip", async () => {
    const handle = await open("dem_wgs84.tif");
    const summary = handle.summary;
    expect(summary.isGeoTiff).toBe(true);
    expect(summary.ifds).toHaveLength(1);
    const ifd = summary.ifds[0];
    expect(ifd).toMatchObject({
      width: 4, height: 3, samplesPerPixel: 1, dataType: "Float32",
      modelType: "geographic", role: "full", compression: "Uncompressed",
    });
    expect(ifd.geoKeys.epsg).toBe(4326);
    expect(ifd.gdalNoData).toBe(-9999);
    expect(ifd.gdalNoDataText).toBe("-9999");
    expect(ifd.bounds).toEqual([-10, 49.25, -8, 50]);
    expect(formatGeoCoordinate(ifd.geoKeys, ifd.transform, null, null)).toBe("Lon —  Lat —");

    const raster = await readGeoTiffBand(handle, 0, 0, 1024);
    expect(raster).toMatchObject({ width: 4, height: 3, step: 1 });
    expect(Array.from(raster.data.slice(0, 4))).toEqual([10, 20, 30, 40]);
    expect(Number.isNaN(raster.data[5])).toBe(true);
    const preview = geoTiffRasterToPreview(raster);
    // Preview is bottom-up: its top row is GeoTIFF row 0 (north, max latitude).
    expect(Array.from(preview.data.slice(8, 12))).toEqual([10, 20, 30, 40]);
    expect(Array.from(preview.data.slice(0, 4))).toEqual([90, 100, 110, 120]);
    const north = previewToGeoTiffPixel(preview.width, preview.height, ifd.width, ifd.height, 0, 2);
    expect(north).toEqual({ col: 0, row: 0 });
    expect(formatGeoCoordinate(ifd.geoKeys, ifd.transform, north.col, north.row)).toContain("Lat 49.875000°");
    expect(formatGeoCoordinate(ifd.geoKeys, ifd.transform, 0, 2)).toContain("Lat 49.375000°");
    // Downsampled preview still places row 0 at the top and stays in bounds.
    await loadGeoTiff(fixtureBlob("dem_wgs84.tif"));
    const small = await readGeoTiffPreview(0, 0, 2);
    expect(small).toMatchObject({ width: 2, height: 2, step: 2 });
    expect(small.data[2]).toBe(10);
    expect(small.data[0]).toBe(90);
    expect(previewToGeoTiffPixel(2, 2, 4, 3, 0, 1).row).toBe(0);
  });

  it("reads projected multi-band uint16 data and inherits overview georeferencing", async () => {
    const handle = await open("multiband_utm_uint16.tif");
    const [full, overview] = handle.summary.ifds;
    expect(full).toMatchObject({
      index: 0, width: 8, height: 6, samplesPerPixel: 3, dataType: "UInt16",
      modelType: "projected", compression: "Uncompressed", role: "full",
    });
    expect(crsLabel(full.geoKeys)).toBe("EPSG:32633 (WGS 84 / UTM zone 33N)");
    expect(formatGeoCoordinate(full.geoKeys, full.transform, 0, 0)).toBe(
      "E 500005.00 m  N 5000195.00 m",
    );
    expect(overview).toMatchObject({
      index: 1, width: 4, height: 3, role: "overview", overviewIndex: 1,
      georeferenceInherited: true, samplesPerPixel: 3,
    });
    expect(overview.transform).toEqual({
      ...full.transform, a: 20, c: 500010, e: -20, f: 5000190,
    });
    expect(overview.bounds).toEqual(full.bounds);
    const band1 = await readGeoTiffBand(handle, 0, 1, 1024);
    expect(Array.from(band1.data.slice(0, 3))).toEqual([1001, 1011, 1021]);
    expect(band1.data[7]).toBe(1071);
    const overviewBand2 = await readGeoTiffBand(handle, 1, 2, 1024);
    expect(Array.from(overviewBand2.data.slice(0, 2))).toEqual([1002, 1022]);
    expect(overviewBand2.data[4]).toBe(1202);
    await expect(readGeoTiffBand(handle, 0, 3, 1024)).rejects.toThrow(/Band 4 not found/);
    await expect(readGeoTiffBand(handle, 9, 0, 1024)).rejects.toThrow(/directory 9 not found/);
  });

  it("reads the ModelTransformation fixture through the parser", async () => {
    const handle = await open("transformation_wgs84.tif");
    const ifd = handle.summary.ifds[0];
    expect(ifd.modelType).toBe("geographic");
    const point = pixelToGeo(ifd.transform!, 0, 0);
    expect(point.x).toBeCloseTo(12.006, 10);
    expect(point.y).toBeCloseTo(44.996, 10);
    const raster = await readGeoTiffBand(handle, 0, 0, 1024);
    expect(Array.from(raster.data)).toEqual([10, 20, 30, 40]);
  });

  it("decodes Deflate and LZW, and masks numeric, float32-rounded and NaN NoData", async () => {
    const deflate = await open("deflate_float32.tif");
    expect(deflate.summary.ifds[0].compression).toBe("Deflate");
    const d = await readGeoTiffBand(deflate, 0, 0, 1024);
    expect(Array.from(d.data.slice(0, 3))).toEqual([-10, -8.5, -7]);
    expect(Number.isNaN(d.data[2 * 6 + 3])).toBe(true);

    const lzw = await open("lzw_rgb.tif");
    expect(lzw.summary.isGeoTiff).toBe(false);
    expect(lzw.summary.ifds[0]).toMatchObject({ samplesPerPixel: 3, compression: "LZW", dataType: "UInt8" });
    expect(lzw.summary.ifds[0].transform).toBeNull();
    const red = await readGeoTiffBand(lzw, 0, 0, 1024);
    const green = await readGeoTiffBand(lzw, 0, 1, 1024);
    expect(red.data[0]).toBe(0);
    expect(red.data[9]).toBe(21);
    expect(green.data[0]).toBe(200);
    expect(green.data[9]).toBe(190);
    const lzwPreview = geoTiffRasterToPreview(green);
    expect(lzwPreview.data[(8 - 1) * 8]).toBe(200);

    const nan = await open("nodata_nan.tif");
    const nanIfd = nan.summary.ifds[0];
    expect(Number.isNaN(nanIfd.gdalNoData)).toBe(true);
    expect(nanIfd.gdalNoDataText).toBe("nan");
    const nanData = (await readGeoTiffBand(nan, 0, 0, 1024)).data;
    expect(nanData[0]).toBe(1.5);
    expect(Number.isNaN(nanData[1])).toBe(true);
    expect(Number.isNaN(nanData[2])).toBe(true);
    expect(nanData[3]).toBe(4.25);
  });

  it("falls back gracefully for a plain non-georeferenced TIFF", async () => {
    const handle = await open("plain_uint8.tif");
    const ifd = handle.summary.ifds[0];
    expect(handle.summary.isGeoTiff).toBe(false);
    expect(ifd).toMatchObject({ width: 4, height: 4, dataType: "UInt8", modelType: "none" });
    expect(ifd.transform).toBeNull();
    expect(ifd.geoKeys.epsg).toBeNull();
    expect(ifd.bounds).toBeNull();
    expect(ifd.gdalNoData).toBeNull();
    expect(formatGeoCoordinate(ifd.geoKeys, ifd.transform, 0, 0)).toBeNull();
    const preview = geoTiffRasterToPreview(await readGeoTiffBand(handle, 0, 0, 1024));
    expect(preview.data[12]).toBe(0);
    expect(preview.data[0]).toBe(36);
  });

  it("rejects invalid, truncated and unsupported-codec TIFFs with plain language", async () => {
    await expect(openGeoTiff(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])])))
      .rejects.toThrow(/Not a TIFF file/);
    const truncated = fixtureBytes("dem_wgs84.tif").slice(0, 60);
    await expect(openGeoTiff(new Blob([truncated]))).rejects.toThrow(/truncated|corrupt|Could not read/i);

    const bytes = fixtureBytes("plain_uint8.tif");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ifdOffset = view.getUint32(4, true);
    const count = view.getUint16(ifdOffset, true);
    let patched = false;
    for (let i = 0; i < count; i++) {
      const entry = ifdOffset + 2 + i * 12;
      if (view.getUint16(entry, true) === 259) { view.setUint16(entry + 8, 6, true); patched = true; }
    }
    expect(patched).toBe(true);
    const unsupported = await openGeoTiff(new Blob([bytes]));
    expect(unsupported.summary.ifds[0].compression).toBe("JPEG (old-style)");
    await expect(readGeoTiffBand(unsupported, 0, 0, 1024)).rejects.toThrow(/not supported/i);
  });
});

describe("GeoTIFF lazy reads and CSP-safe decoding", () => {
  it("opens and decodes through Blob slices without reading the whole file", async () => {
    const bytes = fixtureBytes("dem_wgs84.tif");
    class LazyBlob extends Blob {
      slices: Array<{ start: number; end: number }> = [];
      wholeReads = 0;
      override slice(start = 0, end = this.size, contentType?: string): Blob {
        this.slices.push({ start, end });
        return super.slice(start, end, contentType);
      }
      override async arrayBuffer(): Promise<ArrayBuffer> {
        this.wholeReads++;
        throw new Error("whole-blob arrayBuffer() must not be called");
      }
    }
    const padded = new LazyBlob([bytes, new Uint8Array(256 * 1024)]);
    const handle = await openGeoTiff(padded);
    await readGeoTiffBand(handle, 0, 0, 1024);
    expect(padded.wholeReads).toBe(0);
    expect(padded.slices.length).toBeGreaterThan(1);
    const readBytes = padded.slices.reduce((sum, s) => sum + (s.end - s.start), 0);
    expect(readBytes).toBeLessThan(32 * 1024);
    expect(readBytes).toBeLessThan(padded.size / 4);
  });

  it("decodes raw, Deflate and LZW while WebAssembly throws CompileError", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly");
    const CompileErrorCtor = globalThis.WebAssembly.CompileError;
    const blocked = function blocked(): never {
      throw new CompileErrorCtor("WebAssembly disabled for CSP regression test");
    };
    Object.defineProperty(globalThis, "WebAssembly", {
      configurable: true,
      value: new Proxy(globalThis.WebAssembly, {
        get(target, prop, receiver) {
          if (prop === "Module" || prop === "Instance" || prop === "compile" || prop === "instantiate") return blocked;
          return Reflect.get(target, prop, receiver);
        },
      }),
    });
    try {
      await loadGeoTiff(fixtureBlob("dem_wgs84.tif"));
      expect((await readGeoTiffPreview(0, 0, 1024)).data[8]).toBe(10);
      const handle = await open("lzw_rgb.tif");
      expect((await readGeoTiffBand(handle, 0, 1, 1024)).data[0]).toBe(200);
      await loadGeoTiff(fixtureBlob("deflate_float32.tif"));
      expect((await readGeoTiffPreview(0, 0, 1024)).data[0]).toBe(26);
    } finally {
      resetGeoTiff();
      if (original) Object.defineProperty(globalThis, "WebAssembly", original);
      else delete (globalThis as { WebAssembly?: unknown }).WebAssembly;
    }
  });
});
