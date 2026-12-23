/**
 * Downsampled image preview for the viewer.
 *
 * Reads one row of an image HDU at a time (so a large image is never fully
 * materialized), scales each row, and keeps every step-th pixel until the
 * longest side fits within maxDim.
 */

import { type HduInfo } from "./fitsHdus";
import { applyScaling, getImageInfo, readRegion } from "./fitsPixels";

/** A downsampled, scaled snapshot of an image HDU. */
export interface Preview {
  /** Output width in pixels. */
  width: number;
  /** Output height in pixels. */
  height: number;
  /** Scaled samples, row-major (x fastest), length width * height. */
  data: Float32Array;
  /** Smallest finite sample; 0 when the image has no finite samples. */
  min: number;
  /** Largest finite sample; 1 when the image has no finite samples. */
  max: number;
  /** Source image width (NAXIS1). */
  srcWidth: number;
  /** Source image height (NAXIS2). */
  srcHeight: number;
  /** Pixel stride kept from the source; 1 means no downsampling. */
  step: number;
}

/**
 * Build a preview of hdu's `slice`, downsampling so the longest side is at
 * most maxDim. One source row is read per output row; y is never flipped.
 * Throws the same errors getImageInfo throws for non-image HDUs.
 */
export async function readPreview(
  file: Blob,
  hdu: HduInfo,
  maxDim: number,
  slice = 0,
): Promise<Preview> {
  const info = getImageInfo(hdu); // throws for non-image HDUs
  // Clamp the requested plane so UI scrubbing never reads outside the cube.
  const requested = Number.isFinite(slice) ? Math.trunc(slice) : 0;
  const safeSlice = Math.min(Math.max(requested, 0), Math.max(0, info.depth - 1));
  const srcWidth = info.width;
  const srcHeight = info.height;
  const step = Math.max(1, Math.ceil(Math.max(srcWidth, srcHeight) / maxDim));
  const width = Math.ceil(srcWidth / step);
  const height = Math.ceil(srcHeight / step);
  const data = new Float32Array(width * height);

  // Read one full row at a time so memory stays proportional to the width.
  for (let row = 0; row < height; row++) {
    const region = await readRegion(file, hdu, 0, row * step, srcWidth, 1, safeSlice);
    const scaled = applyScaling(region, info);
    for (let col = 0; col < width; col++) {
      data[row * width + col] = scaled[col * step];
    }
  }

  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (Number.isFinite(value)) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  if (min === Infinity) {
    min = 0;
    max = 1;
  }

  return { width, height, data, min, max, srcWidth, srcHeight, step };
}

