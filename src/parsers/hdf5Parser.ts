/**
 * DOM-free HDF5 / NetCDF-4 tree scanner and dataset reader built on jsfive.
 * jsfive is pure JS (no WebAssembly); this module isolates its quirks and
 * turns unsupported filters/layouts/types into plain-language reasons.
 */
import * as hdf5 from "jsfive";
import {
  MAX_HIERARCHY_BYTES, MAX_HIERARCHY_ELEMENTS, attributeList, clipText, elementCount, firstNumber,
  type DecodedHierarchyDataset, type HierarchyAttribute, type HierarchyDataset,
  type HierarchyDatasetKind, type HierarchyFormat, type HierarchyNode, type HierarchySummary,
} from "./hdf5Types";

const HDF5_SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
const SUPPORTED_FILTERS = new Set([1, 2, 3]);
const FILTER_NAMES: Record<number, string> = {
  4: "SZIP", 5: "NBIT", 6: "scale-offset", 32000: "LZF", 32004: "LZF", 32015: "Zstandard",
};
const MAX_DEPTH = 64, MAX_TREE_NODES = 50_000;
const TRUNCATED = "Could not read HDF5 file: the file is corrupt, truncated, or uses an unsupported HDF5 feature";

interface J5Message { get(key: string): unknown; }
interface J5DataObjects {
  msgs?: J5Message[];
  filter_pipeline?: Array<Map<string, unknown>> | null;
}
type J5Dataset = hdf5.Dataset & { _dataobjects?: J5DataObjects };
type J5Group = hdf5.Group & { _dataobjects?: { offset?: number } };

export interface Hdf5Entry {
  path: string; shape: number[]; dtype: string; kind: HierarchyDatasetKind; reason?: string;
}
export interface Hdf5Handle {
  readonly file: hdf5.File;
  readonly buffer: ArrayBuffer;
  readonly entries: Map<number, Hdf5Entry>;
}
export interface OpenedHdf5 { summary: HierarchySummary; handle: Hdf5Handle; }

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

function checkBuffer(buffer: ArrayBuffer): void {
  if (buffer.byteLength > MAX_HIERARCHY_BYTES) {
    throw new Error(`file is too large for in-memory HDF5 parsing (${buffer.byteLength} bytes; limit ${MAX_HIERARCHY_BYTES} bytes)`);
  }
  const head = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
  if (head.length !== 8 || !HDF5_SIGNATURE.every((byte, i) => head[i] === byte)) {
    throw new Error("not an HDF5/NetCDF-4 file: the \\x89HDF\\r\\n\\x1a\\n signature is missing or truncated");
  }
}

function safeAttrs(owner: { readonly attrs: Record<string, unknown> }): HierarchyAttribute[] {
  try { return attributeList(owner.attrs); } catch { return []; }
}

function rawAttr(raw: Record<string, unknown> | null, name: string): unknown {
  return raw !== null && Object.prototype.hasOwnProperty.call(raw, name) ? raw[name] : undefined;
}

function fillValueOf(raw: Record<string, unknown> | null): number | undefined {
  return firstNumber(rawAttr(raw, "_FillValue")) ?? firstNumber(rawAttr(raw, "missing_value"));
}

interface TypeInfo { label: string; kind: HierarchyDatasetKind; note?: string; reason?: string; }

function typeInfo(rawDtype: unknown): TypeInfo {
  if (typeof rawDtype === "string") {
    const fixed = /^S(\d+)$/.exec(rawDtype);
    if (fixed) return { label: `string[${fixed[1]}]`, kind: "string" };
    const numeric = /^[<>=|]?([iuf])(\d+)$/.exec(rawDtype);
    if (numeric) {
      const prefix = numeric[1] === "f" ? "float" : numeric[1] === "i" ? "int" : "uint";
      const bits = Number(numeric[2]) * 8;
      const note = bits === 64 && numeric[1] !== "f"
        ? "64-bit integers are read as JavaScript numbers; values above 2^53 are approximate." : undefined;
      return { label: `${prefix}${bits}`, kind: "numeric", note };
    }
  }
  if (Array.isArray(rawDtype) && rawDtype[0] === "VLEN_STRING") return { label: "string (variable length)", kind: "string" };
  return {
    label: "unsupported", kind: "unsupported",
    reason: "jsfive 0.4.2 cannot decode this HDF5 datatype (references, arrays, enums, and similar types are unsupported).",
  };
}

function filterName(id: number): string { return FILTER_NAMES[id] ?? `id ${id}`; }

/** Preflight jsfive's internal layout/filter metadata before reading data. */
function preflight(dataset: J5Dataset, buffer: ArrayBuffer): string | undefined {
  const objects = dataset._dataobjects;
  if (objects === undefined || !Array.isArray(objects.msgs)) return undefined;
  const messages = objects.msgs;
  const offset = Number(messages.find((message) => message.get("type") === 8)?.get("offset_to_message"));
  let layoutClass: number | undefined;
  if (Number.isFinite(offset) && offset >= 0 && offset + 4 <= buffer.byteLength) {
    const view = new DataView(buffer), version = view.getUint8(offset);
    layoutClass = version <= 2 ? view.getUint8(offset + 2) : view.getUint8(offset + 1);
  }
  if (messages.some((message) => message.get("type") === 7)) {
    return "uses external data storage, which is not supported; re-save it with data stored inside the file.";
  }
  if (layoutClass === 3) return "uses virtual dataset storage, which jsfive cannot read.";
  if (layoutClass === 0) return "uses compact (object-header) storage, which jsfive cannot read; re-save it as contiguous or chunked.";
  if (layoutClass !== undefined && layoutClass !== 1 && layoutClass !== 2) {
    return `uses an unsupported data layout (class ${layoutClass}).`;
  }
  try {
    const pipeline = objects.filter_pipeline;
    for (const filter of Array.isArray(pipeline) ? pipeline : []) {
      const id = Number(filter instanceof Map ? filter.get("filter_id") : NaN);
      if (!SUPPORTED_FILTERS.has(id)) {
        return `uses the unsupported HDF5 filter ${filterName(id)} (id ${Number.isFinite(id) ? id : "unknown"}). Re-save without LZF/SZIP or other optional filters.`;
      }
    }
  } catch (error) {
    return `has an unreadable filter pipeline (${errorText(error)}).`;
  }
  return undefined;
}

function scalarText(dataset: J5Dataset): string | undefined {
  try {
    const raw = dataset.value, first = Array.isArray(raw) ? raw[0] : raw;
    if (first === null || first === undefined) return undefined;
    return typeof first === "number" ? String(first) : clipText(String(first).replace(/\0+$/g, ""));
  } catch { return undefined; }
}

function unsupportedEntry(index: number, name: string, path: string, reason: string, dtype = "unavailable", shape: number[] = []): HierarchyDataset {
  return { index, name, path, shape, dtype, kind: "unsupported", attributes: [], reason };
}

function readDatasetNode(dataset: J5Dataset, index: number, name: string, path: string, buffer: ArrayBuffer): { dataset: HierarchyDataset; scale: boolean } {
  const rawAttributes = (() => { try { return dataset.attrs; } catch { return null; } })();
  const attributes = rawAttributes !== null ? attributeList(rawAttributes) : [];
  const scale = attributes.some((attribute) => attribute.name === "CLASS" && attribute.value.includes("DIMENSION_SCALE"));
  let shape: number[];
  try { shape = Array.from(dataset.shape ?? []); } catch (error) {
    return { dataset: unsupportedEntry(index, name, path, `Could not read dataset shape (${errorText(error)}).`), scale };
  }
  let rawDtype: unknown;
  try { rawDtype = dataset.dtype; } catch (error) {
    const message = errorText(error), compound = /compound/i.test(message);
    const reason = compound
      ? "Compound datasets are not supported by jsfive 0.4.2. The rest of the file is still readable."
      : `jsfive 0.4.2 cannot decode this dataset datatype (${clipText(message)}).`;
    return { dataset: { ...unsupportedEntry(index, name, path, reason, compound ? "compound" : "unavailable", shape), attributes }, scale };
  }
  const info = typeInfo(rawDtype), blocked = info.reason ?? preflight(dataset, buffer);
  const datasetMeta: HierarchyDataset = {
    index, name, path, shape, dtype: info.label, kind: blocked === undefined ? info.kind : "unsupported", attributes,
  };
  const fill = fillValueOf(rawAttributes);
  if (fill !== undefined) datasetMeta.fillValue = fill;
  if (info.note !== undefined) datasetMeta.note = info.note;
  if (blocked !== undefined) datasetMeta.reason = blocked;
  if (blocked === undefined && shape.length === 0) {
    const text = scalarText(dataset);
    if (text !== undefined) datasetMeta.scalarValue = text;
  }
  return { dataset: datasetMeta, scale };
}

/** Open an HDF5 buffer, recursively scan its tree, and keep the jsfive handle. */
export function openHdf5(buffer: ArrayBuffer, fileName = ""): OpenedHdf5 {
  try { checkBuffer(buffer); } catch (error) { throw new Error(`Could not read HDF5 file: ${errorText(error)}.`); }
  let file: hdf5.File;
  try { file = new hdf5.File(buffer, fileName); } catch (error) {
    throw new Error(`${TRUNCATED} (${clipText(errorText(error))}).`);
  }
  const entries: Hdf5Handle["entries"] = new Map(), visitedGroups = new Set<number>();
  const counters = { datasets: 0, groups: 0, nodes: 0, dimensionScale: false };
  const rootAttributes = safeAttrs(file);

  function scanGroup(group: J5Group, path: string, depth: number): HierarchyNode[] {
    let keys: string[];
    try { keys = group.keys; } catch { return []; }
    const children: HierarchyNode[] = [];
    for (const key of keys) {
      if (counters.nodes >= MAX_TREE_NODES || depth > MAX_DEPTH) break;
      counters.nodes++;
      const childPath = path === "/" ? `/${key}` : `${path}/${key}`;
      let child: unknown;
      try { child = group.get(key); } catch (error) {
        const index = counters.datasets++, dataset = unsupportedEntry(index, key, childPath, `Could not open this entry (${clipText(errorText(error))}).`);
        entries.set(index, { path: childPath, shape: [], dtype: dataset.dtype, kind: "unsupported", reason: dataset.reason });
        children.push({ name: key, path: childPath, attributes: [], dataset });
        continue;
      }
      if (child instanceof hdf5.Dataset) {
        const index = counters.datasets++, { dataset, scale } = readDatasetNode(child as J5Dataset, index, key, childPath, buffer);
        if (scale) counters.dimensionScale = true;
        entries.set(index, { path: childPath, shape: dataset.shape, dtype: dataset.dtype, kind: dataset.kind, reason: dataset.reason });
        children.push({ name: key, path: childPath, attributes: dataset.attributes, dataset });
      } else if (child instanceof hdf5.Group) {
        const childGroup = child as J5Group, offset = childGroup._dataobjects?.offset;
        if (typeof offset === "number") {
          if (visitedGroups.has(offset)) continue;
          visitedGroups.add(offset);
        }
        counters.groups++;
        const attrs = safeAttrs(childGroup);
        if (attrs.some((attribute) => attribute.name === "CLASS" && attribute.value.includes("DIMENSION_SCALE"))) counters.dimensionScale = true;
        children.push({ name: key, path: childPath, attributes: attrs, children: scanGroup(childGroup, childPath, depth + 1) });
      }
    }
    return children;
  }

  const root: HierarchyNode = { name: "/", path: "/", attributes: rootAttributes, children: scanGroup(file as J5Group, "/", 0) };
  const netcdfName = /\.(nc|nc4)$/i.test(fileName);
  const ncProperties = rootAttributes.some((attribute) => attribute.name === "_NCProperties");
  const format: HierarchyFormat = netcdfName || ncProperties || counters.dimensionScale ? "NetCDF-4" : "HDF5";
  const summary: HierarchySummary = { format, root, groupCount: counters.groups, datasetCount: counters.datasets };
  return { summary, handle: { file, buffer, entries } };
}

function readError(error: unknown, path: string): Error {
  const message = errorText(error), filter = /Filter with id:(\d+)/i.exec(message);
  if (filter) return new Error(`Dataset "${path}" uses the unsupported HDF5 filter ${filterName(Number(filter[1]))} (id ${filter[1]}).`);
  if (/Compact storage/i.test(message)) return new Error(`Dataset "${path}" uses compact storage, which jsfive cannot read.`);
  return new Error(`Could not decode HDF5 dataset "${path}": ${clipText(message)}.`);
}

/** Decode one numeric or string dataset; unsupported datasets explain their limitation. */
export function readHdf5Dataset(handle: Hdf5Handle, index: number): DecodedHierarchyDataset {
  const entry = handle.entries.get(index);
  if (entry === undefined) throw new Error(`Dataset ${index} not found.`);
  if (entry.reason !== undefined) throw new Error(`Dataset "${entry.path}" ${entry.reason}`);
  const expected = elementCount(entry.shape);
  if (expected > MAX_HIERARCHY_ELEMENTS) {
    throw new Error(`Dataset "${entry.path}" is too large to decode in memory (${expected.toLocaleString()} elements; limit ${MAX_HIERARCHY_ELEMENTS.toLocaleString()}).`);
  }
  let dataset: unknown;
  try { dataset = handle.file.get(entry.path); } catch (error) { throw readError(error, entry.path); }
  if (!(dataset instanceof hdf5.Dataset)) throw new Error(`Dataset "${entry.path}" could not be opened.`);
  let raw: unknown;
  try { raw = (dataset as J5Dataset).value; } catch (error) { throw readError(error, entry.path); }
  const list = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw];
  if (entry.kind === "string") {
    if (list.length !== expected) throw new Error(`Dataset "${entry.path}" has no complete stored string data.`);
    const values = list.map((item) => (item === null || item === undefined ? "" : String(item).replace(/\0+$/g, "")));
    return { kind: "string", shape: [...entry.shape], values };
  }
  if (entry.kind !== "numeric") throw new Error(`Dataset "${entry.path}" has an unsupported datatype (${entry.dtype}).`);
  if (list.length !== expected) throw new Error(`Dataset "${entry.path}" has no complete stored data (expected ${expected} values, got ${list.length}).`);
  const values = new Float64Array(expected);
  for (let i = 0; i < expected; i++) {
    const item = list[i];
    values[i] = item === null || item === undefined ? NaN : Number(item);
  }
  return { kind: "numeric", shape: [...entry.shape], values };
}
