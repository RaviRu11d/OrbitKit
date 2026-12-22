/**
 * File router (Phase 0): identifies the data format of a dropped file from
 * magic bytes, text content, and -- for CSV only -- the file extension.
 * Pure and total: sniffFormat never throws, and anything unrecognized
 * yields UNKNOWN with a reason explaining what was checked.
 */

export type RouteFormat =
  | "FITS"
  | "HDF5"
  | "NETCDF3"
  | "GEOTIFF"
  | "ECSV"
  | "VOTABLE"
  | "CSV"
  | "GZIP"
  | "UNKNOWN";

export interface RouteResult {
  format: RouteFormat;
  reason: string;
}

/** Description of the binary checks, reused in UNKNOWN reasons. */
const BINARY_CHECKS = "FITS/HDF5/NETCDF3/GEOTIFF/GZIP magic bytes";

const HDF5_MAGIC = [0x89, 0x48, 0x44, 0x46]; // \x89HDF
const GZIP_MAGIC = [0x1f, 0x8b];

/** Classic TIFF (little/big endian) and BigTIFF signatures. */
const TIFF_MAGICS: ReadonlyArray<{ bytes: readonly number[]; label: string }> = [
  { bytes: [0x49, 0x49, 0x2a, 0x00], label: "II 2a 00" }, // II*\0
  { bytes: [0x4d, 0x4d, 0x00, 0x2a], label: "MM 00 2a" }, // MM\0*
  { bytes: [0x49, 0x49, 0x2b, 0x00], label: "II 2b 00" }, // II+\0 (BigTIFF)
  { bytes: [0x4d, 0x4d, 0x00, 0x2b], label: "MM 00 2b" }, // MM\0+ (BigTIFF)
];

function startsWithBytes(head: Uint8Array, bytes: readonly number[]): boolean {
  if (head.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (head[i] !== bytes[i]) return false;
  }
  return true;
}

function startsWithAscii(head: Uint8Array, text: string): boolean {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i));
  return startsWithBytes(head, bytes);
}

/** Crude but adequate text test: no zero bytes in the head. */
function looksLikeText(head: Uint8Array): boolean {
  for (let i = 0; i < head.length; i++) {
    if (head[i] === 0) return false;
  }
  return true;
}

function hasCsvExtension(fileName: string): boolean {
  return /\.(csv|tsv|tab|txt)$/i.test(fileName);
}

function decodeHead(head: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(head);
  } catch {
    return "";
  }
}

/**
 * Sniff the format from the first up-to-4096 bytes of a file plus its name.
 * Binary magic bytes are checked first, then text formats; the extension is
 * only a tiebreaker for CSV. Never throws.
 */
export function sniffFormat(head: Uint8Array, fileName: string): RouteResult {
  try {
    if (head.length === 0) {
      return { format: "UNKNOWN", reason: "empty head: no bytes to inspect" };
    }

    // 1. Binary magic bytes first.
    if (startsWithAscii(head, "SIMPLE  =")) {
      return { format: "FITS", reason: 'head starts with ASCII "SIMPLE  ="' };
    }
    if (startsWithBytes(head, HDF5_MAGIC)) {
      return { format: "HDF5", reason: "head starts with \\x89HDF magic (HDF5 / NetCDF-4)" };
    }
    if (
      head.length >= 4 &&
      head[0] === 0x43 && head[1] === 0x44 && head[2] === 0x46 && // "CDF"
      (head[3] === 0x01 || head[3] === 0x02)
    ) {
      return { format: "NETCDF3", reason: "head starts with CDF\\x01/CDF\\x02 (NetCDF-3)" };
    }
    for (const tiff of TIFF_MAGICS) {
      if (startsWithBytes(head, tiff.bytes)) {
        return { format: "GEOTIFF", reason: `head starts with TIFF magic ${tiff.label}` };
      }
    }
    if (startsWithBytes(head, GZIP_MAGIC)) {
      return { format: "GZIP", reason: "head starts with \\x1f\\x8b (gzip)" };
    }

    // 2. Text formats. The extension is only a tiebreaker for CSV.
    if (!looksLikeText(head)) {
      return {
        format: "UNKNOWN",
        reason: `no ${BINARY_CHECKS} matched and head is not text (zero byte found)`,
      };
    }

    const text = decodeHead(head);
    const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
    if (firstLine.startsWith("# %ECSV")) {
      return { format: "ECSV", reason: 'first line starts with "# %ECSV"' };
    }
    if (text.toUpperCase().includes("<VOTABLE")) {
      return { format: "VOTABLE", reason: 'head contains "<VOTABLE" (case-insensitive)' };
    }
    if (hasCsvExtension(fileName)) {
      return {
        format: "CSV",
        reason: `text head and file name "${fileName}" ends in .csv/.tsv/.tab/.txt`,
      };
    }
    return {
      format: "UNKNOWN",
      reason:
        "text head without ECSV/VOTABLE markers and no " +
        `${BINARY_CHECKS} matched; file name "${fileName}" does not end in .csv/.tsv/.tab/.txt`,
    };
  } catch (err) {
    // Defensive: sniffing must stay total even in unexpected situations.
    const detail = err instanceof Error ? err.message : String(err);
    return { format: "UNKNOWN", reason: `sniff failed: ${detail}` };
  }
}

/**
 * Route a dropped file: read its first 4096 bytes, sniff them, and if the
 * result is GZIP transparently decompress and re-sniff the contents.
 */
export async function routeFile(file: File): Promise<RouteResult> {
  try {
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
    const result = sniffFormat(head, file.name);
    if (result.format !== "GZIP") {
      return result;
    }
    return await sniffGzipContents(file);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { format: "UNKNOWN", reason: `could not read file: ${detail}` };
  }
}

/**
 * Decompress a gzip File with DecompressionStream, read only the first 4096
 * decompressed bytes, cancel the stream, and sniff what is left. The file
 * name loses a trailing ".gz" for the inner sniff.
 */
async function sniffGzipContents(file: File): Promise<RouteResult> {
  const baseName = file.name.toLowerCase().endsWith(".gz")
    ? file.name.slice(0, -3)
    : file.name;
  try {
    const stream = file.stream().pipeThrough(new DecompressionStream("gzip"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    // Stop pulling bytes once we have enough; cancel propagates upstream.
    await reader.cancel().catch(() => undefined);

    const head = new Uint8Array(Math.min(total, 4096));
    let offset = 0;
    for (const chunk of chunks) {
      const n = Math.min(chunk.byteLength, head.length - offset);
      head.set(chunk.subarray(0, n), offset);
      offset += n;
      if (offset >= head.length) break;
    }

    const inner = sniffFormat(head, baseName);
    return { format: inner.format, reason: `gzip: ${inner.reason}` };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { format: "UNKNOWN", reason: `gzip decompression failed: ${detail}` };
  }
}