import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { routeFile } from "../src/core/fileRouter";
import { getToolForFormat, type ToolFormat } from "../src/core/toolRegistry";
import { crsLabel } from "../src/parsers/geotiffGeo";
import { openGeoTiff, readGeoTiffBand } from "../src/parsers/geotiffParser";
import { openHdf5, readHdf5Dataset } from "../src/parsers/hdf5Parser";
import { hierarchyDatasets, type HierarchyDataset } from "../src/parsers/hdf5Types";

const samplePath = (name: string): string =>
  fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
const sampleBytes = (name: string): Uint8Array => new Uint8Array(readFileSync(samplePath(name)));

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
beforeAll(() => { (globalThis as { FileReader?: unknown }).FileReader = TestFileReader; });
afterAll(() => {
  if (originalFileReader === undefined) delete (globalThis as { FileReader?: unknown }).FileReader;
  else (globalThis as { FileReader?: unknown }).FileReader = originalFileReader;
});

describe("v0.4 offline samples", () => {
  it("keeps both new samples tiny and routes them to the new live tools", async () => {
    for (const name of ["crater_dem.tif", "solar_cube.h5"]) {
      const size = statSync(samplePath(name)).size;
      expect(size, name).toBeGreaterThan(0);
      expect(size, name).toBeLessThanOrEqual(15 * 1024);
      const file = new File([sampleBytes(name)], name);
      const route = await routeFile(file);
      expect(route.format, name).toBe(name.endsWith(".tif") ? "GEOTIFF" : "HDF5");
      expect(getToolForFormat(route.format as ToolFormat)?.id, name)
        .toBe(name.endsWith(".tif") ? "geotiff" : "hdf5");
    }
  });

  it("decodes the crater GeoTIFF with EPSG:4326, Deflate float32, and masked NoData", async () => {
    const bytes = sampleBytes("crater_dem.tif");
    expect(bytes.length).toBeLessThanOrEqual(15 * 1024);
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x49, 0x49, 0x2a, 0x00]);
    const handle = await openGeoTiff(new Blob([bytes]));
    expect(handle.summary.isGeoTiff).toBe(true);
    expect(handle.summary.bands).toBe(1);
    expect(handle.summary.ifds).toHaveLength(1);
    const ifd = handle.summary.ifds[0];
    expect(ifd).toMatchObject({
      index: 0, role: "full", width: 48, height: 36, samplesPerPixel: 1,
      sampleFormat: "float", dataType: "Float32", compression: "Deflate",
      modelType: "geographic", gdalNoData: -9999,
    });
    expect(ifd.geoKeys.geographicEpsg).toBe(4326);
    expect(crsLabel(ifd.geoKeys)).toMatch(/EPSG:4326/);
    expect(ifd.transform).not.toBeNull();
    const transform = ifd.transform!;
    expect(transform.a).toBeCloseTo(0.025, 10);
    expect(transform.e).toBeCloseTo(-0.020, 10);
    expect(transform.b).toBe(0);
    expect(transform.d).toBe(0);
    // Pixel-is-area top-left tiepoint: the affine maps pixel centres.
    expect(transform.c).toBeCloseTo(-2.9875, 10);
    expect(transform.f).toBeCloseTo(40.59, 10);
    expect(ifd.bounds).not.toBeNull();
    const [west, south, east, north] = ifd.bounds!;
    expect(west).toBeCloseTo(-3.0, 10);
    expect(south).toBeCloseTo(39.88, 10);
    expect(east).toBeCloseTo(-1.8, 10);
    expect(north).toBeCloseTo(40.6, 10);

    const raster = await readGeoTiffBand(handle, 0, 0, 1024);
    expect(raster).toMatchObject({ width: 48, height: 36, step: 1 });
    const values = Array.from(raster.data);
    const masked = values.filter(Number.isNaN);
    const finite = values.filter(Number.isFinite);
    expect(masked.length).toBeGreaterThanOrEqual(12);
    expect(masked.length).toBeLessThan(values.length * 0.1);
    expect(finite.length).toBe(values.length - masked.length);
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    expect(min).toBeGreaterThan(0);
    expect(max - min).toBeGreaterThan(400);
  });

  it("opens the nested HDF5 sample with sentinel fills and no dimension scales", () => {
    const bytes = sampleBytes("solar_cube.h5");
    expect(bytes.length).toBeLessThanOrEqual(15 * 1024);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    let opened: ReturnType<typeof openHdf5>;
    try { opened = openHdf5(bytes.buffer as ArrayBuffer, "solar_cube.h5"); }
    finally { console.warn = warn; }
    const { summary, handle } = opened;
    expect(warnings).toEqual([]);
    expect(summary.format).toBe("HDF5");
    expect(summary.groupCount).toBe(2);
    expect(summary.datasetCount).toBe(4);

    const rootAttrs = new Map(summary.root.attributes.map((attr) => [attr.name, attr.value]));
    expect(rootAttrs.get("title")).toBe("Synthetic solar active-region cube");
    expect(rootAttrs.get("source")).toMatch(/Deterministic analytic model/);
    const observations = summary.root.children?.find((node) => node.name === "observations");
    expect(observations?.path).toBe("/observations");
    const obsAttrs = new Map(observations?.attributes.map((attr) => [attr.name, attr.value]));
    expect(obsAttrs.get("observatory")).toBe("OrbitKit Solar Demo");
    expect(obsAttrs.get("wavelength_unit")).toBe("nm");
    const cubeGroup = observations?.children?.find((node) => node.name === "cube");
    expect(cubeGroup?.path).toBe("/observations/cube");
    const cubeAttrs = new Map(cubeGroup?.attributes.map((attr) => [attr.name, attr.value]));
    expect(cubeAttrs.get("units")).toBe("DN s^-1");
    expect(cubeAttrs.get("wavelength_unit")).toBe("nm");
    expect(cubeAttrs.get("wavelength_nm")).toMatch(/17\.1.*19\..*21\.1/);

    const datasets = new Map(hierarchyDatasets(summary).map((node) => [node.path, node.dataset!]));
    expect([...datasets.keys()].filter((path) => /scale|_image|wavelength$|x_cube|y_cube/.test(path)))
      .toEqual([]);
    const at = (path: string): HierarchyDataset => {
      const dataset = datasets.get(path);
      if (dataset === undefined) throw new Error(`Missing dataset ${path}`);
      return dataset;
    };
    const attr = (dataset: HierarchyDataset, name: string): string | undefined =>
      dataset.attributes.find((item) => item.name === name)?.value;
    const valuesAt = (dataset: HierarchyDataset): Float64Array => {
      const decoded = readHdf5Dataset(handle, dataset.index);
      expect(decoded.kind, dataset.path).toBe("numeric");
      if (decoded.kind !== "numeric") throw new Error(`Expected numeric ${dataset.path}`);
      expect(decoded.shape).toEqual(dataset.shape);
      return decoded.values;
    };

    const time = at("/observations/time");
    expect(time).toMatchObject({ shape: [32], dtype: "float32", kind: "numeric" });
    expect(attr(time, "units")).toBe("s");
    expect(time.fillValue).toBeUndefined();
    const timeValues = valuesAt(time);
    expect(timeValues[0]).toBe(0);
    expect(timeValues[31]).toBeCloseTo(940, 4);

    const irradiance = at("/observations/irradiance");
    expect(irradiance).toMatchObject({
      shape: [32], dtype: "float32", kind: "numeric", fillValue: -9999,
    });
    expect(attr(irradiance, "units")).toBe("W m^-2");
    expect(attr(irradiance, "_FillValue")).toContain("-9999");
    const irradianceValues = valuesAt(irradiance);
    const gaps = [11, 12, 13, 22];
    expect(Array.from(irradianceValues).filter((value) => value === -9999)).toHaveLength(4);
    expect(gaps.every((index) => irradianceValues[index] === -9999)).toBe(true);
    expect(irradianceValues[5]).toBe(0);
    const finiteFlux = Array.from(irradianceValues).filter((value) => value !== -9999 && value !== 0);
    expect(Math.min(...finiteFlux)).toBeGreaterThan(800);
    expect(Math.max(...finiteFlux) - Math.min(...finiteFlux)).toBeGreaterThan(100);

    const brightness = at("/observations/brightness");
    expect(brightness).toMatchObject({
      shape: [18, 18], dtype: "float32", kind: "numeric", fillValue: -9999,
    });
    expect(attr(brightness, "units")).toBe("DN s^-1");
    expect(attr(brightness, "long_name")).toBe("Soft X-ray context image");
    expect(attr(brightness, "_FillValue")).toContain("-9999");
    const image = valuesAt(brightness);
    expect(image).toHaveLength(18 * 18);
    expect(Array.from(image).filter((value) => value === -9999)).toHaveLength(4);
    expect(image[9 * 18 + 9]).toBe(0);
    const finiteImage = Array.from(image).filter((value) => value !== -9999 && value !== 0);
    expect(Math.min(...finiteImage)).toBeGreaterThan(0);
    expect(Math.max(...finiteImage) - Math.min(...finiteImage)).toBeGreaterThan(500);

    const intensity = at("/observations/cube/intensity");
    expect(intensity).toMatchObject({
      shape: [3, 12, 12], dtype: "float32", kind: "numeric", fillValue: -9999,
    });
    expect(attr(intensity, "units")).toBe("DN s^-1");
    expect(attr(intensity, "wavelength_nm")).toMatch(/17\.1.*19\..*21\.1/);
    expect(attr(intensity, "_FillValue")).toContain("-9999");
    const cube = valuesAt(intensity);
    expect(cube).toHaveLength(3 * 12 * 12);
    expect(Array.from(cube).filter((value) => value === -9999)).toHaveLength(6);
    for (let frame = 0; frame < 3; frame += 1) {
      expect(cube[frame * 144]).toBe(-9999);
      expect(cube[frame * 144 + 143]).toBe(-9999);
      expect(cube[frame * 144 + (frame + 2) * 12 + frame + 2]).toBe(0);
      const slice = Array.from(cube.slice(frame * 144, (frame + 1) * 144))
        .filter((value) => value !== -9999 && value !== 0);
      expect(Math.min(...slice)).toBeGreaterThan(0);
      expect(Math.max(...slice) - Math.min(...slice)).toBeGreaterThan(300);
    }
  });
});
