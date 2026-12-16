# Lazy data contract

Every parser returns metadata plus fetch functions instead of full arrays. The UI asks the worker for only the pixels or rows it is about to draw, so memory stays bounded regardless of file size.

```ts
type DType = "int8"|"uint8"|"int16"|"uint16"|"int32"|"uint32"|"float32"|"float64";

interface Dataset {
  format: "FITS"|"ECSV"|"CSV"|"VOTABLE"|"GEOTIFF"|"HDF5"|"NETCDF3";
  fileName: string;
  fileSize: number;
  tree: TreeNode[];                 // HDUs, groups, bands, tables
}

interface TreeNode {
  id: string;
  name: string;
  kind: "group"|"image"|"cube"|"table"|"series";
  children?: TreeNode[];
}

// Returned when a node is selected. Metadata is small and sent eagerly.
interface NodeView {
  metadata: { key: string; value: string; comment?: string }[];
  wcs?: WcsInfo;                    // sky (FITS) or map (GeoTIFF) coordinates
  data: RasterSource | TableSource | SeriesSource;
}

interface RasterSource {
  kind: "raster";
  width: number; height: number; depth: number;
  dtype: DType;                     // native type, never forced to float32
  nodata?: number;                  // BLANK, NoData, NaN handled explicitly
  scale?: { bscale: number; bzero: number };
  preview(maxDim: number): Promise<RasterChunk>;          // downsampled whole image
  getRegion(x0: number, y0: number, w: number, h: number,
            slice?: number, level?: number): Promise<RasterChunk>;
  stats(slice?: number): Promise<{ min: number; max: number; histogram: Uint32Array }>;
}

interface TableSource {
  kind: "table";
  columns: { name: string; unit?: string; dtype: DType | "string"; description?: string }[];
  rowCount: number;
  getRows(start: number, count: number): Promise<ColumnChunk[]>; // columnar typed arrays
}

interface SeriesSource {
  kind: "series";
  xLabel: string; yLabel: string;
  length: number;
  getRange(start: number, count: number): Promise<{ x: Float64Array; y: Float64Array }>;
}
```

`WcsInfo`, `RasterChunk` and `ColumnChunk` are placeholder types: declare them as minimal interfaces in `dataContract.ts` now (for example `RasterChunk` = typed array + width + height + dtype) and flesh them out in Phase 1.

## Rules

- Chunks are typed arrays sent as Transferables (zero-copy). The worker never keeps a reference after sending.
- NaN, Infinity and the nodata value are excluded from `stats` and flagged in the shader.
- `preview` is produced first for every large raster, then `getRegion` refines on zoom.
- Tables are columnar. The table viewer reads only the visible window through `getRows`.
- A new file drop terminates the old worker, which frees its memory in one step.
