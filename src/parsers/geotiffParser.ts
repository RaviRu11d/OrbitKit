/**
 * Lazy GeoTIFF/COG parser. Opening goes through geotiff's `fromBlob`, which
 * reads only small Blob slices (headers, IFDs, needed strips/tiles). This
 * module has no DOM access and never calls `arrayBuffer()` on the whole file.
 */
import { fromBlob, type GeoTIFFImage } from "geotiff";
import {
  affineFromTags, geoBounds, hasCrsInfo, readGeoKeys, scaleAffine,
  type GeoTiffAffine, type GeoTiffBounds, type GeoTiffGeoKeys, type GeoModelType,
} from "./geotiffGeo";

export type GeoTiffSampleFormat = "uint" | "int" | "float" | "unknown";
export interface GeoTiffTag { name: string; value: string; }

export interface GeoTiffIfd {
  index: number;
  role: "full" | "overview" | "image";
  overviewIndex: number | null;
  width: number; height: number;
  samplesPerPixel: number; bitsPerSample: number[];
  sampleFormat: GeoTiffSampleFormat; dataType: string;
  compressionCode: number; compression: string;
  tiled: boolean; blockWidth: number; blockHeight: number;
  gdalNoData: number | null; gdalNoDataText: string | null;
  geoKeys: GeoTiffGeoKeys; modelType: GeoModelType;
  transform: GeoTiffAffine | null; georeferenceInherited: boolean;
  bounds: GeoTiffBounds | null; tags: GeoTiffTag[];
}

export interface GeoTiffSummary { isGeoTiff: boolean; ifds: GeoTiffIfd[]; bands: number; }
export interface GeoTiffHandle { images: GeoTIFFImage[]; summary: GeoTiffSummary; }
export interface GeoTiffRaster {
  ifdIndex: number; bandIndex: number;
  srcWidth: number; srcHeight: number;
  width: number; height: number; step: number;
  /** Top-down rows (GeoTIFF row 0 first), masked values replaced by NaN. */
  data: Float32Array;
}

const COMPRESSION_NAMES: Record<number, string> = {
  1: "Uncompressed", 5: "LZW", 6: "JPEG (old-style)", 7: "JPEG", 8: "Deflate",
  32946: "Deflate", 32773: "PackBits", 34887: "LERC", 50000: "ZSTD", 50001: "WebP",
};
// LERC/ZSTD (WASM upstream) and WebP are excluded to stay WebAssembly-free.
const SUPPORTED_CODECS = new Set([1, 5, 7, 8, 32946, 32773]);
const SAMPLE_FORMATS: Record<number, GeoTiffSampleFormat> = { 1: "uint", 2: "int", 3: "float" };
const TAG_PREVIEW_LIMIT = 8;

function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function numbers(value: unknown): number[] | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? [value] : undefined;
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return undefined;
  const out: number[] = [];
  for (const item of Array.from(value as ArrayLike<unknown>)) {
    if (typeof item !== "number" || !Number.isFinite(item)) return undefined;
    out.push(item);
  }
  return out;
}
function tagObject(image: GeoTIFFImage): Record<string, unknown> {
  try { return image.getFileDirectory().toObject(); } catch { return {}; }
}
function rawGeoKeys(image: GeoTIFFImage): Record<string, unknown> | null {
  try { return image.getGeoKeys() as Record<string, unknown> | null; } catch { return null; }
}
function isOverviewTags(tags: Record<string, unknown>): boolean {
  return ((numbers(tags.NewSubfileType)?.[0] ?? 0) & 1) === 1;
}
function formatTagValue(value: unknown): string {
  const list = numbers(value);
  if (list !== undefined) {
    if (list.length <= TAG_PREVIEW_LIMIT) return list.join(", ");
    return `[${list.slice(0, 4).join(", ")}, … ${list.length} values]`;
  }
  if (typeof value === "string") {
    const text = value.replace(/\0+$/g, "").trim();
    return text.length > 120 ? `${text.slice(0, 117)}...` : text;
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    return `[${(value as ArrayLike<unknown>).length} values]`;
  }
  return String(value);
}
function tiffTags(tags: Record<string, unknown>): GeoTiffTag[] {
  return Object.entries(tags).map(([name, value]) => ({ name, value: formatTagValue(value) }));
}
function gdalNoData(image: GeoTIFFImage): number | null {
  try { return image.getGDALNoData(); } catch { return null; }
}
function sampleDetails(bits: number[], codes: number[]): {
  sampleFormat: GeoTiffSampleFormat; dataType: string;
} {
  const first = codes[0] ?? 1;
  const sampleFormat = SAMPLE_FORMATS[first] ?? "unknown";
  const prefix = sampleFormat === "uint" ? "UInt" : sampleFormat === "int" ? "Int"
    : sampleFormat === "float" ? "Float" : "Unknown";
  const uniqueBits = [...new Set(bits)];
  const uniqueCodes = [...new Set(codes.length > 0 ? codes : [1])];
  const dataType = uniqueCodes.length === 1 && uniqueBits.length === 1
    ? `${prefix}${uniqueBits[0] ?? "?"}`
    : `${prefix} [${bits.join("/")}]`;
  return { sampleFormat, dataType };
}

interface GeoReference {
  transform: GeoTiffAffine; keys: GeoTiffGeoKeys; width: number; height: number;
}

function describeIfd(
  image: GeoTIFFImage, index: number, overviewIndex: number | null, reference: GeoReference | null,
): GeoTiffIfd {
  const tags = tagObject(image);
  let geoKeys = readGeoKeys(rawGeoKeys(image));
  const width = image.getWidth(), height = image.getHeight();
  const samplesPerPixel = image.getSamplesPerPixel();
  const bitsPerSample = numbers(tags.BitsPerSample) ?? [image.getBitsPerSample()];
  const formatCodes = numbers(tags.SampleFormat) ?? [image.getSampleFormat()];
  const { sampleFormat, dataType } = sampleDetails(bitsPerSample, formatCodes);
  const compressionCode = numbers(tags.Compression)?.[0] ?? 1;
  const isOverview = isOverviewTags(tags);
  let transform = affineFromTags({
    pixelScale: numbers(tags.ModelPixelScale),
    tiepoint: numbers(tags.ModelTiepoint),
    transformation: numbers(tags.ModelTransformation),
    pixelIsPoint: geoKeys.pixelIsPoint,
  });
  let inherited = false;
  if (index > 0 && reference !== null) {
    if (transform === null) {
      transform = scaleAffine(reference.transform, reference.width / width, reference.height / height);
      inherited = true;
    }
    if (!hasCrsInfo(geoKeys)) {
      geoKeys = { ...reference.keys, pixelIsPoint: geoKeys.pixelIsPoint };
      inherited = true;
    }
  }
  const noData = gdalNoData(image);
  const noDataText = typeof tags.GDAL_NODATA === "string"
    ? formatTagValue(tags.GDAL_NODATA) || null : (noData === null ? null : String(noData));
  return {
    index,
    role: isOverview ? "overview" : index === 0 ? "full" : "image",
    overviewIndex,
    width, height, samplesPerPixel, bitsPerSample,
    sampleFormat, dataType, compressionCode,
    compression: COMPRESSION_NAMES[compressionCode] ?? `Unknown (code ${compressionCode})`,
    tiled: image.isTiled,
    blockWidth: image.isTiled ? image.getTileWidth() : width,
    blockHeight: image.isTiled ? image.getTileHeight() : image.getBlockHeight(0),
    gdalNoData: noData, gdalNoDataText: noDataText,
    geoKeys, modelType: geoKeys.modelType, transform,
    georeferenceInherited: inherited,
    bounds: transform === null ? null : geoBounds(transform, width, height),
    tags: tiffTags(tags),
  };
}

function truncationError(error: unknown): Error {
  const detail = messageOf(error);
  if (/invalid byte order|invalid magic number/i.test(detail)) {
    return new Error("Not a TIFF file: the header does not contain a TIFF/BigTIFF signature.");
  }
  if (/offset|bounds|range|truncat|unexpected end|too short|underflow/i.test(detail)) {
    return new Error(`TIFF file is truncated or corrupt: ${detail}`);
  }
  return new Error(`Could not read GeoTIFF: ${detail}`);
}

/** Open lazily and summarise every IFD, including overviews and GeoKeys. */
export async function openGeoTiff(blob: Blob): Promise<GeoTiffHandle> {
  let tiff;
  try {
    tiff = await fromBlob(blob);
  } catch (error) {
    throw truncationError(error);
  }
  try {
    const count = await tiff.getImageCount();
    if (!Number.isInteger(count) || count < 1) {
      throw new Error("TIFF contains no image directories.");
    }
    const images: GeoTIFFImage[] = [];
    for (let index = 0; index < count; index++) images.push(await tiff.getImage(index));
    const ifds: GeoTiffIfd[] = [];
    let reference: GeoReference | null = null;
    let overviewCount = 0;
    for (let index = 0; index < images.length; index++) {
      const image = images[index];
      const isOverview = isOverviewTags(tagObject(image));
      const overviewIndex = isOverview ? ++overviewCount : null;
      const ifd = describeIfd(image, index, overviewIndex, reference);
      ifds.push(ifd);
      if (index === 0 && ifd.transform !== null) {
        reference = { transform: ifd.transform, keys: ifd.geoKeys, width: ifd.width, height: ifd.height };
      }
    }
    return {
      images,
      summary: {
        isGeoTiff: ifds.some((ifd) => ifd.transform !== null || hasCrsInfo(ifd.geoKeys)),
        ifds,
        bands: ifds.reduce((total, ifd) => total + ifd.samplesPerPixel, 0),
      },
    };
  } catch (error) {
    throw truncationError(error);
  }
}

/**
 * Decode one band as Float32 with nearest-neighbour downsampling. Output rows
 * stay top-down; NoData and non-finite samples become NaN.
 */
export async function readGeoTiffBand(
  handle: GeoTiffHandle, ifdIndex: number, bandIndex: number, maxDim: number,
): Promise<GeoTiffRaster> {
  const ifd = handle.summary.ifds[ifdIndex];
  if (ifd === undefined) throw new Error(`TIFF image directory ${ifdIndex} not found.`);
  const band = Math.trunc(bandIndex);
  if (!Number.isInteger(band) || band < 0 || band >= ifd.samplesPerPixel) {
    throw new Error(`Band ${bandIndex + 1} not found in IFD ${ifd.index} (${ifd.samplesPerPixel} bands).`);
  }
  if (!SUPPORTED_CODECS.has(ifd.compressionCode)) {
    throw new Error(`Compression "${ifd.compression}" is not supported by the built-in TIFF decoder.`);
  }
  const limit = Math.max(1, Math.floor(Number.isFinite(maxDim) ? maxDim : 1024));
  const step = Math.max(1, Math.ceil(Math.max(ifd.width, ifd.height) / limit));
  const width = Math.max(1, Math.ceil(ifd.width / step));
  const height = Math.max(1, Math.ceil(ifd.height / step));
  let source: ArrayLike<number>;
  try {
    source = await handle.images[ifdIndex].readRasters({
      samples: [band], width, height, interleave: true, resampleMethod: "nearest",
    });
  } catch (error) {
    const detail = messageOf(error);
    const reason = /compression/i.test(detail)
      ? `Compression "${ifd.compression}" could not be decoded.`
      : /offset|bounds|range|truncat|unexpected end|too short|underflow/i.test(detail)
        ? "The TIFF file is truncated or corrupt." : detail;
    throw new Error(`Could not decode IFD ${ifdIndex}, Band ${band + 1}: ${reason}`);
  }
  if (source.length < width * height) {
    throw new Error(`Could not decode IFD ${ifdIndex}, Band ${band + 1}: decoded raster is incomplete.`);
  }
  const noData = ifd.gdalNoData;
  const roundedNoData = noData !== null && Number.isFinite(noData) ? Math.fround(noData) : null;
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) {
    const value = Number(source[i]);
    const masked = noData !== null && (value === noData || (roundedNoData !== null && value === roundedNoData));
    data[i] = masked || !Number.isFinite(value) ? NaN : value;
  }
  return {
    ifdIndex, bandIndex: band, srcWidth: ifd.width, srcHeight: ifd.height,
    width, height, step, data,
  };
}
