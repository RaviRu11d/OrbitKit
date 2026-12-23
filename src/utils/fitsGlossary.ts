/**
 * Plain-language explanations for common FITS header keywords.
 * Pure and DOM-free so it can be shared by views and unit tests.
 */

type IndexedExplainer = (match: RegExpExecArray) => string;

interface IndexedRule {
  pattern: RegExp;
  explain: IndexedExplainer;
}

const FIXED_KEYWORDS: ReadonlyMap<string, string> = new Map([
  // Structural keywords
  ["SIMPLE", "Marks a standard FITS file; must be True in the first header."],
  ["XTENSION", "Type of the extension HDU (IMAGE, BINTABLE, TABLE, or another extension)."],
  ["BITPIX", "Bits per pixel or value: 8, 16, 32, 64, -32 (float), or -64 (double)."],
  ["NAXIS", "Number of data axes: 0 for no data, 1 for a spectrum, 2 for an image, 3 for a cube."],
  ["NAXIS1", "Number of pixels along axis 1 (width for 2D images)"],
  ["NAXIS2", "Number of pixels along axis 2 (height for 2D images)"],
  ["NAXIS3", "Number of pixels along axis 3 (depth for 3D cubes)"],
  ["PCOUNT", "Number of extra parameters (for tables, bytes in the heap after the main data)."],
  ["GCOUNT", "Number of data groups (normally 1)."],
  ["EXTEND", "True when the FITS file may contain extension HDUs after the primary HDU."],
  ["EXTNAME", "Optional name of this HDU or table extension."],
  ["EXTVER", "Optional version number for an extension with the same EXTNAME."],
  ["NEXTEND", "Number of extensions that follow the primary HDU (informational, legacy)."],
  ["CHECKSUM", "ASCII checksum of the entire HDU, used to detect file corruption."],
  ["DATASUM", "32-bit checksum of the HDU's data records, used to verify integrity."],
  // Scaling and data values
  ["BSCALE", "Multiplier applied to stored pixel values to get physical values."],
  ["BZERO", "Offset added after BSCALE to stored pixel values (e.g. 32768 for unsigned 16-bit data)."],
  ["BLANK", "Stored integer value that means 'no data'; it becomes NaN in the viewer."],
  ["BUNIT", "Physical unit of the pixel values, such as ADU, Jy/pixel, or e-/s."],
  ["DATAMIN", "Minimum valid data value recorded in the header (informational)."],
  ["DATAMAX", "Maximum valid data value recorded in the header (informational)."],
  // World Coordinate System
  ["WCSAXES", "Number of world-coordinate axes described by the WCS keywords (default 2)."],
  ["RADESYS", "Reference frame for celestial coordinates, such as ICRS or FK5."],
  ["EQUINOX", "Equinox year of the coordinate system (e.g. 2000.0 for J2000)."],
  ["LONPOLE", "Native longitude of the celestial pole in the projection, in degrees."],
  ["LATPOLE", "Native latitude of the celestial pole in the projection, in degrees."],
  // Table metadata
  ["TFIELDS", "Number of columns (fields) defined in this table."],
  // Tile compression
  ["ZIMAGE", "True when this BINTABLE holds a tile-compressed image instead of rows."],
  ["ZCMPTYPE", "Compression codec used for tile-compressed image data (e.g. RICE_1 or GZIP_1)."],
  ["ZBITPIX", "BITPIX (bit depth) of the image before tile compression."],
  ["ZNAXIS", "Number of axes of the uncompressed image stored in this tile-compressed HDU."],
  ["ZQUANTIZ", "Quantization method used before compressing floating-point image tiles."],
  // Observation and provenance
  ["TELESCOP", "Name of the telescope or facility that made the observation."],
  ["INSTRUME", "Name of the instrument or detector that produced the data."],
  ["OBJECT", "Name or identifier of the observed astronomical target."],
  ["OBSERVER", "Name of the person or team who made the observation."],
  ["ORIGIN", "Institution or organization that created the file."],
  ["DATE", "Date the file or HDU was created or last modified."],
  ["DATE-OBS", "Date and time the observation started (UTC by convention)."],
  ["MJD-OBS", "Observation start time as a Modified Julian Date."],
  ["TIMESYS", "Time system used for the time columns or keywords (e.g. UTC, TDB)."],
  ["EXPTIME", "Total exposure time in seconds (may sum multiple integrations)."],
  ["EXPOSURE", "Exposure time in seconds at the start of the observation."],
  ["FILTER", "Name of the filter or filter combination used."],
  ["GAIN", "Detector gain in electrons per ADU (count)."],
  ["RDNOISE", "Readout noise in electrons RMS."],
  ["AIRMASS", "Air mass at the start of the observation (1 at the zenith)."],
  ["RA", "Right ascension of the target, usually in degrees (J2000/ICRS)."],
  ["DEC", "Declination of the target, usually in degrees (J2000/ICRS)."],
  ["OBJCTRA", "Target right ascension in sexagesimal form (e.g. 10 00 00.0)."],
  ["OBJCTDEC", "Target declination in sexagesimal form (e.g. +02 00 00)."],
  ["CREATOR", "Name of the software that wrote this file."],
  ["COMMENT", "Free-form comment written by the file creator; not a data keyword."],
  ["HISTORY", "Processing history entry; one HISTORY card per processing step."],
]);

function axisNote(axis: number): string {
  if (axis === 1) return " (width for 2D images)";
  if (axis === 2) return " (height for 2D images)";
  if (axis === 3) return " (depth for 3D cubes)";
  return "";
}

const INDEXED_RULES: readonly IndexedRule[] = [
  { pattern: /^NAXIS([1-9]\d{0,2})$/, explain: (m) => `Number of pixels along axis ${m[1]}${axisNote(Number(m[1]))}` },
  { pattern: /^CTYPE([1-9]\d{0,2})$/, explain: (m) => `Coordinate type along axis ${m[1]} (for example RA---TAN or DEC--TAN)` },
  { pattern: /^CRPIX([1-9]\d{0,2})$/, explain: (m) => `Reference pixel along axis ${m[1]} (1-based; where the reference sky position is anchored)` },
  { pattern: /^CRVAL([1-9]\d{0,2})$/, explain: (m) => `World-coordinate value at the reference pixel along axis ${m[1]}` },
  { pattern: /^CDELT([1-9]\d{0,2})$/, explain: (m) => `Coordinate step per pixel along axis ${m[1]} (degrees if CUNIT${m[1]} is deg)` },
  { pattern: /^CUNIT([1-9]\d{0,2})$/, explain: (m) => `Unit of the world coordinate along axis ${m[1]}` },
  { pattern: /^CD([1-9])_([1-9])$/, explain: (m) => `WCS linear transformation matrix element (axis ${m[1]}, pixel axis ${m[2]})` },
  { pattern: /^PC([1-9])_([1-9])$/, explain: (m) => `WCS linear transformation matrix element relative to CDELT (axis ${m[1]}, pixel axis ${m[2]})` },
  { pattern: /^CROTA([1-9]\d{0,2})$/, explain: (m) => `Rotation angle about axis ${m[1]} in degrees (older alternative to PC/CD matrices)` },
  { pattern: /^TTYPE([1-9]\d{0,2})$/, explain: (m) => `Name of column ${m[1]} in this table` },
  { pattern: /^TFORM([1-9]\d{0,2})$/, explain: (m) => `Storage format of column ${m[1]} (e.g. E = 32-bit float, D = 64-bit float, K = 64-bit integer)` },
  { pattern: /^TUNIT([1-9]\d{0,2})$/, explain: (m) => `Physical unit of column ${m[1]}` },
  { pattern: /^TBCOL([1-9]\d{0,2})$/, explain: (m) => `Starting byte position of column ${m[1]} in an ASCII TABLE row (1-based)` },
  { pattern: /^TSCAL([1-9]\d{0,2})$/, explain: (m) => `Scale factor multiplied onto stored values in column ${m[1]}` },
  { pattern: /^TZERO([1-9]\d{0,2})$/, explain: (m) => `Zero-point offset added after scaling stored values in column ${m[1]}` },
  { pattern: /^TNULL([1-9]\d{0,2})$/, explain: (m) => `Integer value marking a missing cell in column ${m[1]}` },
  { pattern: /^TDISP([1-9]\d{0,2})$/, explain: (m) => `Suggested display format for column ${m[1]} (e.g. F8.3 or E12.5)` },
  { pattern: /^ZNAXIS([1-9]\d{0,2})$/, explain: (m) => `Number of pixels along axis ${m[1]} of the uncompressed image` },
  { pattern: /^ZTILE([1-9]\d{0,2})$/, explain: (m) => `Tile size along axis ${m[1]} for compressed image storage` },
];

/** Explain a FITS keyword in plain language, or return null when unknown. */
export function explainFitsKeyword(keyword: string): string | null {
  const normalized = keyword.trim().toUpperCase();
  if (normalized === "") return null;
  const fixed = FIXED_KEYWORDS.get(normalized);
  if (fixed !== undefined) return fixed;
  for (const rule of INDEXED_RULES) {
    const match = rule.pattern.exec(normalized);
    if (match !== null) return rule.explain(match);
  }
  return null;
}
