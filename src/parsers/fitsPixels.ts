/**
 * FITS image pixel reading and scaling.
 *
 * Reads a rectangular region of an IMAGE HDU lazily (File.slice only over the
 * needed bytes) and converts native integer/float samples to physical values
 * with BZERO + BSCALE * raw, mapping BLANK to NaN. See docs/phase-1a.md.
 */

import { type DType } from "../core/dataContract";
import { type HduInfo } from "./fitsHdus";

/** Geometry and storage format of an image HDU's pixel data. */
export interface ImageInfo {
  /** NAXIS1: fastest-varying axis (x, the width). */
  width: number;
  /** NAXIS2: height; 1 when NAXIS2 is absent. */
  height: number;
  /** Product of NAXIS3..; 1 for a plain 2-D image. */
  depth: number;
  /** BITPIX keyword value. */
  bitpix: number;
  /** Storage type matching BITPIX. */
  dtype: DType;
  /** BSCALE keyword, default 1. */
  bscale: number;
  /** BZERO keyword, default 0. */
  bzero: number;
  /** BLANK keyword, or null when absent or for float data. */
  blank: number | null;
}

/** Typed array holding raw (unscaled) samples in native dtype. */
export type RawArray =
  | Uint8Array
  | Int16Array
  | Int32Array
  | Float32Array
  | Float64Array;

/** One rectangular region read from a single slice. */
export interface RawRegion {
  width: number;
  height: number;
  dtype: DType;
  data: RawArray;
}

/** BITPIX -> dtype map for the supported BITPIX values. */
const DTYPE_FOR_BITPIX: Record<number, DType> = {
  8: "uint8",
  16: "int16",
  32: "int32",
  "-32": "float32",
  "-64": "float64",
};

/** Read an integer keyword, falling back to whenMissing. */
function intKeyword(
  keywords: Record<string, unknown>,
  name: string,
  whenMissing: number,
): number {
  const value = keywords[name];
  return typeof value === "number" && Number.isFinite(value) ? value : whenMissing;
}

/** Read an integer keyword, or null when absent/not a finite number. */
function intOrNull(
  keywords: Record<string, unknown>,
  name: string,
): number | null {
  const value = keywords[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Describe the pixel layout of an image HDU.
 *
 * Throws when the HDU carries no image data or uses an unsupported BITPIX.
 */
export function getImageInfo(hdu: HduInfo): ImageInfo {
  const { bitpix, axes } = hdu;
  const keywords = hdu.keywords as Record<string, unknown>;
  if (axes.length === 0 || bitpix === null) {
    throw new Error("HDU has no image data");
  }
  if (bitpix === 64) {
    throw new Error("Unsupported BITPIX 64");
  }
  const dtype = DTYPE_FOR_BITPIX[bitpix];
  if (dtype === undefined) {
    throw new Error(`Unsupported BITPIX ${bitpix}`);
  }

  const width = axes[0];
  const height = axes[1] ?? 1;
  let depth = 1;
  for (let i = 2; i < axes.length; i++) {
    depth *= axes[i];
  }

  return {
    width,
    height,
    depth,
    bitpix,
    dtype,
    bscale: intKeyword(keywords, "BSCALE", 1),
    bzero: intKeyword(keywords, "BZERO", 0),
    // BLANK only applies to integer BITPIX; float data uses NaN.
    blank: bitpix > 0 ? intOrNull(keywords, "BLANK") : null,
  };
}

/** Allocate a typed array matching the native dtype. */
function createRawArray(dtype: DType, length: number): RawArray {
  switch (dtype) {
    case "uint8":
      return new Uint8Array(length);
    case "int16":
      return new Int16Array(length);
    case "int32":
      return new Int32Array(length);
    case "float32":
      return new Float32Array(length);
    case "float64":
      return new Float64Array(length);
    default:
      throw new Error(`Unsupported dtype ${dtype}`);
  }
}

/** Decode one big-endian sample from a DataView. */
function decodeSample(
  view: DataView,
  offset: number,
  dtype: DType,
): number {
  switch (dtype) {
    case "uint8":
      return view.getUint8(offset);
    case "int16":
      return view.getInt16(offset, false);
    case "int32":
      return view.getInt32(offset, false);
    case "float32":
      return view.getFloat32(offset, false);
    case "float64":
      return view.getFloat64(offset, false);
    default:
      throw new Error(`Unsupported dtype ${dtype}`);
  }
}

/**
 * Read a w x h region of one slice from an image HDU, lazily via File.slice.
 *
 * Rows are stored x-fastest: pixel (x, y) of `slice` lives at
 * `slice * width * height + y * width + x`. The region is returned in the
 * native dtype with no y-flip and no scaling applied.
 */
export async function readRegion(
  file: Blob,
  hdu: HduInfo,
  x0: number,
  y0: number,
  w: number,
  h: number,
  slice = 0,
): Promise<RawRegion> {
  const info = getImageInfo(hdu);
  const { width, height, depth, dtype, bitpix } = info;

  if (
    x0 < 0 ||
    y0 < 0 ||
    w < 1 ||
    h < 1 ||
    x0 + w > width ||
    y0 + h > height ||
    slice < 0 ||
    slice >= depth
  ) {
    throw new RangeError("Region out of bounds");
  }

  const bytesPerPixel = Math.abs(bitpix) / 8;
  const data = createRawArray(dtype, w * h);

  // Read `count` contiguous samples starting at sample index `startIndex`
  // into `data` at sample offset `outOffset`.
  const readRun = async (
    startIndex: number,
    count: number,
    outOffset: number,
  ): Promise<void> => {
    const byteOffset = hdu.dataStart + startIndex * bytesPerPixel;
    const byteLength = count * bytesPerPixel;
    if (byteOffset + byteLength > file.size) {
      throw new Error("FITS image data is truncated");
    }
    const buffer = await file
      .slice(byteOffset, byteOffset + byteLength)
      .arrayBuffer();
    const view = new DataView(buffer);
    for (let i = 0; i < count; i++) {
      data[outOffset + i] = decodeSample(view, i * bytesPerPixel, dtype);
    }
  };

  if (w === width) {
    // Full-width rows are contiguous: one slice covers all h rows.
    const startIndex = slice * width * height + y0 * width + x0;
    await readRun(startIndex, w * h, 0);
  } else {
    for (let row = 0; row < h; row++) {
      const startIndex = slice * width * height + (y0 + row) * width + x0;
      await readRun(startIndex, w, row * w);
    }
  }

  return { width: w, height: h, dtype, data };
}

/**
 * Convert a raw region to physical values: bzero + bscale * raw. Samples
 * equal to `info.blank` become NaN; NaN in float data stays NaN.
 */
export function applyScaling(raw: RawRegion, info: ImageInfo): Float64Array {
  const { bscale, bzero, blank } = info;
  const source = raw.data;
  const out = new Float64Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const value = source[i];
    if (blank !== null && value === blank) {
      out[i] = NaN;
    } else {
      out[i] = bzero + bscale * value;
    }
  }
  return out;
}