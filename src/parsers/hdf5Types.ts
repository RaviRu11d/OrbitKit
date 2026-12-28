/**
 * Shared hierarchical model for HDF5, NetCDF-4 (HDF5-backed) and classic
 * NetCDF-3 files. Pure data types and small tree helpers; no DOM or parser
 * dependencies, so workers and Vitest can both use it.
 */

export type HierarchyFormat = "HDF5" | "NetCDF-3" | "NetCDF-4";
export type HierarchyDatasetKind =
  | "numeric"
  | "string"
  | "compound"
  | "unsupported";

/** Both readers buffer the whole file and decode whole JS arrays in memory. */
export const MAX_HIERARCHY_BYTES = 256 * 1024 * 1024;
export const MAX_HIERARCHY_ELEMENTS = 16_000_000;

export interface HierarchyAttribute {
  name: string;
  value: string;
}

export interface HierarchyField {
  name: string;
  dtype: string;
}

export interface HierarchyDataset {
  /** Sequential dataset index in tree order; also used by worker RPCs. */
  index: number;
  name: string;
  path: string;
  shape: number[];
  dtype: string;
  kind: HierarchyDatasetKind;
  attributes: HierarchyAttribute[];
  fillValue?: number;
  fields?: HierarchyField[];
  /** Display text for scalar datasets, when readable. */
  scalarValue?: string;
  /** Plain-language explanation for unsupported or approximate data. */
  reason?: string;
  note?: string;
}

export interface HierarchyNode {
  name: string;
  path: string;
  attributes: HierarchyAttribute[];
  children?: HierarchyNode[];
  dataset?: HierarchyDataset;
}

export interface HierarchyDimension {
  name: string;
  size: number;
}

/** Limit long attribute/value strings for the metadata pane. */
export function clipText(text: string, max = 140): string {
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** Format a raw library attribute value defensively (nested arrays, nulls). */
export function attributeText(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return "unsupported attribute type";
  if (typeof value === "string") return clipText(value.replace(/\0+$/g, ""));
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const items = Array.from(value as ArrayLike<unknown>);
    if (depth >= 3) return `[${items.length} values]`;
    const shown = items.slice(0, 8).map((item) => attributeText(item, depth + 1));
    return `[${shown.join(", ")}${items.length > 8 ? ", ..." : ""}]`;
  }
  return clipText(String(value));
}

export function attributeList(raw: Record<string, unknown>): HierarchyAttribute[] {
  return Object.entries(raw).map(([name, value]) => ({ name, value: attributeText(value) }));
}

/** First finite numeric scalar in an attribute value (arrays allowed). */
export function firstNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    for (const item of Array.from(value as ArrayLike<unknown>)) {
      const found = firstNumber(item);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export interface HierarchySummary {
  format: HierarchyFormat;
  root: HierarchyNode;
  groupCount: number;
  datasetCount: number;
  dimensions?: HierarchyDimension[];
}

/** Decoded data ready for table/preview routing in the worker. */
export type DecodedHierarchyDataset =
  | { kind: "numeric"; shape: number[]; values: Float64Array }
  | { kind: "string"; shape: number[]; values: string[] }
  | {
      kind: "compound";
      shape: number[];
      fields: HierarchyField[];
      rows: Array<Array<number | string | null>>;
    };

function collect(node: HierarchyNode, out: HierarchyNode[]): void {
  if (node.dataset !== undefined) out.push(node);
  for (const child of node.children ?? []) collect(child, out);
}

/** Dataset nodes in the same pre-order used for sequential indices. */
export function hierarchyDatasets(summary: HierarchySummary): HierarchyNode[] {
  const out: HierarchyNode[] = [];
  collect(summary.root, out);
  return out;
}

export function findHierarchyDataset(
  summary: HierarchySummary,
  index: number,
): HierarchyNode | null {
  return hierarchyDatasets(summary).find((node) => node.dataset?.index === index) ?? null;
}

export function elementCount(shape: readonly number[]): number {
  let count = 1;
  for (const size of shape) count *= size;
  return count;
}
