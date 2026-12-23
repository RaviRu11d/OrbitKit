/**
 * FITS image pixel reading, scaling, and 1D spectrum extraction.
 *
 * Reads only the bytes needed (selected slice/region) via Blob.slice and
 * converts samples to physical values with BZERO + BSCALE * raw, mapping
 * BLANK to NaN. No DOM APIs are used here.
 */

import { type DType } from "../core/dataContract";
import { type Card } from "./fitsHeader";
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

/** A 1D spectrum extracted from a one-axis IMAGE HDU. */
export interface Spectrum1D {
  values: Float64Array;
  axis: Float64Array;
  xLabel: string;
  yLabel: string;
  length: number;
}

/** BITPIX -> dtype map for the supported image preview values. */
const DTYPE_FOR_BITPIX: Record<number, DType> = {
  8: "uint8", 16: "int16", 32: "int32", "-32": "float32", "-64": "float64",
};

function intKeyword(keywords: Record<string, unknown>, name: string, whenMissing: number): number {
  const value = keywords[name];
  return typeof value === "number" && Number.isFinite(value) ? value : whenMissing;
}

function intOrNull(keywords: Record<string, unknown>, name: string): number | null {
  const value = keywords[name];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Describe the pixel layout of an image HDU; throws for non-image data. */
export function getImageInfo(hdu: HduInfo): ImageInfo {
  const { bitpix, axes } = hdu;
  const keywords = hdu.keywords as Record<string, unknown>;
  if (axes.length === 0 || bitpix === null) throw new Error("HDU has no image data");
  if (bitpix === 64) throw new Error("Unsupported BITPIX 64");
  const dtype = DTYPE_FOR_BITPIX[bitpix];
  if (dtype === undefined) throw new Error(`Unsupported BITPIX ${bitpix}`);
  let depth = 1;
  for (let i = 2; i < axes.length; i++) depth *= axes[i];
  return {
    width: axes[0],
    height: axes[1] ?? 1,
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
    case "uint8": return new Uint8Array(length);
    case "int16": return new Int16Array(length);
    case "int32": return new Int32Array(length);
    case "float32": return new Float32Array(length);
    case "float64": return new Float64Array(length);
    default: throw new Error(`Unsupported dtype ${dtype}`);
  }
}

/** Decode one big-endian sample from a DataView. */
function decodeSample(view: DataView, offset: number, dtype: DType): number {
  switch (dtype) {
    case "uint8": return view.getUint8(offset);
    case "int16": return view.getInt16(offset, false);
    case "int32": return view.getInt32(offset, false);
    case "float32": return view.getFloat32(offset, false);
    case "float64": return view.getFloat64(offset, false);
    default: throw new Error(`Unsupported dtype ${dtype}`);
  }
}

/** Decode one big-endian sample for any FITS BITPIX, including 64-bit ints. */
function decodeBitpix(view: DataView, offset: number, bitpix: number): number {
  switch (bitpix) {
    case 8: return view.getUint8(offset);
    case 16: return view.getInt16(offset, false);
    case 32: return view.getInt32(offset, false);
    case 64: return Number(view.getBigInt64(offset, false));
    case -32: return view.getFloat32(offset, false);
    case -64: return view.getFloat64(offset, false);
    default: throw new Error(`Unsupported BITPIX ${bitpix}`);
  }
}

/**
 * Read a w x h region of one slice from an image HDU, lazily via File.slice.
 * Rows are stored x-fastest; (x, y) of `slice` is at
 * `slice * width * height + y * width + x`. Native dtype, no y-flip/scaling.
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
  if (x0 < 0 || y0 < 0 || w < 1 || h < 1 || x0 + w > width ||
      y0 + h > height || slice < 0 || slice >= depth) {
    throw new RangeError("Region out of bounds");
  }
  const bytesPerPixel = Math.abs(bitpix) / 8;
  const data = createRawArray(dtype, w * h);

  const readRun = async (startIndex: number, count: number, outOffset: number): Promise<void> => {
    const byteOffset = hdu.dataStart + startIndex * bytesPerPixel;
    const byteLength = count * bytesPerPixel;
    if (byteOffset + byteLength > file.size) throw new Error("FITS image data is truncated");
    const buffer = await file.slice(byteOffset, byteOffset + byteLength).arrayBuffer();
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

/** Scale a raw region: bzero + bscale * raw; BLANK samples become NaN. */
export function applyScaling(raw: RawRegion, info: ImageInfo): Float64Array {
  const { bscale, bzero, blank } = info;
  const source = raw.data;
  const out = new Float64Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const value = source[i];
    out[i] = blank !== null && value === blank ? NaN : bzero + bscale * value;
  }
  return out;
}

/** First matching card value, or undefined. */
function cardValue(cards: readonly Card[], name: string): Card["value"] | undefined {
  for (const card of cards) if (card.keyword === name) return card.value;
  return undefined;
}

/** Finite numeric card value, or null. */
function cardNumber(cards: readonly Card[], name: string): number | null {
  const value = cardValue(cards, name);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Trimmed string card value, or "". */
function cardText(cards: readonly Card[], name: string): string {
  const value = cardValue(cards, name);
  return typeof value === "string" ? value.trim() : "";
}

function axisLabel(cards: readonly Card[], n: number): string {
  const type = cardText(cards, `CTYPE${n}`) || `Axis ${n}`;
  const unit = cardText(cards, `CUNIT${n}`);
  return unit === "" ? type : `${type} (${unit})`;
}

/** Compact decimal/scientific formatting for third-axis readouts. */
function compactNumber(value: number): string {
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e7 || abs < 1e-4) {
    return value.toExponential(5).replace(/\.?0+e/, "e").replace(/e\+?(-?)0*(\d+)/, "e$1$2");
  }
  return Number(value.toPrecision(6)).toString();
}

/** Extract a 1D IMAGE HDU as scaled values plus a linear WCS or pixel axis. */
export async function readSpectrum1D(
  file: Blob,
  hdu: HduInfo,
  cards: readonly Card[],
): Promise<Spectrum1D> {
  const length = hdu.axes[0];
  if (hdu.kind !== "IMAGE" || hdu.axes.length !== 1 || !(length > 0)) {
    throw new Error("HDU is not a 1D spectrum");
  }
  const bitpix = hdu.bitpix;
  if (bitpix === null || ![8, 16, 32, 64, -32, -64].includes(bitpix)) {
    throw new Error(`Unsupported BITPIX ${bitpix}`);
  }
  const bytesPerPixel = Math.abs(bitpix) / 8;
  const byteLength = length * bytesPerPixel;
  if (hdu.dataStart + byteLength > file.size) throw new Error("FITS image data is truncated");
  const buffer = await file.slice(hdu.dataStart, hdu.dataStart + byteLength).arrayBuffer();
  const view = new DataView(buffer);
  const bscale = cardNumber(cards, "BSCALE") ?? 1;
  const bzero = cardNumber(cards, "BZERO") ?? 0;
  const blank = bitpix > 0 ? cardNumber(cards, "BLANK") : null;
  const values = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const raw = decodeBitpix(view, i * bytesPerPixel, bitpix);
    values[i] = blank !== null && raw === blank ? NaN : bzero + bscale * raw;
  }

  const crval = cardNumber(cards, "CRVAL1");
  const cdelt = cardNumber(cards, "CDELT1");
  let axis: Float64Array;
  let xLabel: string;
  if (crval !== null && cdelt !== null) {
    const crpix = cardNumber(cards, "CRPIX1") ?? 1;
    axis = new Float64Array(length);
    for (let i = 0; i < length; i++) axis[i] = crval + (i + 1 - crpix) * cdelt;
    xLabel = axisLabel(cards, 1);
  } else {
    axis = new Float64Array(length);
    for (let i = 0; i < length; i++) axis[i] = i + 1;
    xLabel = "Pixel";
  }
  const yLabel = cardText(cards, "BUNIT") || "Value";
  return { values, axis, xLabel, yLabel, length };
}

/**
 * Third-axis WCS value label for a cube slice, or null without finite
 * CRVAL3/CDELT3. CRPIX3 defaults to 1.
 */
export function computeCubeAxisValue(
  cards: readonly Card[],
  sliceIndex: number,
): string | null {
  const crval = cardNumber(cards, "CRVAL3");
  const cdelt = cardNumber(cards, "CDELT3");
  if (crval === null || cdelt === null) return null;
  const crpix = cardNumber(cards, "CRPIX3") ?? 1;
  const value = crval + (sliceIndex + 1 - crpix) * cdelt;
  if (!Number.isFinite(value)) return null;
  const unit = cardText(cards, "CUNIT3");
  const amount = unit === "" ? compactNumber(value) : `${compactNumber(value)} ${unit}`;
  const type = cardText(cards, "CTYPE3");
  return type === "" ? amount : `${type}: ${amount}`;
}
