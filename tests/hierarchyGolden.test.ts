import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import {
  hierarchyDatasets, type DecodedHierarchyDataset, type HierarchyAttribute,
  type HierarchyNode, type HierarchySummary,
} from "../src/parsers/hdf5Types";
import { openHdf5, readHdf5Dataset } from "../src/parsers/hdf5Parser";
import { openNetcdf3, readNetcdfDataset } from "../src/parsers/netcdfParser";

type GoldenNumber = number | "NaN" | "Inf" | "-Inf";

interface GoldenAttribute { name: string; value?: string; reference?: boolean; }
interface GoldenDimension { name: string; size: number; }
interface GoldenDataset {
  path: string;
  shape: number[];
  dtype: string;
  kind: string;
  attributes: GoldenAttribute[];
  fillValue: GoldenNumber | null;
  values?: (GoldenNumber | string)[] | null;
  nanPositions?: number[];
  fillPositions?: number[];
  finiteCount?: number;
  min?: number | null;
  max?: number | null;
  dimensionOnly?: boolean;
  unsupportedCompound?: boolean;
}
interface GoldenGroup { path: string; attributes: GoldenAttribute[]; }
interface GoldenHierarchyFile {
  path: string;
  format: string;
  routeFormat: "HDF5" | "NETCDF3";
  groupCount: number;
  datasetCount: number;
  dimensions?: GoldenDimension[];
  rootAttributes: GoldenAttribute[];
  groups: GoldenGroup[];
  datasets: GoldenDataset[];
}
interface Opened {
  summary: HierarchySummary;
  read(index: number): DecodedHierarchyDataset;
}

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/hdf5/h5py-netcdf-golden.json", import.meta.url)),
    "utf8",
  ),
) as { schemaVersion: number; files: GoldenHierarchyFile[] };

const loadBytes = (relPath: string): Uint8Array =>
  new Uint8Array(readFileSync(resolve(REPO_ROOT, relPath)));
function loadBuffer(relPath: string): ArrayBuffer {
  const bytes = loadBytes(relPath);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
function openGolden(file: GoldenHierarchyFile): Opened {
  const name = basename(file.path);
  if (file.format === "NetCDF-3") {
    const { summary, handle } = openNetcdf3(loadBuffer(file.path), name);
    return { summary, read: (index) => readNetcdfDataset(handle, index) };
  }
  const { summary, handle } = openHdf5(loadBuffer(file.path), name);
  return { summary, read: (index) => readHdf5Dataset(handle, index) };
}

function expectClose(actual: number, expected: number, context: string): void {
  const tolerance = Math.max(1e-6, 1e-5 * Math.abs(expected));
  const difference = Math.abs(actual - expected);
  expect(
    difference,
    `${context}: ${actual} vs ${expected} (diff ${difference}, tol ${tolerance})`,
  ).toBeLessThanOrEqual(tolerance);
}

function expectOptionalClose(actual: number | null, expected: GoldenNumber | null, context: string): void {
  if (expected === null) {
    expect(actual, `${context}: expected null`).toBeNull();
    return;
  }
  expect(actual, `${context}: expected number`).not.toBeNull();
  if (expected === "NaN") expect(Number.isNaN(actual), `${context}: expected NaN`).toBe(true);
  else if (expected === "Inf") expect(actual, `${context}: expected Inf`).toBe(Infinity);
  else if (expected === "-Inf") expect(actual, `${context}: expected -Inf`).toBe(-Infinity);
  else expectClose(actual as number, expected, context);
}

function expectAttributes(
  actual: HierarchyAttribute[], expected: GoldenAttribute[], context: string,
): void {
  const byName = new Map(actual.map((attribute) => [attribute.name, attribute.value]));
  expect(byName.size, `${context}: attribute count`).toBe(expected.length);
  for (const attribute of expected) {
    const value = byName.get(attribute.name);
    const label = `${context} attribute ${attribute.name}`;
    expect(value, `${label}: missing`).toBeDefined();
    if (attribute.reference) {
      expect(typeof value, `${label}: display type`).toBe("string");
      expect((value as string).length, `${label}: non-empty display`).toBeGreaterThan(0);
    } else {
      expect(value, label).toBe(attribute.value);
    }
  }
}

function collectGroups(node: HierarchyNode, out: Map<string, HierarchyNode>): void {
  for (const child of node.children ?? []) {
    if (child.children !== undefined) {
      out.set(child.path, child);
      collectGroups(child, out);
    }
  }
}

describe.each(golden.files.map((file) => [file.path, file] as const))(
  "h5py/scipy hierarchy golden reference: %s",
  (_filePath, file) => {
    it("matches format, counts, dimensions, tree paths, group and root attributes", () => {
      const { summary } = openGolden(file);
      expect(summary.format, file.path).toBe(file.format);
      expect(summary.groupCount, `${file.path} groupCount`).toBe(file.groupCount);
      expect(summary.datasetCount, `${file.path} datasetCount`).toBe(file.datasetCount);
      if (file.dimensions !== undefined) expect(summary.dimensions).toEqual(file.dimensions);
      expectAttributes(summary.root.attributes, file.rootAttributes, `${file.path} root`);
      const groups = new Map<string, HierarchyNode>();
      collectGroups(summary.root, groups);
      expect([...groups.keys()].sort(), `${file.path} group paths`)
        .toEqual(file.groups.map((group) => group.path));
      for (const expected of file.groups) {
        expectAttributes(groups.get(expected.path)!.attributes, expected.attributes, `${file.path} ${expected.path}`);
      }
      const paths = hierarchyDatasets(summary).map((node) => node.path);
      expect([...paths].sort(), `${file.path} dataset paths`)
        .toEqual(file.datasets.map((dataset) => dataset.path));
    });

    it("matches dataset metadata, attributes and fill values", () => {
      const { summary } = openGolden(file);
      const actualByPath = new Map(
        hierarchyDatasets(summary).map((node) => [node.path, node.dataset!]),
      );
      for (const expected of file.datasets) {
        const actual = actualByPath.get(expected.path);
        const context = `${file.path} ${expected.path}`;
        expect(actual, `${context}: missing`).toBeDefined();
        expect(actual!.shape, `${context} shape`).toEqual(expected.shape);
        expect(actual!.dtype, `${context} dtype`).toBe(expected.dtype);
        expect(actual!.kind, `${context} kind`).toBe(expected.kind);
        expectAttributes(actual!.attributes, expected.attributes, context);
        expectOptionalClose(actual!.fillValue ?? null, expected.fillValue, `${context} fillValue`);
        if (expected.unsupportedCompound) {
          expect(actual!.kind, `${context} compound kind`).toBe("unsupported");
          expect(actual!.reason, `${context} compound reason`).toMatch(/Compound datasets are not supported/);
        }
      }
    });

    it("matches supported decoded datasets, fill sentinels, NaN positions and finite stats", () => {
      const { summary, read } = openGolden(file);
      const actualByPath = new Map(
        hierarchyDatasets(summary).map((node) => [node.path, node.dataset!]),
      );
      for (const expected of file.datasets) {
        const context = `${file.path} ${expected.path}`;
        const dataset = actualByPath.get(expected.path)!;
        if (expected.unsupportedCompound) {
          expect(() => read(dataset.index), `${context}: isolated compound failure`)
            .toThrow(/Compound|unsupported/i);
          continue;
        }
        if (expected.dimensionOnly) {
          expect(expected.values, `${context}: dimension-only has no golden values`).toBeNull();
          continue;
        }
        const decoded = read(dataset.index);
        expect(decoded.shape, `${context} decoded shape`).toEqual(expected.shape);
        expect(decoded.kind, `${context} decoded kind`).toBe(dataset.kind);
        const values = expected.values!;
        if (expected.kind === "string") {
          expect(decoded.kind, `${context}: string kind`).toBe("string");
          if (decoded.kind !== "string") throw new Error(`${context}: expected string`);
          expect(Array.from(decoded.values), `${context} string values`).toEqual(values);
          continue;
        }
        expect(decoded.kind, `${context}: numeric kind`).toBe("numeric");
        if (decoded.kind !== "numeric") throw new Error(`${context}: expected numeric`);
        expect(decoded.values, `${context} value count`).toHaveLength(values.length);
        for (const position of expected.nanPositions ?? []) {
          expect(Number.isNaN(decoded.values[position]), `${context} NaN at ${position}`).toBe(true);
        }
        for (const position of expected.fillPositions ?? []) {
          expect(typeof expected.fillValue, `${context} fill sentinel type`).toBe("number");
          expect(decoded.values[position], `${context} fill sentinel at ${position}`)
            .toBe(expected.fillValue as number);
        }
        const fillPositions = new Set(expected.fillPositions ?? []);
        let finiteCount = 0;
        let minimum = Infinity;
        let maximum = -Infinity;
        values.forEach((encoded, index) => {
          const actual = decoded.values[index];
          const pixel = `${context}[${index}]`;
          if (typeof encoded === "string") {
            if (encoded === "NaN") expect(Number.isNaN(actual), `${pixel}: expected NaN`).toBe(true);
            else if (encoded === "Inf") expect(actual, `${pixel}: expected Inf`).toBe(Infinity);
            else expect(actual, `${pixel}: expected -Inf`).toBe(-Infinity);
            return;
          }
          expect(Number.isFinite(actual), `${pixel}: not finite (${actual})`).toBe(true);
          expectClose(actual, encoded, pixel);
          if (fillPositions.has(index)) return;
          finiteCount += 1;
          minimum = Math.min(minimum, actual);
          maximum = Math.max(maximum, actual);
        });
        expect(finiteCount, `${context} finiteCount`).toBe(expected.finiteCount);
        if ((expected.finiteCount ?? 0) > 0) {
          expectClose(minimum, expected.min as number, `${context} min`);
          expectClose(maximum, expected.max as number, `${context} max`);
        } else {
          expect(expected.min, `${context} min`).toBeNull();
          expect(expected.max, `${context} max`).toBeNull();
        }
      }
    });

    it("routeFile identifies the golden file as HDF5 or NETCDF3", async () => {
      const route = await routeFile(new File([loadBytes(file.path)], basename(file.path)));
      expect(route.format, file.path).toBe(file.routeFormat);
    });
  },
);
