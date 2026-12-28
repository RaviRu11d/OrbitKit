/**
 * DOM-free classic NetCDF-3 reader built on netcdfjs. Classic files are flat
 * (no groups), so variables become root-level dataset nodes. Pure JS only.
 */
import { NetCDFReader, type Variable } from "netcdfjs";
import {
  MAX_HIERARCHY_BYTES, MAX_HIERARCHY_ELEMENTS, attributeText, clipText, elementCount, firstNumber,
  type DecodedHierarchyDataset, type HierarchyAttribute, type HierarchyDataset,
  type HierarchyDatasetKind, type HierarchyNode, type HierarchySummary,
} from "./hdf5Types";

const CDF_SIGNATURE = [0x43, 0x44, 0x46]; // "CDF"
const TYPE_INFO: Record<string, { label: string; kind: HierarchyDatasetKind }> = {
  byte: { label: "int8", kind: "numeric" },
  char: { label: "char", kind: "string" },
  short: { label: "int16", kind: "numeric" },
  int: { label: "int32", kind: "numeric" },
  float: { label: "float32", kind: "numeric" },
  double: { label: "float64", kind: "numeric" },
};

interface RawAttribute { name: string; value: unknown; }
export interface NetcdfEntry {
  name: string; path: string; variable: Variable; shape: number[];
  kind: HierarchyDatasetKind; reason?: string;
}
export interface NetcdfHandle {
  readonly reader: NetCDFReader;
  readonly entries: Map<number, NetcdfEntry>;
}
export interface OpenedNetcdf { summary: HierarchySummary; handle: NetcdfHandle; }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function checkBuffer(buffer: ArrayBuffer): void {
  if (buffer.byteLength > MAX_HIERARCHY_BYTES) {
    throw new Error(`file is too large for in-memory NetCDF-3 parsing (${buffer.byteLength} bytes; limit ${MAX_HIERARCHY_BYTES} bytes)`);
  }
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  const magic = head.length >= 4 && CDF_SIGNATURE.every((byte, i) => head[i] === byte) &&
    (head[3] === 0x01 || head[3] === 0x02);
  if (!magic) {
    throw new Error("not a classic NetCDF-3 file: the CDF\\x01/CDF\\x02 signature is missing or truncated");
  }
}

function rawAttributes(raw: unknown): RawAttribute[] {
  if (!Array.isArray(raw)) return [];
  const out: RawAttribute[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const record = item as { name?: unknown; value?: unknown };
    if (typeof record.name === "string") out.push({ name: record.name, value: record.value });
  }
  return out;
}

function displayAttributes(raw: unknown): HierarchyAttribute[] {
  return rawAttributes(raw).map((attribute) => ({
    name: attribute.name, value: attributeText(attribute.value),
  }));
}

function fillValueOf(raw: unknown): number | undefined {
  const list = rawAttributes(raw);
  const fill = list.find((attribute) => attribute.name === "_FillValue");
  const missing = list.find((attribute) => attribute.name === "missing_value");
  return firstNumber(fill?.value) ?? firstNumber(missing?.value);
}

function flatten(value: unknown, out: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, out);
    return;
  }
  out.push(value);
}

function variableData(
  reader: NetCDFReader, entry: NetcdfEntry, expected: number,
): DecodedHierarchyDataset {
  let raw: unknown;
  try { raw = reader.getDataVariable(entry.variable); } catch (error) {
    throw new Error(`Could not decode NetCDF variable "${entry.path}": ${clipText(errorText(error))}.`);
  }
  const flat: unknown[] = [];
  flatten(raw, flat);
  if (flat.length !== expected) {
    throw new Error(`Variable "${entry.path}" has no complete stored data (expected ${expected} values, got ${flat.length}).`);
  }
  if (entry.kind === "string") {
    const values = flat.map((item) => (item === null || item === undefined ? "" : String(item).replace(/\0+$/g, "")));
    return { kind: "string", shape: [...entry.shape], values };
  }
  const values = new Float64Array(expected);
  for (let i = 0; i < expected; i++) {
    const item = flat[i];
    values[i] = item === null || item === undefined ? NaN : Number(item);
  }
  return { kind: "numeric", shape: [...entry.shape], values };
}

/** Open a classic NetCDF-3 buffer, list its variables, and keep the reader. */
export function openNetcdf3(buffer: ArrayBuffer, fileName = ""): OpenedNetcdf {
  try { checkBuffer(buffer); } catch (error) {
    const detail = errorText(error);
    const namePart = fileName === "" ? "" : ` "${fileName}"`;
    throw new Error(`Could not read NetCDF-3 file${namePart}: ${detail}.`);
  }
  let reader: NetCDFReader;
  try { reader = new NetCDFReader(buffer); } catch (error) {
    throw new Error(`Could not read NetCDF-3 file: the file is corrupt, truncated, or unsupported (${clipText(errorText(error))}).`);
  }
  const rawDims = (() => { try { return reader.dimensions; } catch { return undefined; } })();
  const dimList = Array.isArray(rawDims) ? rawDims : [];
  const record = (() => { try { return reader.recordDimension; } catch { return undefined; } })();
  const recordId = typeof record?.id === "number" ? record.id : undefined;
  const recordLength = typeof record?.length === "number" ? record.length : undefined;
  const dimSize = (index: number): number => {
    const dim = dimList[index];
    if (dim === undefined) return 0;
    const declared = Number.isFinite(Number(dim.size)) ? Math.max(0, Math.trunc(Number(dim.size))) : 0;
    if (index === recordId && recordLength !== undefined) return Math.max(0, Math.trunc(recordLength));
    return declared;
  };
  let variables: Variable[];
  try {
    const rawVariables = reader.variables;
    variables = Array.isArray(rawVariables) ? rawVariables : [];
  } catch (error) {
    throw new Error(`Could not read NetCDF-3 variables (${clipText(errorText(error))}).`);
  }
  const entries: NetcdfHandle["entries"] = new Map();
  const children: HierarchyNode[] = [];
  variables.forEach((variable, index) => {
    const path = `/${variable.name}`;
    const rawAttrs = (variable as unknown as { attributes?: unknown }).attributes;
    const attributes = displayAttributes(rawAttrs);
    const shape = (Array.isArray(variable.dimensions) ? variable.dimensions : []).map(dimSize);
    const info = TYPE_INFO[variable.type];
    const dataset: HierarchyDataset = {
      index, name: variable.name, path, shape,
      dtype: info?.label ?? "unsupported",
      kind: info?.kind ?? "unsupported",
      attributes,
    };
    const fill = fillValueOf(rawAttrs);
    if (fill !== undefined) dataset.fillValue = fill;
    if (info === undefined) {
      dataset.reason = `netcdfjs cannot decode the NetCDF variable type "${String(variable.type)}".`;
    }
    entries.set(index, {
      name: variable.name, path, variable, shape, kind: dataset.kind, reason: dataset.reason,
    });
    children.push({ name: variable.name, path, attributes, dataset });
  });
  let rootAttributes: HierarchyAttribute[] = [];
  try { rootAttributes = displayAttributes(reader.globalAttributes); } catch { rootAttributes = []; }
  const root: HierarchyNode = { name: "/", path: "/", attributes: rootAttributes, children };
  const dimensions = dimList.map((dim, index) => ({ name: String(dim.name ?? `dim_${index}`), size: dimSize(index) }));
  const summary: HierarchySummary = {
    format: "NetCDF-3", root, groupCount: 0, datasetCount: variables.length, dimensions,
  };
  return { summary, handle: { reader, entries } };
}

/** Decode one NetCDF-3 numeric or char variable into a flat dataset. */
export function readNetcdfDataset(handle: NetcdfHandle, index: number): DecodedHierarchyDataset {
  const entry = handle.entries.get(index);
  if (entry === undefined) throw new Error(`Dataset ${index} not found.`);
  if (entry.reason !== undefined) throw new Error(`Variable "${entry.path}" ${entry.reason}`);
  const expected = elementCount(entry.shape);
  if (expected > MAX_HIERARCHY_ELEMENTS) {
    throw new Error(`Variable "${entry.path}" is too large to decode in memory (${expected.toLocaleString()} elements; limit ${MAX_HIERARCHY_ELEMENTS.toLocaleString()}).`);
  }
  return variableData(handle.reader, entry, expected);
}
