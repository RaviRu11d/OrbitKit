/**
 * FITS HDU scanner.
 *
 * Walks the header structure of a FITS file without ever reading pixel data:
 * each HDU header is parsed block-by-block (2880 bytes) with parseHeaderBlock,
 * and the next HDU is located arithmetically from BITPIX/GCOUNT/PCOUNT/NAXIS.
 * See docs/01-data-contract.md and docs/phase-1a.md for the format facts.
 */

import { type Card, type CardValue, headerToMap, parseHeaderBlock } from "./fitsHeader";

/** FITS logical block size in bytes; headers and data are padded to it. */
export const FITS_BLOCK_SIZE = 2880;

/** Safety limit on header blocks per HDU before declaring a missing END. */
const MAX_HEADER_BLOCKS = 1000;

/** HDU type as reported by kind. Index 0 is always IMAGE; extensions are
 *  mapped from the trimmed XTENSION keyword value. */
export type HduKind =
  | "IMAGE"
  | "BINTABLE"
  | "TABLE"
  | "COMPRESSED_IMAGE"
  | "UNKNOWN";

/** Tile-compression metadata from a BINTABLE extension with ZIMAGE = T. */
export interface CompressedImageInfo {
  /** ZCMPTYPE codec name (e.g. RICE_1, GZIP_1), or "UNKNOWN". */
  zcmptype: string;
  /** ZBITPIX value, or null when absent/unparsable. */
  zbitpix: number | null;
  /** Uncompressed image shape [ZNAXIS1, ZNAXIS2, ...]. */
  zshape: number[];
  /** Tile dimensions [ZTILE1, ZTILE2, ...]; empty when absent. */
  ztile: number[];
}

/** Static description of one HDU: where its header and data live on disk and
 *  what the data layout is. No pixel bytes are read. */
export interface HduInfo {
  /** Position in the file's HDU sequence; 0 is the primary HDU. */
  index: number;
  /** HDU type. */
  kind: HduKind;
  /** Byte offset of the first header block. */
  headerStart: number;
  /** Header size including trailing padding, i.e. dataStart - headerStart. */
  headerBytes: number;
  /** Byte offset where the data section begins. */
  dataStart: number;
  /** Unpadded data size: (|BITPIX|/8) * GCOUNT * (PCOUNT + prod(axes)). */
  dataBytes: number;
  /** dataBytes rounded up to a multiple of FITS_BLOCK_SIZE. */
  paddedDataBytes: number;
  /** BITPIX keyword value (for compressed images: ZBITPIX), or null. */
  bitpix: number | null;
  /** NAXIS1..NAXISn values (for compressed images: ZNAXIS1..n / zshape). */
  axes: number[];
  /** Tile-compression metadata; present only for COMPRESSED_IMAGE HDUs. */
  compression?: CompressedImageInfo;
  /** True when the data section extends past the end of the file. */
  truncated: boolean;
  /** Parsed header cards, in file order. */
  cards: Card[];
  /** Keyword -> value map (first occurrence wins). */
  keywords: Record<string, CardValue>;
}

/** Read one integer keyword, falling back to whenMissing. */
function intKeyword(
  keywords: Record<string, CardValue>,
  name: string,
  whenMissing: number,
): number {
  const value = keywords[name];
  return typeof value === "number" && Number.isFinite(value) ? value : whenMissing;
}

/** Collect KEY1..KEYn integer values; missing values count as 0. Capped at
 *  the FITS maximum of 999 axes so corrupt headers cannot spin for ages. */
function readNumbered(
  keywords: Record<string, CardValue>,
  prefix: string,
  count: number,
): number[] {
  const max = Math.min(Math.max(count, 0), 999);
  const values: number[] = [];
  for (let i = 1; i <= max; i++) {
    values.push(intKeyword(keywords, `${prefix}${i}`, 0));
  }
  return values;
}

/** Collect NAXIS1..NAXISn; a missing axis counts as 0. */
function readAxes(keywords: Record<string, CardValue>): number[] {
  return readNumbered(keywords, "NAXIS", intKeyword(keywords, "NAXIS", 0));
}

/** Tile-compression keywords for a ZIMAGE = T BINTABLE extension. */
function compressionInfo(
  keywords: Record<string, CardValue>,
): CompressedImageInfo {
  const rawType = keywords["ZCMPTYPE"];
  const zcmptype =
    typeof rawType === "string" && rawType.trim() !== ""
      ? rawType.trim()
      : "UNKNOWN";
  const rawBitpix = keywords["ZBITPIX"];
  const zbitpix =
    typeof rawBitpix === "number" && Number.isFinite(rawBitpix)
      ? rawBitpix
      : null;
  const zshape = readNumbered(
    keywords,
    "ZNAXIS",
    intKeyword(keywords, "ZNAXIS", 0),
  );
  const tiles = readNumbered(keywords, "ZTILE", zshape.length);
  return {
    zcmptype,
    zbitpix,
    zshape,
    ztile: tiles.some((tile) => tile !== 0) ? tiles : [],
  };
}

/** Data size per the contract; 0 when there are no axes or no usable BITPIX. */
function computeDataBytes(
  bitpix: number | null,
  gcount: number,
  pcount: number,
  axes: number[],
): number {
  if (bitpix === null || axes.length === 0) {
    return 0;
  }
  let product = 1;
  for (const axis of axes) {
    product *= axis;
  }
  return (Math.abs(bitpix) / 8) * gcount * (pcount + product);
}

/** Classify an HDU by its XTENSION value; the primary HDU is always IMAGE. */
function kindFor(index: number, keywords: Record<string, CardValue>): HduKind {
  if (index === 0) {
    return "IMAGE";
  }
  const xtension = keywords["XTENSION"];
  const name = typeof xtension === "string" ? xtension.trim() : "";
  if (name === "BINTABLE") {
    return keywords["ZIMAGE"] === true ? "COMPRESSED_IMAGE" : "BINTABLE";
  }
  if (name === "IMAGE" || name === "TABLE") {
    return name;
  }
  return "UNKNOWN";
}

/** Parse the header of the HDU starting at headerStart. Throws when the file
 *  ends before an END card or no END appears within MAX_HEADER_BLOCKS. */
async function readHeader(
  file: Blob,
  headerStart: number,
  requireSimple: boolean,
): Promise<{ cards: Card[]; headerBytes: number }> {
  const cards: Card[] = [];
  let offset = headerStart;
  let blocks = 0;

  for (;;) {
    if (offset >= file.size) {
      throw new Error("FITS header is truncated");
    }
    const buffer = await file.slice(offset, offset + FITS_BLOCK_SIZE).arrayBuffer();
    const bytes = new Uint8Array(buffer);

    if (blocks === 0 && requireSimple && !startsWithSimple(bytes)) {
      throw new Error("Not a FITS file: missing SIMPLE card");
    }

    const block = parseHeaderBlock(bytes);
    cards.push(...block.cards);
    blocks += 1;

    if (block.ended) {
      // A truncated final block still counts only the bytes actually present.
      return { cards, headerBytes: offset + bytes.length - headerStart };
    }
    if (blocks >= MAX_HEADER_BLOCKS) {
      throw new Error("FITS header has no END card");
    }
    offset += FITS_BLOCK_SIZE;
  }
}

/** True when the block opens with the SIMPLE card's first nine characters. */
function startsWithSimple(bytes: Uint8Array): boolean {
  const prefix = "SIMPLE  =";
  if (bytes.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** True when the block opens with the XTENSION card's keyword. */
function startsWithXtension(bytes: Uint8Array): boolean {
  const prefix = "XTENSION";
  if (bytes.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/**
 * Walk a FITS file's HDU structure, reading headers only.
 *
 * The primary HDU must begin with SIMPLE; subsequent HDUs are located at
 * dataStart + paddedDataBytes and must begin with XTENSION, otherwise the walk
 * stops and the HDUs found so far are returned. dataBytes that run past the
 * end of the file are flagged with truncated rather than throwing.
 */
export async function scanHdus(file: Blob): Promise<HduInfo[]> {
  if (file.size === 0) {
    throw new Error("Not a FITS file: missing SIMPLE card");
  }
  const hdus: HduInfo[] = [];
  let position = 0;
  let index = 0;

  while (position < file.size) {
    // Extensions must start with the XTENSION card; anything else ends the walk.
    if (index > 0) {
      const peek = new Uint8Array(
        await file.slice(position, position + 8).arrayBuffer(),
      );
      if (!startsWithXtension(peek)) {
        break;
      }
    }

    const { cards, headerBytes } = await readHeader(file, position, index === 0);
    const keywords = headerToMap(cards);
    const bitpixValue = keywords["BITPIX"];
    const bitpix = typeof bitpixValue === "number" ? bitpixValue : null;
    const axes = readAxes(keywords);
    // Physical data size uses the real BINTABLE keywords (NAXIS/PCOUNT), so
    // stepping to the next HDU stays exact for tile-compressed extensions.
    const dataBytes = computeDataBytes(
      bitpix,
      intKeyword(keywords, "GCOUNT", 1),
      intKeyword(keywords, "PCOUNT", 0),
      axes,
    );
    const paddedDataBytes =
      Math.ceil(dataBytes / FITS_BLOCK_SIZE) * FITS_BLOCK_SIZE;
    const dataStart = position + headerBytes;
    const kind = kindFor(index, keywords);
    const compression =
      kind === "COMPRESSED_IMAGE" ? compressionInfo(keywords) : undefined;

    hdus.push({
      index,
      kind,
      headerStart: position,
      headerBytes,
      dataStart,
      dataBytes,
      paddedDataBytes,
      // Compressed images report the uncompressed shape/bit depth for display;
      // dataBytes above still describes the physical BINTABLE storage.
      bitpix: compression !== undefined ? compression.zbitpix : bitpix,
      axes: compression !== undefined ? compression.zshape : axes,
      ...(compression !== undefined ? { compression } : {}),
      truncated: dataStart + dataBytes > file.size,
      cards,
      keywords,
    });

    index += 1;
    position = dataStart + paddedDataBytes;
  }

  return hdus;
}