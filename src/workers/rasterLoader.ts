/**
 * Worker-side GeoTIFF state: keeps one lazily opened handle per loaded file,
 * decodes requested bands and converts top-down GeoTIFF rows into OrbitKit's
 * bottom-up Preview layout.
 */
import type { Preview } from "../parsers/fitsPreview";
import {
  openGeoTiff, readGeoTiffBand, type GeoTiffHandle, type GeoTiffRaster, type GeoTiffSummary,
} from "../parsers/geotiffParser";

export interface GeoTiffRasterRequest {
  id: number;
  type: "geoTiffRaster";
  ifdIndex: number;
  bandIndex: number;
  maxDim: number;
}

export interface GeoTiffRasterResponse {
  id: number;
  ok: boolean;
  geoTiffRaster?: Preview;
  error?: string;
}

interface WorkerPost {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

let current: GeoTiffHandle | null = null;

/** Open a newly dropped file and replace any cached handle. */
export async function loadGeoTiff(file: Blob): Promise<GeoTiffSummary> {
  current = null;
  const handle = await openGeoTiff(file);
  current = handle;
  return handle.summary;
}

/** Drop the cached handle (called whenever a new file load starts). */
export function resetGeoTiff(): void {
  current = null;
}

/** Flip top-down GeoTIFF rows to bottom-up Preview rows and find limits. */
export function geoTiffRasterToPreview(raster: GeoTiffRaster): Preview {
  const { width, height } = raster;
  const data = new Float32Array(width * height);
  let min = Infinity;
  let max = -Infinity;
  for (let row = 0; row < height; row++) {
    const sourceOffset = row * width;
    const targetOffset = (height - 1 - row) * width;
    for (let col = 0; col < width; col++) {
      const value = raster.data[sourceOffset + col];
      data[targetOffset + col] = value;
      if (Number.isFinite(value)) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
  }
  if (min === Infinity) {
    min = 0;
    max = 1;
  }
  return {
    width, height, data, min, max,
    srcWidth: raster.srcWidth, srcHeight: raster.srcHeight, step: raster.step,
  };
}

/** Decode one IFD/band to a screen-sized Preview (top-down input, Y flipped). */
export async function readGeoTiffPreview(
  ifdIndex: number,
  bandIndex: number,
  maxDim: number,
): Promise<Preview> {
  if (current === null) throw new Error("no GeoTIFF loaded");
  const raster = await readGeoTiffBand(current, ifdIndex, bandIndex, maxDim);
  return geoTiffRasterToPreview(raster);
}

/** Handle a raster request and post its response, transferring the samples. */
export async function handleGeoTiffRequest(
  post: WorkerPost,
  request: GeoTiffRasterRequest,
): Promise<void> {
  try {
    const preview = await readGeoTiffPreview(request.ifdIndex, request.bandIndex, request.maxDim);
    const response: GeoTiffRasterResponse = { id: request.id, ok: true, geoTiffRaster: preview };
    post.postMessage(response, [preview.data.buffer]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const response: GeoTiffRasterResponse = { id: request.id, ok: false, error: message };
    post.postMessage(response);
  }
}
