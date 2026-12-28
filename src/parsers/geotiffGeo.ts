/**
 * Pure GeoTIFF georeferencing math: affine transforms, bounding boxes,
 * GeoKey/CRS interpretation and preview-to-native pixel mapping. No DOM or
 * geotiff imports so Vitest can exercise it directly.
 */
export type GeoModelType = "geographic" | "projected" | "geocentric" | "none";
/** Maps pixel centres: X = a*col + b*row + c, Y = d*col + e*row + f. */
export interface GeoTiffAffine {
  a: number; b: number; c: number; d: number; e: number; f: number;
}
export interface GeoTiffGeoKeys {
  raw: Record<string, string | number>;
  modelType: GeoModelType;
  epsg: number | null;
  geographicEpsg: number | null;
  projectedEpsg: number | null;
  citation: string | null;
  angularUnits: string | null;
  linearUnits: string | null;
  pixelIsPoint: boolean;
}
export type GeoTiffBounds = [number, number, number, number];
export interface AffineTagValues {
  pixelScale?: readonly number[]; tiepoint?: readonly number[];
  transformation?: readonly number[]; pixelIsPoint?: boolean;
}
const LINEAR_UNITS: Record<number, string> = {
  9001: "metre", 9002: "foot", 9003: "US survey foot", 9030: "nautical mile", 9036: "kilometre",
};
const ANGULAR_UNITS: Record<number, string> = {
  9101: "radian", 9102: "degree", 9103: "arc-minute", 9104: "arc-second", 9105: "grad",
};
const MODEL_TYPES: Record<number, GeoModelType> = { 1: "projected", 2: "geographic", 3: "geocentric" };
function finite(...values: number[]): boolean {
  return values.every((value) => Number.isFinite(value));
}
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\0+$/g, "").trim();
  return text === "" ? null : text;
}
function epsgOrNull(value: unknown): number | null {
  const code = numberOrNull(value);
  return code === null || code <= 0 || code === 32767 ? null : Math.trunc(code);
}
/** Normalise GeoKeys returned by geotiff into a small serialisable object. */
export function readGeoKeys(source: Record<string, unknown> | null): GeoTiffGeoKeys {
  const raw: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(source ?? {})) {
    if (typeof value === "string") raw[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) raw[key] = value;
  }
  const geographicEpsg = epsgOrNull(source?.GeographicTypeGeoKey);
  const projectedEpsg = epsgOrNull(source?.ProjectedCSTypeGeoKey);
  let modelType = MODEL_TYPES[numberOrNull(source?.GTModelTypeGeoKey) ?? -1] ?? "none";
  if (modelType === "none") {
    if (projectedEpsg !== null) modelType = "projected";
    else if (geographicEpsg !== null) modelType = "geographic";
  }
  return {
    raw,
    modelType,
    epsg: projectedEpsg ?? geographicEpsg,
    geographicEpsg,
    projectedEpsg,
    citation: textOrNull(source?.GTCitationGeoKey) ?? textOrNull(source?.GeogCitationGeoKey),
    angularUnits: ANGULAR_UNITS[numberOrNull(source?.GeogAngularUnitsGeoKey) ?? -1] ?? null,
    linearUnits: LINEAR_UNITS[numberOrNull(source?.ProjLinearUnitsGeoKey) ?? -1] ?? null,
    pixelIsPoint: numberOrNull(source?.GTRasterTypeGeoKey) === 2,
  };
}
/** True when the keys name a CRS rather than just an empty GeoKey record. */
export function hasCrsInfo(keys: GeoTiffGeoKeys): boolean {
  return keys.modelType !== "none" || keys.epsg !== null || keys.citation !== null;
}
/**
 * Build a pixel-centre affine from ModelTransformation or ModelPixelScale +
 * ModelTiepoint. PixelIsArea tags describe corners, shifted by half a pixel.
 */
export function affineFromTags(tags: AffineTagValues): GeoTiffAffine | null {
  const half = tags.pixelIsPoint ? 0 : 0.5;
  const m = tags.transformation;
  if (m !== undefined && m.length >= 16) {
    const [a, b, , c0, d, e, , f0] = m;
    if (finite(a, b, c0, d, e, f0)) {
      return { a, b, c: c0 + (a + b) * half, d, e, f: f0 + (d + e) * half };
    }
  }
  const tp = tags.tiepoint;
  const sc = tags.pixelScale;
  if (tp !== undefined && sc !== undefined && tp.length >= 6 && sc.length >= 2) {
    const [i, j] = tp, x = tp[3], y = tp[4], sx = sc[0], sy = sc[1];
    if (finite(i, j, x, y, sx, sy) && sx !== 0 && sy !== 0) {
      return { a: sx, b: 0, c: x + (half - i) * sx, d: 0, e: -sy, f: y + (j - half) * sy };
    }
  }
  return null;
}
/** Re-express a full-resolution affine for an overview's pixel grid. */
export function scaleAffine(full: GeoTiffAffine, scaleX: number, scaleY: number): GeoTiffAffine {
  const dx = (scaleX - 1) / 2;
  const dy = (scaleY - 1) / 2;
  return {
    a: full.a * scaleX, b: full.b * scaleY, c: full.c + full.a * dx + full.b * dy,
    d: full.d * scaleX, e: full.e * scaleY, f: full.f + full.d * dx + full.e * dy,
  };
}
/** Convert a 0-based pixel-centre coordinate to map coordinates. */
export function pixelToGeo(
  transform: GeoTiffAffine, px: number, py: number,
): { x: number; y: number } {
  return {
    x: transform.a * px + transform.b * py + transform.c,
    y: transform.d * px + transform.e * py + transform.f,
  };
}
/** Axis-aligned bounds of all outer pixel corners. */
export function geoBounds(
  transform: GeoTiffAffine, width: number, height: number,
): GeoTiffBounds {
  const xs: number[] = [], ys: number[] = [];
  const corners = [[-0.5, -0.5], [width - 0.5, -0.5], [width - 0.5, height - 0.5], [-0.5, height - 0.5]];
  for (const [px, py] of corners) {
    const point = pixelToGeo(transform, px, py);
    xs.push(point.x);
    ys.push(point.y);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function utmName(code: number): string | null {
  const north = code >= 32601 && code <= 32660;
  const south = code >= 32701 && code <= 32760;
  if (!north && !south) return null;
  return `WGS 84 / UTM zone ${code - (south ? 32700 : 32600)}${south ? "S" : "N"}`;
}
/** Short human CRS label such as "EPSG:4326 (WGS 84)". */
export function crsLabel(keys: GeoTiffGeoKeys): string | null {
  const code = keys.projectedEpsg ?? keys.geographicEpsg;
  if (code === null) return keys.citation;
  const known = code === 4326 ? "WGS 84"
    : code === 3857 ? "WGS 84 / Pseudo-Mercator"
    : code === 4269 ? "NAD83" : code === 4258 ? "ETRS89" : utmName(code);
  const name = known ?? keys.citation;
  return name === null ? `EPSG:${code}` : `EPSG:${code} (${name})`;
}
/** Short suffix for projected coordinates, e.g. "m" or "ft". */
export function linearUnitSuffix(keys: GeoTiffGeoKeys): string {
  switch (keys.linearUnits) {
    case "foot": return "ft";
    case "US survey foot": return "ftUS";
    case "kilometre": return "km";
    case "nautical mile": return "nmi";
    default: return "m";
  }
}
function fixed(value: number, digits: number): string {
  const threshold = 0.5 * 10 ** -digits;
  return (Math.abs(value) < threshold ? 0 : value).toFixed(digits);
}
/**
 * "Lon …  Lat …" / "E …  N …" for a top-origin GeoTIFF pixel centre. Pass
 * null coordinates for the empty-hover placeholder.
 */
export function formatGeoCoordinate(
  keys: GeoTiffGeoKeys, transform: GeoTiffAffine | null, col: number | null, row: number | null,
): string | null {
  if (transform === null) return null;
  const point = col === null || row === null ? null : pixelToGeo(transform, col, row);
  if (keys.modelType === "geographic") {
    const suffix = keys.angularUnits === "radian" ? " rad" : "°";
    return point === null
      ? "Lon —  Lat —"
      : `Lon ${fixed(point.x, 6)}${suffix}  Lat ${fixed(point.y, 6)}${suffix}`;
  }
  const unit = keys.modelType === "projected" || keys.modelType === "geocentric"
    ? ` ${linearUnitSuffix(keys)}` : "";
  const lonLabel = keys.modelType === "projected" ? "E" : "X";
  const latLabel = keys.modelType === "projected" ? "N" : "Y";
  return point === null
    ? `${lonLabel} —  ${latLabel} —`
    : `${lonLabel} ${fixed(point.x, 2)}${unit}  ${latLabel} ${fixed(point.y, 2)}${unit}`;
}
/**
 * Map a bottom-up Preview pixel to the top-origin native GeoTIFF pixel that
 * geotiff's nearest-neighbour resampler placed there. Never out of bounds.
 */
export function previewToGeoTiffPixel(
  previewWidth: number, previewHeight: number, nativeWidth: number, nativeHeight: number,
  previewX: number, previewY: number,
): { col: number; row: number } {
  const px = Math.max(0, Math.min(previewWidth - 1, Math.round(previewX)));
  const py = Math.max(0, Math.min(previewHeight - 1, Math.round(previewY)));
  const topY = previewHeight - 1 - py;
  const col = Math.max(0, Math.min(nativeWidth - 1, Math.round((nativeWidth / previewWidth) * px)));
  const row = Math.max(0, Math.min(nativeHeight - 1, Math.round((nativeHeight / previewHeight) * topY)));
  return { col, row };
}
