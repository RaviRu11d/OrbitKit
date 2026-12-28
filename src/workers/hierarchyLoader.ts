/**
 * Worker-side hierarchy state for HDF5/NetCDF-4 and classic NetCDF-3 files.
 * Loads one file, caches decoded datasets, and serves table/preview RPCs using
 * the existing hduIndex field so WorkerManager needs no new pending maps.
 */
import type { Preview } from "../parsers/fitsPreview";
import type { CellValue, TableColumnMeta, TablePage, TableSchema } from "../core/tableTypes";
import {
  MAX_HIERARCHY_BYTES, findHierarchyDataset,
  type DecodedHierarchyDataset, type HierarchyDataset, type HierarchySummary,
} from "../parsers/hdf5Types";
import { openHdf5, readHdf5Dataset, type Hdf5Handle } from "../parsers/hdf5Parser";
import { openNetcdf3, readNetcdfDataset, type NetcdfHandle } from "../parsers/netcdfParser";

type HierarchyInput = "HDF5" | "NETCDF3";
interface ActiveHierarchy {
  format: HierarchyInput; summary: HierarchySummary; handle: Hdf5Handle | NetcdfHandle;
  decoded: Map<number, DecodedHierarchyDataset>; schemas: Map<number, TableSchema>;
}
let active: ActiveHierarchy | null = null;

export interface HierarchyWorkerRequest {
  id: number; type: "preview" | "tableSchema" | "tablePage" | "tableColumn"; hduIndex: number;
  maxDim?: number; slice?: number; startRow?: number; count?: number; colIndex?: number;
}
interface WorkerPost { postMessage(message: unknown, transfer?: Transferable[]): void; }

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** Drop cached state at the start of every load, regardless of file format. */
export function resetHierarchy(): void { active = null; }
export function isHierarchyActive(): boolean { return active !== null; }

export async function loadHierarchy(format: HierarchyInput, file: File): Promise<HierarchySummary> {
  active = null;
  if (file.size > MAX_HIERARCHY_BYTES) {
    throw new Error(`File is too large for in-memory HDF5/NetCDF parsing (${file.size.toLocaleString()} bytes; limit ${MAX_HIERARCHY_BYTES.toLocaleString()} bytes).`);
  }
  let buffer: ArrayBuffer;
  try { buffer = await file.arrayBuffer(); } catch (error) {
    throw new Error(`Could not read "${file.name}": ${errorText(error)}.`);
  }
  if (buffer.byteLength > MAX_HIERARCHY_BYTES) {
    throw new Error(`File is too large for in-memory HDF5/NetCDF parsing (${buffer.byteLength.toLocaleString()} bytes; limit ${MAX_HIERARCHY_BYTES.toLocaleString()} bytes).`);
  }
  if (format === "HDF5") {
    const opened = openHdf5(buffer, file.name);
    active = { format, summary: opened.summary, handle: opened.handle, decoded: new Map(), schemas: new Map() };
    return opened.summary;
  }
  const opened = openNetcdf3(buffer, file.name);
  active = { format, summary: opened.summary, handle: opened.handle, decoded: new Map(), schemas: new Map() };
  return opened.summary;
}

function requireActive(): ActiveHierarchy {
  if (active === null) throw new Error("no HDF5/NetCDF file loaded");
  return active;
}

function nodeFor(
  state: ActiveHierarchy, index: number,
): { node: NonNullable<ReturnType<typeof findHierarchyDataset>>; dataset: HierarchyDataset } {
  const node = findHierarchyDataset(state.summary, index);
  if (node?.dataset === undefined) throw new Error(`Dataset ${index} not found`);
  return { node, dataset: node.dataset };
}

function decodedFor(state: ActiveHierarchy, index: number): DecodedHierarchyDataset {
  const cached = state.decoded.get(index);
  if (cached !== undefined) return cached;
  const data = state.format === "HDF5"
    ? readHdf5Dataset(state.handle as Hdf5Handle, index)
    : readNetcdfDataset(state.handle as NetcdfHandle, index);
  state.decoded.set(index, data);
  return data;
}

function unitOf(dataset: HierarchyDataset): string {
  const attribute = dataset.attributes.find((item) => item.name === "unit" || item.name === "units");
  return attribute?.value ?? "";
}
function isNumericDtype(dtype: string): boolean { return /^(?:u?int|float)\d+$/.test(dtype); }

function schemaFor(state: ActiveHierarchy, index: number): TableSchema {
  const cached = state.schemas.get(index);
  if (cached !== undefined) return cached;
  const { dataset } = nodeFor(state, index);
  const data = decodedFor(state, index);
  if (data.shape.length !== 1) {
    throw new Error(`Dataset "${dataset.path}" is ${data.shape.length}D; only one-dimensional datasets can be shown as tables.`);
  }
  let columns: TableColumnMeta[];
  if (data.kind === "numeric") {
    columns = [
      { index: 0, name: "index", unit: "", kind: "number", plottable: true },
      { index: 1, name: "value", unit: unitOf(dataset), kind: "number", plottable: true },
    ];
  } else if (data.kind === "string") {
    columns = [
      { index: 0, name: "index", unit: "", kind: "number", plottable: true },
      { index: 1, name: "value", unit: "", kind: "string", plottable: false },
    ];
  } else {
    columns = data.fields.map((field, fieldIndex) => {
      const numeric = isNumericDtype(field.dtype);
      return {
        index: fieldIndex, name: field.name, unit: "",
        kind: numeric ? "number" : "string", plottable: numeric,
      };
    });
  }
  const schema: TableSchema = { rowCount: Math.max(0, Math.trunc(data.shape[0] ?? 0)), columns };
  state.schemas.set(index, schema);
  return schema;
}

function cellOf(value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  return String(value);
}

function pageFor(state: ActiveHierarchy, index: number, startRow: number, count: number): TablePage {
  const schema = schemaFor(state, index);
  const data = decodedFor(state, index);
  const total = schema.rowCount;
  const start = Number.isFinite(startRow) ? Math.min(Math.max(Math.trunc(startRow), 0), total) : 0;
  const requested = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  const end = Math.min(total, start + requested);
  const rows: CellValue[][] = [];
  if (data.kind === "numeric") {
    for (let row = start; row < end; row++) {
      const value = data.values[row];
      rows.push([row, Number.isFinite(value) ? value : null]);
    }
  } else if (data.kind === "string") {
    for (let row = start; row < end; row++) rows.push([row, data.values[row] ?? ""]);
  } else {
    for (let row = start; row < end; row++) rows.push((data.rows[row] ?? []).map(cellOf));
  }
  return { startRow: start, rowCount: rows.length, totalRows: total, rows };
}

function columnFor(state: ActiveHierarchy, index: number, colIndex: number): Float64Array {
  const schema = schemaFor(state, index);
  const data = decodedFor(state, index);
  const column = Number.isFinite(colIndex) ? Math.trunc(colIndex) : -1;
  const meta = schema.columns[column];
  if (meta === undefined) throw new Error(`Column ${colIndex} not found in dataset.`);
  if (!meta.plottable) throw new Error(`Column "${meta.name}" is not numeric and cannot be plotted.`);
  const out = new Float64Array(schema.rowCount);
  if (data.kind === "numeric") {
    if (column === 0) {
      for (let row = 0; row < out.length; row++) out[row] = row;
    } else {
      out.set(data.values.subarray(0, out.length));
    }
  } else if (data.kind === "compound") {
    for (let row = 0; row < out.length; row++) {
      const value = (data.rows[row] ?? [])[column];
      out[row] = typeof value === "number" && Number.isFinite(value) ? value : NaN;
    }
  } else if (column === 0) {
    for (let row = 0; row < out.length; row++) out[row] = row;
  }
  return out;
}

function previewFor(state: ActiveHierarchy, index: number, maxDim: number, slice: number): Preview {
  const { dataset } = nodeFor(state, index);
  const data = decodedFor(state, index);
  if (data.kind !== "numeric") throw new Error(`Dataset "${dataset.path}" has no numeric pixels to preview.`);
  let depth = 1, height = 0, width = 0;
  if (data.shape.length === 2) {
    [height, width] = data.shape;
  } else if (data.shape.length === 3) {
    [depth, height, width] = data.shape;
  } else {
    throw new Error(`Only 2D images and 3D cubes can be previewed; dataset "${dataset.path}" is ${data.shape.length}D.`);
  }
  if (depth <= 0 || width <= 0 || height <= 0) throw new Error(`Dataset "${dataset.path}" has no pixels to preview.`);
  const safeSlice = Math.min(Math.max(Number.isFinite(slice) ? Math.trunc(slice) : 0, 0), depth - 1);
  const limit = Number.isFinite(maxDim) && maxDim >= 1 ? Math.min(Math.trunc(maxDim), 4096) : 1024;
  const step = Math.max(1, Math.ceil(Math.max(width, height) / limit));
  const outWidth = Math.ceil(width / step), outHeight = Math.ceil(height / step);
  const output = new Float32Array(outWidth * outHeight);
  const sliceBase = safeSlice * height * width;
  let min = Infinity, max = -Infinity;
  // Source rows are top-down; OrbitKit Preview rows are bottom-up (row 0 at bottom).
  for (let outRow = 0; outRow < outHeight; outRow++) {
    const sourceBase = sliceBase + outRow * step * width;
    const targetBase = (outHeight - 1 - outRow) * outWidth;
    for (let outCol = 0; outCol < outWidth; outCol++) {
      const value = data.values[sourceBase + outCol * step];
      output[targetBase + outCol] = value;
      if (Number.isFinite(value)) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
  }
  if (min === Infinity) { min = 0; max = 1; }
  return {
    width: outWidth, height: outHeight, data: output, min, max,
    srcWidth: width, srcHeight: height, step,
  };
}

/** Serve an active hierarchy preview/table request and post the response. */
export async function handleHierarchyRequest(post: WorkerPost, request: HierarchyWorkerRequest): Promise<void> {
  const { id } = request;
  try {
    const state = requireActive();
    if (request.type === "preview") {
      const preview = previewFor(state, request.hduIndex, request.maxDim ?? 1024, request.slice ?? 0);
      post.postMessage({ id, ok: true, preview }, [preview.data.buffer]);
    } else if (request.type === "tableSchema") {
      post.postMessage({ id, ok: true, tableSchema: schemaFor(state, request.hduIndex) });
    } else if (request.type === "tablePage") {
      post.postMessage({
        id, ok: true,
        tablePage: pageFor(state, request.hduIndex, request.startRow ?? 0, request.count ?? 0),
      });
    } else if (request.type === "tableColumn") {
      const tableColumn = columnFor(state, request.hduIndex, request.colIndex ?? 0);
      post.postMessage({ id, ok: true, tableColumn }, [tableColumn.buffer]);
    } else {
      throw new Error(`Unsupported hierarchy request type "${String((request as { type?: unknown }).type)}".`);
    }
  } catch (error) {
    post.postMessage({ id, ok: false, error: errorText(error) });
  }
}
