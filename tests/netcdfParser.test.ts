import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { DecodedHierarchyDataset, HierarchyDataset, HierarchySummary } from "../src/parsers/hdf5Types";
import { hierarchyDatasets } from "../src/parsers/hdf5Types";
import {
  openNetcdf3, readNetcdfDataset, type NetcdfHandle,
} from "../src/parsers/netcdfParser";
import { handleHierarchyRequest, loadHierarchy, resetHierarchy } from "../src/workers/hierarchyLoader";

const FIXTURES = fileURLToPath(new URL("./fixtures/hdf5/", import.meta.url));
const fixtureBuffer = (name: string): ArrayBuffer => {
  const bytes = readFileSync(`${FIXTURES}${name}`);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

function datasetAt(summary: HierarchySummary, path: string): HierarchyDataset {
  const node = hierarchyDatasets(summary).find((candidate) => candidate.path === path);
  if (node?.dataset === undefined) throw new Error(`Missing dataset ${path}`);
  return node.dataset;
}

function readAt(handle: NetcdfHandle, summary: HierarchySummary, path: string): DecodedHierarchyDataset {
  return readNetcdfDataset(handle, datasetAt(summary, path).index);
}

function numericAt(handle: NetcdfHandle, summary: HierarchySummary, path: string): Float64Array {
  const data = readAt(handle, summary, path);
  if (data.kind !== "numeric") throw new Error(`Expected numeric ${path}`);
  return data.values;
}

afterEach(() => { resetHierarchy(); });

describe("classic NetCDF-3 parser", () => {
  it("opens the flat hierarchy, dimensions, root attributes, and variable metadata", () => {
    const { summary, handle } = openNetcdf3(fixtureBuffer("classic.nc"), "classic.nc");
    expect(summary.format).toBe("NetCDF-3");
    expect(summary.groupCount).toBe(0);
    expect(summary.datasetCount).toBe(7);
    expect(summary.root.attributes).toEqual([
      { name: "title", value: "OrbitKit NetCDF-3 fixture" },
      { name: "version", value: "3" },
    ]);
    expect(summary.dimensions).toEqual([
      { name: "time", size: 3 },
      { name: "lat", size: 2 },
      { name: "lon", size: 3 },
    ]);
    expect(summary.root.children.map((child) => child.name)).toEqual([
      "time", "temp", "image", "spectrum", "ids", "flags", "counts",
    ]);
    expect(datasetAt(summary, "/temp").shape).toEqual([3, 2, 3]);
    expect(datasetAt(summary, "/temp").dtype).toBe("float32");
    expect(datasetAt(summary, "/temp").fillValue).toBe(-9999);
    expect(datasetAt(summary, "/temp").attributes).toEqual([
      { name: "_FillValue", value: "-9999" },
      { name: "units", value: "K" },
      { name: "long_name", value: "Temperature cube" },
    ]);
    expect(datasetAt(summary, "/image").shape).toEqual([2, 3]);
    expect(datasetAt(summary, "/image").fillValue).toBe(-1);
    expect(datasetAt(summary, "/spectrum").dtype).toBe("float64");
    expect(datasetAt(summary, "/ids").dtype).toBe("int32");
    expect(datasetAt(summary, "/flags").dtype).toBe("int16");
    expect(datasetAt(summary, "/time").attributes).toEqual([{ name: "units", value: "s" }]);
    expect(handle.entries.size).toBe(7);
  });

  it("decodes 1D, 2D, and nested record variables with fills intact", () => {
    const { summary, handle } = openNetcdf3(fixtureBuffer("classic.nc"), "classic.nc");
    expect(Array.from(numericAt(handle, summary, "/time"))).toEqual([0, 1, 2]);
    expect(Array.from(numericAt(handle, summary, "/spectrum"))).toEqual([0.5, 1.5, 2.5]);
    expect(Array.from(numericAt(handle, summary, "/ids"))).toEqual([7, 9]);
    expect(Array.from(numericAt(handle, summary, "/flags"))).toEqual([1, 0]);
    expect(Array.from(numericAt(handle, summary, "/counts"))).toEqual([10, 20, 30]);
    const image = numericAt(handle, summary, "/image");
    expect(Array.from(image)).toEqual([1, 2, 3, 4, -1, 6]);
    const temp = numericAt(handle, summary, "/temp");
    expect(temp).toHaveLength(18);
    expect(temp[8]).toBe(-9999);
    expect(Array.from(temp.slice(0, 6))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from(temp.slice(15))).toEqual([15, 16, 17]);
  });

  it("rejects corrupt, bad-version, truncated, and oversized inputs", () => {
    expect(() => openNetcdf3(new ArrayBuffer(0), "empty.nc"))
      .toThrow(/Could not read NetCDF-3 file "empty.nc"/);
    const badVersion = new Uint8Array([0x43, 0x44, 0x46, 0x00, 0, 0, 0, 0]);
    expect(() => openNetcdf3(badVersion.buffer))
      .toThrow(/CDF\\x01\/CDF\\x02|signature is missing/);
    const truncatedHeader = new Uint8Array([0x43, 0x44, 0x46, 0x01]);
    expect(() => openNetcdf3(truncatedHeader.buffer))
      .toThrow(/Could not read NetCDF-3 file/);
    const truncatedBody = new Uint8Array([0x43, 0x44, 0x46, 0x01, 0, 0, 0, 0, 0, 0]);
    expect(() => openNetcdf3(truncatedBody.buffer))
      .toThrow(/Could not read NetCDF-3 file/);
    const fakeHandle = {
      reader: null,
      entries: new Map([[0, {
        name: "huge", path: "/huge", variable: { name: "huge" }, shape: [5000, 5000],
        kind: "numeric",
      }]]),
    } as unknown as NetcdfHandle;
    expect(() => readNetcdfDataset(fakeHandle, 0)).toThrow(/too large to decode in memory/);
    expect(() => readNetcdfDataset(fakeHandle, 99)).toThrow(/Dataset 99 not found/);
  });

  it("serves classic NetCDF-3 previews and tables through the hierarchy loader", async () => {
    const summary = await loadHierarchy("NETCDF3", new File([fixtureBuffer("classic.nc")], "classic.nc"));
    expect(summary.format).toBe("NetCDF-3");
    const tempIndex = datasetAt(summary, "/temp").index;
    const idsIndex = datasetAt(summary, "/ids").index;
    const posted: Array<Record<string, unknown>> = [];
    const post = {
      postMessage(message: unknown) { posted.push(message as Record<string, unknown>); },
    };
    await handleHierarchyRequest(post, { id: 1, type: "preview", hduIndex: tempIndex, maxDim: 1024, slice: 0 });
    const slice0 = posted[0].preview as { data: Float32Array | Float64Array; width: number; height: number };
    expect(Array.from(slice0.data)).toEqual([3, 4, 5, 0, 1, 2]);
    expect([slice0.width, slice0.height]).toEqual([3, 2]);
    await handleHierarchyRequest(post, { id: 2, type: "preview", hduIndex: tempIndex, maxDim: 1024, slice: 1 });
    expect(Array.from((posted[1].preview as { data: ArrayLike<number> }).data)).toEqual([9, 10, 11, 6, 7, -9999]);
    await handleHierarchyRequest(post, { id: 3, type: "tablePage", hduIndex: idsIndex, startRow: 0, count: 10 });
    expect(posted[2].tablePage).toMatchObject({
      startRow: 0, rowCount: 2, totalRows: 2, rows: [[0, 7], [1, 9]],
    });
    const unsupported = {
      reader: null,
      entries: new Map([[0, {
        name: "x", path: "/x", variable: {}, shape: [1], kind: "unsupported",
        reason: 'cannot decode type "opaque".',
      }]]),
    } as unknown as NetcdfHandle;
    expect(() => readNetcdfDataset(unsupported, 0)).toThrow(/cannot decode type/);
  });
});
