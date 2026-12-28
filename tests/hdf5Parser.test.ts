import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { Preview } from "../src/parsers/fitsPreview";
import type { TablePage, TableSchema } from "../src/core/tableTypes";
import type { DecodedHierarchyDataset, HierarchyDataset, HierarchySummary } from "../src/parsers/hdf5Types";
import { MAX_HIERARCHY_BYTES, hierarchyDatasets } from "../src/parsers/hdf5Types";
import {
  openHdf5, readHdf5Dataset, type Hdf5Handle,
} from "../src/parsers/hdf5Parser";
import {
  handleHierarchyRequest, isHierarchyActive, loadHierarchy, resetHierarchy,
} from "../src/workers/hierarchyLoader";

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

function numericAt(handle: Hdf5Handle, summary: HierarchySummary, path: string): Float64Array {
  const data = readHdf5Dataset(handle, datasetAt(summary, path).index);
  if (data.kind !== "numeric") throw new Error(`Expected numeric ${path}`);
  return data.values;
}

function withoutWebAssembly(run: () => void): void {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly");
  Object.defineProperty(globalThis, "WebAssembly", {
    configurable: true,
    get() { throw new Error("WebAssembly must not be used for HDF5 parsing"); },
  });
  try { run(); } finally {
    if (descriptor !== undefined) Object.defineProperty(globalThis, "WebAssembly", descriptor);
    else delete (globalThis as { WebAssembly?: unknown }).WebAssembly;
  }
}

afterEach(() => { resetHierarchy(); });

describe("HDF5 / NetCDF-4 parser", () => {
  it("opens the hierarchy tree, root attributes, and format labels", () => {
    const { summary, handle } = openHdf5(fixtureBuffer("basic.h5"), "basic.h5");
    expect(summary.format).toBe("HDF5");
    expect(summary.groupCount).toBe(7);
    expect(summary.datasetCount).toBe(12);
    expect(summary.root.attributes).toEqual([
      { name: "title", value: "OrbitKit HDF5 fixture" },
      { name: "version", value: "1" },
    ]);
    expect(datasetAt(summary, "/tables/counts").shape).toEqual([4]);
    expect(datasetAt(summary, "/images/calibration/dark").path).toBe("/images/calibration/dark");
    expect(numericAt(handle, summary, "/tables/counts")).toEqual(new Float64Array([10, 20, 30, 40]));
    const nc4 = openHdf5(fixtureBuffer("netcdf4.nc"), "netcdf4.nc").summary;
    expect(nc4.format).toBe("NetCDF-4");
    expect(openHdf5(fixtureBuffer("netcdf4.nc"), "renamed.h5").summary.format).toBe("NetCDF-4");
    expect(nc4.root.attributes.some((attribute) => attribute.name === "_NCProperties")).toBe(true);
  });

  it("decodes numeric, string, scalar, 2D, 3D, and 4D datasets", () => {
    const { summary, handle } = openHdf5(fixtureBuffer("basic.h5"), "basic.h5");
    const signal = datasetAt(summary, "/tables/signal");
    expect(signal.dtype).toBe("float32");
    expect(signal.attributes).toEqual([
      { name: "unit", value: "arb" },
      { name: "long_name", value: "Demo signal" },
    ]);
    expect(Array.from(numericAt(handle, summary, "/tables/signal"))).toEqual([1.5, -2.25, 3, 4.75, -5.5]);
    const names = readHdf5Dataset(handle, datasetAt(summary, "/tables/names").index);
    expect(names.kind).toBe("string");
    if (names.kind === "string") expect(names.values).toEqual(["alpha", "beta", "gamma"]);
    const temperature = datasetAt(summary, "/scalars/temperature");
    expect(temperature.shape).toEqual([]);
    expect(temperature.scalarValue).toBe("12.5");
    const hyper = datasetAt(summary, "/arrays/hyper");
    expect(hyper.shape).toEqual([2, 2, 2, 2]);
    expect(Array.from(numericAt(handle, summary, "/arrays/hyper"))).toHaveLength(16);
    const cube = numericAt(handle, summary, "/cubes/cube");
    expect(Array.from(cube)).toHaveLength(18);
    expect(cube[8]).toBe(-1);
  });

  it("preserves fill metadata, decodes deflated data, and never touches WebAssembly", () => {
    const { summary, handle } = openHdf5(fixtureBuffer("basic.h5"), "basic.h5");
    const plane = datasetAt(summary, "/images/plane");
    expect(plane.shape).toEqual([3, 4]);
    expect(plane.fillValue).toBe(-9999);
    const rawPlane = numericAt(handle, summary, "/images/plane");
    expect(rawPlane[5]).toBe(-9999);
    expect(Array.from(numericAt(handle, summary, "/images/deflated"))).toEqual([1, 2, 3, 4, 5, 6]);
    withoutWebAssembly(() => {
      const opened = openHdf5(fixtureBuffer("basic.h5"), "basic.h5");
      const values = numericAt(opened.handle, opened.summary, "/images/deflated");
      expect(Array.from(values)).toEqual([1, 2, 3, 4, 5, 6]);
    });
  });

  it("notes 64-bit integer precision limits and isolates compound datasets", () => {
    const { summary, handle } = openHdf5(fixtureBuffer("basic.h5"), "basic.h5");
    const big = datasetAt(summary, "/scalars/big_id");
    expect(big.dtype).toBe("uint64");
    expect(big.note).toContain("2^53");
    expect(big.note).toContain("approximate");
    expect(big.scalarValue).toBe("9223372036854776000");
    const small = datasetAt(summary, "/scalars/small_id");
    expect(small.note).toContain("2^53");
    expect(small.scalarValue).toBe("42");
    const events = datasetAt(summary, "/compound/events");
    expect(events.kind).toBe("unsupported");
    expect(events.dtype).toBe("compound");
    expect(events.reason).toContain("Compound datasets are not supported");
    expect(() => readHdf5Dataset(handle, events.index)).toThrow(/Compound datasets are not supported/);
    expect(Array.from(numericAt(handle, summary, "/tables/counts"))).toEqual([10, 20, 30, 40]);
  });

  it("reads NetCDF-4 groups, fills, and dimension-scale datasets", () => {
    const { summary, handle } = openHdf5(fixtureBuffer("netcdf4.nc"), "netcdf4.nc");
    expect(summary.groupCount).toBe(1);
    const temp = datasetAt(summary, "/temp");
    expect(temp.shape).toEqual([2, 2, 3]);
    expect(temp.fillValue).toBe(-9999);
    expect(temp.dtype).toBe("float32");
    expect(temp.attributes.some((attribute) => attribute.name === "units" && attribute.value === "K")).toBe(true);
    const values = numericAt(handle, summary, "/temp");
    expect(Array.from(values)).toEqual([10, 11, 12, 13, 14, 15, 20, 21, -9999, 23, 24, 25]);
    expect(Array.from(numericAt(handle, summary, "/obs/depth"))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Array.from(numericAt(handle, summary, "/obs/station"))).toEqual([7, 9]);
    const time = numericAt(handle, summary, "/time");
    expect(time).toHaveLength(2);
    expect(Array.from(time).every(Number.isNaN)).toBe(true);
  });

  it("rejects corrupt buffers and oversized element counts", () => {
    expect(() => openHdf5(new Uint8Array([0x89, 0x48, 0x44, 0x46, 0, 0, 0, 0]).buffer))
      .toThrow(/Could not read HDF5 file/);
    expect(() => openHdf5(new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0]).buffer))
      .toThrow(/Could not read HDF5 file/);
    const fakeHandle = {
      entries: new Map([[0, { path: "/huge", shape: [5000, 5000], dtype: "int32", kind: "numeric" }]]),
    } as unknown as Hdf5Handle;
    expect(() => readHdf5Dataset(fakeHandle, 0)).toThrow(/too large to decode in memory/);
  });
});

describe("hierarchy worker loader", () => {
  interface Posted { message: Record<string, unknown>; transfer?: Transferable[]; }
  function collector(): { post: { postMessage(message: unknown, transfer?: Transferable[]): void }; posted: Posted[] } {
    const posted: Posted[] = [];
    return {
      posted,
      post: { postMessage(message: unknown, transfer?: Transferable[]) { posted.push({ message: message as Record<string, unknown>, transfer }); } },
    };
  }

  it("caches a loaded file, serves preview orientation, tables, and columns, then resets", async () => {
    const summary = await loadHierarchy("HDF5", new File([fixtureBuffer("basic.h5")], "basic.h5"));
    expect(isHierarchyActive()).toBe(true);
    expect(summary.format).toBe("HDF5");
    const planeIndex = datasetAt(summary, "/images/plane").index;
    const countsIndex = datasetAt(summary, "/tables/counts").index;
    const namesIndex = datasetAt(summary, "/tables/names").index;
    const cubeIndex = datasetAt(summary, "/cubes/cube").index;
    const { post, posted } = collector();
    await handleHierarchyRequest(post, { id: 1, type: "preview", hduIndex: planeIndex, maxDim: 1024, slice: 0 });
    expect(posted[0].message.ok).toBe(true);
    const plane = posted[0].message.preview as Preview;
    expect(Array.from(plane.data)).toEqual([9, 10, 11, 12, 5, -9999, 7, 8, 1, 2, 3, 4]);
    expect([plane.width, plane.height, plane.srcWidth, plane.srcHeight, plane.step]).toEqual([4, 3, 4, 3, 1]);
    expect(posted[0].transfer).toContain(plane.data.buffer);
    await handleHierarchyRequest(post, { id: 2, type: "preview", hduIndex: planeIndex, maxDim: 2, slice: 0 });
    expect(Array.from((posted[1].message.preview as Preview).data)).toEqual([9, 11, 1, 3]);
    await handleHierarchyRequest(post, { id: 3, type: "preview", hduIndex: cubeIndex, maxDim: 1024, slice: 1 });
    expect(Array.from((posted[2].message.preview as Preview).data)).toEqual([9, 10, 11, 6, 7, -1]);
    await handleHierarchyRequest(post, { id: 4, type: "tableSchema", hduIndex: countsIndex });
    expect(posted[3].message.tableSchema).toMatchObject({
      rowCount: 4,
      columns: [
        { index: 0, name: "index", kind: "number", plottable: true },
        { index: 1, name: "value", kind: "number", plottable: true },
      ],
    });
    await handleHierarchyRequest(post, { id: 5, type: "tablePage", hduIndex: countsIndex, startRow: 1, count: 2 });
    expect(posted[4].message.tablePage).toEqual({
      startRow: 1, rowCount: 2, totalRows: 4, rows: [[1, 20], [2, 30]],
    } satisfies TablePage);
    await handleHierarchyRequest(post, { id: 6, type: "tableColumn", hduIndex: countsIndex, colIndex: 1 });
    expect(Array.from(posted[5].message.tableColumn as Float64Array)).toEqual([10, 20, 30, 40]);
    expect(posted[5].transfer).toEqual([(posted[5].message.tableColumn as Float64Array).buffer]);
    await handleHierarchyRequest(post, { id: 7, type: "tableSchema", hduIndex: namesIndex });
    expect(posted[6].message.tableSchema).toMatchObject({
      rowCount: 3, columns: [{ name: "index" }, { name: "value", kind: "string", plottable: false }],
    });
    await handleHierarchyRequest(post, { id: 8, type: "tablePage", hduIndex: namesIndex, startRow: 0, count: 5 });
    expect((posted[7].message.tablePage as TablePage).rows).toEqual([[0, "alpha"], [1, "beta"], [2, "gamma"]]);
    await handleHierarchyRequest(post, { id: 9, type: "tableColumn", hduIndex: namesIndex, colIndex: 1 });
    expect(posted[8].message).toMatchObject({ id: 9, ok: false });
    resetHierarchy();
    expect(isHierarchyActive()).toBe(false);
    await handleHierarchyRequest(post, { id: 10, type: "tableSchema", hduIndex: countsIndex });
    expect(posted[9].message).toMatchObject({ id: 10, ok: false, error: "no HDF5/NetCDF file loaded" });
  });

  it("rejects oversized files before reading and clears state on failed loads", async () => {
    let readCalled = false;
    const huge = {
      name: "huge.h5", size: MAX_HIERARCHY_BYTES + 1,
      arrayBuffer: () => { readCalled = true; return Promise.resolve(new ArrayBuffer(0)); },
    } as unknown as File;
    await expect(loadHierarchy("HDF5", huge)).rejects.toThrow(/too large/);
    expect(readCalled).toBe(false);
    await loadHierarchy("HDF5", new File([fixtureBuffer("basic.h5")], "basic.h5"));
    expect(isHierarchyActive()).toBe(true);
    await expect(loadHierarchy("HDF5", new File([new Uint8Array([1, 2, 3])], "bad.h5")))
      .rejects.toThrow(/Could not read HDF5 file/);
    expect(isHierarchyActive()).toBe(false);
  });
});
