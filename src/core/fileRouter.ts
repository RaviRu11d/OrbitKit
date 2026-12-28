/**
 * File router (Phase 0): identifies the data format of a dropped file from
 * magic bytes, text content, and -- for ECSV/CSV/VOTABLE -- the file
 * extension.
 * Pure and total: sniffFormat never throws, and anything unrecognized
 * yields UNKNOWN with a reason explaining what was checked.
 */

export type RouteFormat =
  | "FITS"
  | "HDF5"
  | "NETCDF3"
  | "GEOTIFF"
  | "PARQUET"
  | "ECSV"
  | "VOTABLE"
  | "CSV"
  | "GZIP"
  | "UNKNOWN";

export interface RouteResult {
  format: RouteFormat;
  reason: string;
  /** Set when the file is gzip-compressed FITS and must be decompressed first. */
  compression?: "gzip";
}

/** Description of the binary checks, reused in UNKNOWN reasons. */
const BINARY_CHECKS = "FITS/HDF5/NETCDF3/GEOTIFF/PARQUET/GZIP magic bytes";

const HDF5_MAGIC = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]; // \x89HDF\r\n\x1a\n
const GZIP_MAGIC = [0x1f, 0x8b];
/** FITS file names that may be gzip-compressed. */
const FITS_GZIP_NAME = /\.(fits|fit|fts|fz)\.gz$/i;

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

function hasParquetExtension(fileName: string): boolean {
  return /\.(parquet|pq)$/i.test(fileName);
}

function hasTiffExtension(fileName: string): boolean {
  return /\.(tif|tiff|geotiff)$/i.test(fileName);
}

function decodeHead(head: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(head);
  } catch {
    return "";
  }
}

/**
 * Strict VOTable root detection: skip the XML preamble (whitespace,
 * processing instructions, comments, and DOCTYPE declarations including
 * internal subsets) and require the first element to be <VOTABLE> or a
 * prefixed <prefix:VOTABLE>, case-insensitive. Documents that only mention
 * "VOTABLE" in a comment, a PI, or a nested tag never match.
 */
function isVotableRoot(text: string): boolean {
  let i = 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (i >= text.length) return false;
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) return false;
      i = end + 3;
    } else if (text.startsWith("<?", i)) {
      const end = text.indexOf("?>", i + 2);
      if (end < 0) return false;
      i = end + 2;
    } else if (text.startsWith("<!", i)) {
      // Markup declaration: DOCTYPE with an optional internal subset [...].
      const bracket = text.indexOf("[", i);
      const close = text.indexOf(">", i);
      if (bracket >= 0 && (close < 0 || bracket < close)) {
        const subsetEnd = text.indexOf("]", bracket);
        if (subsetEnd < 0) return false;
        const afterSubset = text.indexOf(">", subsetEnd);
        if (afterSubset < 0) return false;
        i = afterSubset + 1;
      } else {
        if (close < 0) return false;
        i = close + 1;
      }
    } else {
      return /^<([A-Za-z_][\w.-]*:)?votable(?=[\s/>]|$)/i.test(text.slice(i, i + 64));
    }
  }
}

/**
 * Sniff the format from the first up-to-4096 bytes of a file plus its name.
 * `tail` (when supplied) is the last 4 bytes, used to confirm Parquet's PAR1
 * footer. Binary magic bytes are checked first, then text formats; the
 * extension is a tiebreaker for ECSV/CSV and Parquet. Never throws.
 */
export function sniffFormat(
  head: Uint8Array,
  fileName: string,
  tail?: Uint8Array,
): RouteResult {
  try {
    if (head.length === 0) {
      return { format: "UNKNOWN", reason: "empty head: no bytes to inspect" };
    }

    // 1. Binary magic bytes first.
    if (startsWithAscii(head, "SIMPLE  =")) {
      return { format: "FITS", reason: 'head starts with ASCII "SIMPLE  ="' };
    }
    if (startsWithBytes(head, HDF5_MAGIC)) {
      return { format: "HDF5", reason: "head starts with \\x89HDF\\r\\n\\x1a\\n magic (HDF5 / NetCDF-4)" };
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
      if (FITS_GZIP_NAME.test(fileName)) {
        return {
          format: "FITS",
          compression: "gzip",
          reason: `head starts with \\x1f\\x8b (gzip) and name "${fileName}" ends in .fits.gz/.fit.gz/.fts.gz/.fz.gz`,
        };
      }
      return {
        format: "UNKNOWN",
        reason:
          `gzip magic \\x1f\\x8b found but name "${fileName}" does not end in ` +
          ".fits.gz/.fit.gz/.fts.gz/.fz.gz; only gzip-compressed FITS is supported",
      };
    }
    if (startsWithAscii(head, "PAR1")) {
      if (tail !== undefined && !startsWithAscii(tail, "PAR1")) {
        return {
          format: "PARQUET",
          reason:
            'head starts with ASCII "PAR1" (Parquet) but trailing 4 bytes are not "PAR1": ' +
            "truncated or corrupt Parquet footer",
        };
      }
      return {
        format: "PARQUET",
        reason:
          tail !== undefined
            ? 'head starts with ASCII "PAR1" and trailing 4 bytes end with "PAR1" (Parquet)'
            : 'head starts with ASCII "PAR1" (Parquet header magic)',
      };
    }
    if (hasParquetExtension(fileName)) {
      return {
        format: "PARQUET",
        reason:
          `file name "${fileName}" ends in .parquet/.pq but its bytes do not start with ` +
          '"PAR1"; the Parquet parser will report a missing header or truncated file',
      };
    }

    if (hasTiffExtension(fileName)) {
      return {
        format: "GEOTIFF",
        reason:
          `file name "${fileName}" ends in .tif/.tiff/.geotiff but its bytes do not start ` +
          "with TIFF/BigTIFF magic; the GeoTIFF parser will report an invalid or truncated TIFF",
      };
    }
    if (/\.(h5|hdf5|he5|nc4)$/i.test(fileName)) {
      return { format: "HDF5", reason: `file name "${fileName}" ends in .h5/.hdf5/.he5/.nc4 but its bytes do not start with the full \\x89HDF\\r\\n\\x1a\\n magic; the HDF5 parser will report an invalid or truncated file` };
    }
    if (/\.nc$/i.test(fileName)) {
      return { format: "NETCDF3", reason: `file name "${fileName}" ends in .nc but its bytes do not start with HDF5 or CDF\\x01/CDF\\x02 magic; the parser will report an invalid or truncated file` };
    }

    // 2. Text formats. The extension is a fallback for ECSV and CSV.
    if (!looksLikeText(head)) {
      return {
        format: "UNKNOWN",
        reason: `no ${BINARY_CHECKS} matched and head is not text (zero byte found)`,
      };
    }

    const text = decodeHead(head);
    const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const firstLine = cleanText.split(/\r?\n/, 1)[0] ?? "";
    const ecsv = /^#\s*%ECSV\s+(\d+\.\d+)/.exec(firstLine);
    if (ecsv) {
      return {
        format: "ECSV",
        reason: `first line declares ECSV ${ecsv[1]} ("# %ECSV <version>")`,
      };
    }
    if (isVotableRoot(cleanText)) {
      return {
        format: "VOTABLE",
        reason: "head starts with a <VOTABLE> root element (case-insensitive)",
      };
    }
    if (/\.(vot|votable)$/i.test(fileName)) {
      return {
        format: "VOTABLE",
        reason:
          `file name "${fileName}" ends in .vot/.votable but its head does not start with a ` +
          "<VOTABLE> root; the VOTable parser will report the missing root",
      };
    }
    if (/\.ecsv$/i.test(fileName)) {
      return {
        format: "ECSV",
        reason:
          `file name "${fileName}" ends in .ecsv but the first line does not ` +
          'declare "# %ECSV <version>"; the ECSV parser will report the missing header',
      };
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
        "text head without ECSV/VOTABLE root markers and no " +
        `${BINARY_CHECKS} matched; file name "${fileName}" does not end in ` +
        ".csv/.tsv/.tab/.txt/.vot/.votable",
    };
  } catch (err) {
    // Defensive: sniffing must stay total even in unexpected situations.
    const detail = err instanceof Error ? err.message : String(err);
    return { format: "UNKNOWN", reason: `sniff failed: ${detail}` };
  }
}

/**
 * Route a dropped file: read its first 4096 bytes and sniff them. Compression
 * is reported via RouteResult.compression so the parse worker can decompress
 * gzipped FITS before scanning.
 */
export async function routeFile(file: File): Promise<RouteResult> {
  try {
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
    let tail: Uint8Array | undefined;
    if (
      startsWithAscii(head, "PAR1") &&
      file.size >= 12
    ) {
      tail = new Uint8Array(await file.slice(file.size - 4, file.size).arrayBuffer());
    }
    return sniffFormat(head, file.name, tail);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { format: "UNKNOWN", reason: `could not read file: ${detail}` };
  }
}