/**
 * Zero-data diagnostics for "Why won't it open?": records only extension,
 * byte size, format, router reason, error, route, network, and browser info.
 * Never file bytes, names, or values. Pure and DOM-free for Vitest.
 */

export interface DiagnosticSnapshot {
  extension: string; byteSize: number; format: string; routerReason: string;
  errorMessage: string; activeRoute: string; online: boolean; browser: string;
}
export interface DiagnosticInput {
  fileName?: string | null; fileSize?: number | null; format?: string | null;
  routerReason?: string | null; errorMessage?: string | null; activeRoute?: string | null;
  online?: boolean | null; userAgent?: string | null;
}

const MAX_TEXT = 500;
const GZIP_CAP_BYTES = 512 * 1024 * 1024;
const HIERARCHY_CAP_BYTES = 256 * 1024 * 1024;
const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Lowercase extension; keeps compound FITS suffixes like `.fits.gz`/`.fits.fz`. */
export function extractExtension(fileName: string): string {
  const base = fileName.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const parts = base.split(".");
  if (parts.length < 2 || (parts[0] === "" && parts.length === 2)) return "(none)";
  const last = parts[parts.length - 1] ?? ""; const prev = parts[parts.length - 2] ?? "";
  if (last === "") return "(none)";
  if ((last === "gz" || last === "fz") && (prev === "fits" || prev === "fit" || prev === "fts")) return `.${prev}.${last}`;
  return `.${last}`;
}

/** Literal, case-insensitive replacement; never builds a RegExp from input. */
function replaceLiteral(text: string, needle: string, replacement: string): string {
  if (needle === "") return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let result = "";
  let cursor = 0;
  for (;;) {
    const found = lowerText.indexOf(lowerNeedle, cursor);
    if (found < 0) return result + text.slice(cursor);
    result += text.slice(cursor, found) + replacement;
    cursor = found + needle.length;
  }
}

/** Remove a file name (and its basename) from text using safe literal matching. */
export function redactFileName(text: string, fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const out = replaceLiteral(text, fileName, "<file>");
  return base !== "" && base !== fileName ? replaceLiteral(out, base, "<file>") : out;
}

function sanitizeText(text: string, fileName: string): string {
  const clean = redactFileName(text, fileName).replace(/\s+/g, " ").trim();
  return clean === "" ? "(none)" : clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT)}…` : clean;
}

export function browserSummary(userAgent: string): string {
  const ua = userAgent.trim(); if (ua === "") return "Unknown browser";
  let name = "Unknown browser";
  let m = /Edg\/(\d+)/.exec(ua);
  if (m) name = `Edge ${m[1]}`;
  else if ((m = /Firefox\/(\d+)/.exec(ua))) name = `Firefox ${m[1]}`;
  else if ((m = /Chrome\/(\d+)/.exec(ua))) name = `Chrome ${m[1]}`;
  else if ((m = /Version\/(\d+).*Safari/.exec(ua))) name = `Safari ${m[1]}`;
  const os = /Windows/i.test(ua) ? "Windows" : /Android/i.test(ua) ? "Android" :
    /iPhone|iPad|iPod/i.test(ua) ? "iOS" : /Mac OS X|Macintosh/i.test(ua) ? "macOS" :
    /Linux/i.test(ua) ? "Linux" : "";
  return os === "" ? name : `${name} on ${os}`;
}

export function createDiagnosticSnapshot(input: DiagnosticInput): DiagnosticSnapshot {
  const fileName = (input.fileName ?? "").split(/[\\/]/).pop() ?? "";
  const raw = input.fileSize;
  const byteSize = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : 0;
  return {
    extension: fileName === "" ? "(none)" : extractExtension(fileName), byteSize,
    format: sanitizeText(input.format ?? "UNKNOWN", fileName),
    routerReason: sanitizeText(input.routerReason ?? "No router reason recorded.", fileName),
    errorMessage: sanitizeText(input.errorMessage ?? "No error recorded.", fileName),
    activeRoute: sanitizeText(input.activeRoute ?? "#/", fileName),
    online: input.online ?? true, browser: browserSummary(input.userAgent ?? ""),
  };
}

export function formatByteSize(bytes: number): string {
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) { value /= 1024; unit++; }
  const text = unit === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${SIZE_UNITS[unit]}`;
}

const HINT_GZIP_CAP = "Gzipped FITS is decompressed in memory with a 512 MiB cap. For larger files, decompress locally and open the .fits file.";
const HINT_TILE_FZ = "Tile-compressed FITS (.fits.fz) images are not decoded yet. Open an uncompressed FITS file, or inspect its tables in the FITS Inspector.";
const HINT_ECSV = "ECSV files must start with a `# %ECSV 1.0` header line. Add the header or open the file as plain CSV if it has no metadata.";
const HINT_GEOTIFF_CODEC = "This GeoTIFF uses a compression codec that OrbitKit's built-in decoder cannot read (LERC, Zstandard, WebP, or old-style JPEG). Re-export it with Deflate, LZW, PackBits, or no compression.";
const HINT_GEOTIFF_CORRUPT = "The TIFF/GeoTIFF may be truncated or corrupt. Re-export or re-download it and confirm the copy finished completely.";
const HINT_HDF5_FILTER = "This HDF5 dataset uses an LZF or SZIP filter that OrbitKit's pure-JS reader does not support. Re-save it without LZF/SZIP (uncompressed or with gzip/Deflate) and try again.";
const HINT_HDF5_COMPOUND = "Compound HDF5 datasets are listed in the tree but are not decoded by the pure-JS reader. Convert the dataset to simple numeric or string columns, or export it as CSV or Parquet.";
const HINT_HIERARCHY_SIZE = "HDF5 and NetCDF files are loaded in memory with a 256 MiB file cap and a 16M-element dataset cap. Open a smaller file, or slice and re-save the dataset before opening it.";
const HINT_HIERARCHY_CORRUPT = "The HDF5/NetCDF file may be truncated or corrupt. Re-export or re-download it and confirm the copy finished completely.";
const HINT_CORRUPT = "The file may be truncated or corrupt. Re-download or re-export it and confirm the copy finished completely.";
const HINT_TABS = "OrbitKit keeps up to 8 file tabs open at once. Close a tab, then open the file again.";
const HINT_OFFLINE = "You appear to be offline. Local files still open on this device; bundled samples need a connection unless already cached.";
const HINT_FALLBACK = "No known cause matched. Copy the zero-data bug report and include it in a bug report.";

export function getTroubleshootingHints(snapshot: DiagnosticSnapshot): string[] {
  const hints: string[] = [];
  const ext = snapshot.extension.toLowerCase();
  const format = snapshot.format.toUpperCase();
  const text = `${snapshot.errorMessage} ${snapshot.routerReason}`.toLowerCase();
  const add = (hint: string): void => { if (!hints.includes(hint)) hints.push(hint); };
  const isParquet = format === "PARQUET" || ext === ".parquet" || ext === ".pq";
  const isVotable = format === "VOTABLE" || ext === ".vot" || ext === ".votable" || ext === ".xml";
  const isGeoTiff = format === "GEOTIFF" || ext === ".tif" || ext === ".tiff" || ext === ".geotiff";
  const isHierarchy = format === "HDF5" || format === "NETCDF3" ||
    [".h5", ".hdf5", ".he5", ".nc", ".nc4", ".cdf"].includes(ext);
  if (/up to 8 open files|8 open files|close a tab/.test(text)) add(HINT_TABS);
  const gzipExt = ext === ".fits.gz" || ext === ".fit.gz" || ext === ".fts.gz";
  if (gzipExt && (snapshot.byteSize > GZIP_CAP_BYTES || /512|decompress|gzip|too large|size limit|cap/.test(text))) add(HINT_GZIP_CAP);
  if (ext === ".fits.fz" || ext === ".fit.fz" || ext === ".fts.fz" || /tile[- ]?compress|zimage|ztile/.test(text)) add(HINT_TILE_FZ);
  if ((ext === ".ecsv" || format === "ECSV") && /ecsv|header|missing|# %|first line/.test(text)) add(HINT_ECSV);
  const geoTiffCodec = isGeoTiff && /compression|codec|decoder|not supported|unsupported/.test(text) &&
    /lerc|zstd|zstandard|webp|old[- ]style|jpeg \(old-style\)/.test(text);
  if (geoTiffCodec) add(HINT_GEOTIFF_CODEC);
  const geoTiffCorrupt = isGeoTiff &&
    /truncat|corrupt|unexpected end|eof|premature|malformed|not a valid|invalid|out of bounds|no image directories|ifd.*not found|not found in ifd|incomplete|tiff|bigtiff/.test(text);
  if (!geoTiffCodec && geoTiffCorrupt) add(HINT_GEOTIFF_CORRUPT);
  const filterError = isHierarchy && /lzf|szip|unsupported hdf5 filter|optional filters|filter pipeline/.test(text);
  if (filterError) add(HINT_HDF5_FILTER);
  const compoundError = isHierarchy && /compound/.test(text);
  if (compoundError) add(HINT_HDF5_COMPOUND);
  const sizeError = isHierarchy && (snapshot.byteSize > HIERARCHY_CAP_BYTES ||
    /too large|size limit|in-memory|elements?.*limit|limit.*elements?|16,000,000/.test(text));
  if (sizeError) add(HINT_HIERARCHY_SIZE);
  const hierarchyCorrupt = isHierarchy &&
    /truncat|corrupt|unexpected end|eof|premature|malformed|not a valid|invalid|out of bounds|unsupported hdf5 feature|cdf|superblock|header/.test(text);
  if (!filterError && !compoundError && !sizeError && hierarchyCorrupt) add(HINT_HIERARCHY_CORRUPT);
  const corruptText = /truncat|corrupt|unexpected end|eof|premature|malformed|not a valid|invalid|out of bounds/.test(text);
  const parquetError = isParquet &&
    /par1|parquet|footer|magic|metadata|too small|truncat|corrupt|out of bounds|eof|unexpected end|invalid/.test(text);
  const votableError = isVotable &&
    /votable|xml|tag|parse|syntax|root|fits|gzip|base64|stream|decod|compress|truncat|corrupt|out of bounds|unexpected|malformed|invalid|expected/.test(text);
  if (!isGeoTiff && !isHierarchy && (corruptText || parquetError || votableError)) add(HINT_CORRUPT);
  if (!snapshot.online) add(HINT_OFFLINE);
  if (hints.length === 0) add(HINT_FALLBACK);
  return hints;
}

export function formatBugReport(snapshot: DiagnosticSnapshot, hints: readonly string[] = getTroubleshootingHints(snapshot)): string {
  const lines = [
    "OrbitKit diagnostics report (zero-data)",
    `Extension: ${snapshot.extension}`,
    `Size: ${formatByteSize(snapshot.byteSize)} (${snapshot.byteSize} bytes)`,
    `Detected format: ${snapshot.format}`,
    `Router reason: ${snapshot.routerReason}`,
    `Error: ${snapshot.errorMessage}`,
    `Active route: ${snapshot.activeRoute}`,
    `Network: ${snapshot.online ? "online" : "offline"}`,
    `Browser: ${snapshot.browser}`,
    "",
    "What to try:",
  ];
  for (const hint of hints) lines.push(`- ${hint}`);
  return lines.join("\n");
}
