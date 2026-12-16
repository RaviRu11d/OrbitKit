/**
 * Lazy data contract: shared between parsers (workers) and the UI.
 * Copied from docs/01-data-contract.md. Placeholder types are marked below
 * and fleshed out in Phase 1.
 */

export type DType = "int8"|"uint8"|"int16"|"uint16"|"int32"|"uint32"|"float32"|"float64";

export interface Dataset {
  format: "FITS"|"ECSV"|"CSV"|"VOTABLE"|"GEOTIFF"|"HDF5"|"NETCDF3";
  fileName: string;
  fileSize: number;
  tree: TreeNode[]; // HDUs, groups, bands, tables
}

export interface TreeNode {
  id: string;
  name: string;
  kind: "group"|"image"|"cube"|"table"|"series";
  children?: TreeNode[];
}

// Returned when a node is selected. Metadata is small and sent eagerly.
export interface NodeView {
  metadata: { key: string; value: string; comment?: string }[];
  wcs?: WcsInfo; // sky (FITS) or map (GeoTIFF) coordinates
  data: RasterSource | TableSource | SeriesSource;
}

export interface RasterSource {
  kind: "raster";
  width: number; height: number; depth: number;
  dtype: DType; // native type, never forced to float32
  nodata?: number; // BLANK, NoData, NaN handled explicitly
  scale?: { bscale: number; bzero: number };
  preview(maxDim: number): Promise<RasterChunk>; // downsampled whole image
  getRegion(x0: number, y0: number, w: number, h: number,
            slice?: number, level?: number): Promise<RasterChunk>;
  stats(slice?: number): Promise<{ min: number; max: number; histogram: Uint32Array }>;
}

export interface TableSource {
  kind: "table";
  columns: { name: string; unit?: string; dtype: DType | "string"; description?: string }[];
  rowCount: number;
  getRows(start: number, count: number): Promise<ColumnChunk[]>; // columnar typed arrays
}

export interface SeriesSource {
  kind: "series";
  xLabel: string; yLabel: string;
  length: number;
  getRange(start: number, count: number): Promise<{ x: Float64Array; y: Float64Array }>;
}

// --- Minimal placeholder types; fleshed out in Phase 1 ---

// Chunk of raster pixels: typed array + width + height + dtype.
export interface RasterChunk {
  data: ArrayBufferView;
  width: number;
  height: number;
  dtype: DType;
}

// One column of table rows: typed array, or strings for string columns.
export interface ColumnChunk {
  name: string;
  dtype: DType | "string";
  data: ArrayBufferView | string[];
}

// Sky (FITS) or map (GeoTIFF) coordinate information. Placeholder for Phase 1.
export interface WcsInfo {
  // Intentionally minimal for now.
}
