import type { Card } from "../parsers/fitsHeader";

export type WcsProjection = "TAN" | "SIN" | "CAR" | "ARC";

export interface Wcs2D {
  projection: WcsProjection;
  coordSystem: "equatorial" | "galactic" | "ecliptic";
  lonLabel: string;
  latLabel: string;
  swapped: boolean;
  crpix: [number, number];
  crval: [number, number];
  cd: [number, number, number, number];
  invCd: [number, number, number, number];
  lonpole: number;
  latpole: number;
}

export type WcsParseResult =
  | { status: "ok"; wcs: Wcs2D }
  | { status: "unsupported"; projection: string; reason: string }
  | { status: "none" };

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const TAU = 2 * Math.PI;
const PROJECTIONS: readonly WcsProjection[] = ["TAN", "SIN", "CAR", "ARC"];
const LABELS = {
  equatorial: ["RA", "Dec"],
  galactic: ["GLON", "GLAT"],
  ecliptic: ["ELON", "ELAT"],
} as const;
const AXES: Record<string, [CoordSystem, "lon" | "lat"]> = {
  "RA---": ["equatorial", "lon"],
  "DEC--": ["equatorial", "lat"],
  "GLON-": ["galactic", "lon"],
  "GLAT-": ["galactic", "lat"],
  "ELON-": ["ecliptic", "lon"],
  "ELAT-": ["ecliptic", "lat"],
};

type CoordSystem = Wcs2D["coordSystem"];
type HeaderMap = Map<string, Card["value"]>;
type Axis = { system: CoordSystem; kind: "lon" | "lat"; code: string };

function buildMap(cards: readonly Card[]): HeaderMap {
  const map: HeaderMap = new Map();
  for (const card of cards) {
    const key = card.keyword.trim().toUpperCase();
    if (key) map.set(key, card.value);
  }
  return map;
}

function num(map: HeaderMap, key: string): number | undefined {
  const value = map.get(key);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function str(map: HeaderMap, key: string): string | undefined {
  const value = map.get(key);
  return typeof value === "string" ? value.trim().toUpperCase() : undefined;
}

function classify(ctype: string | undefined): Axis | null {
  const text = (ctype ?? "").trim().toUpperCase();
  const axis = AXES[text.slice(0, 5)];
  return axis ? { system: axis[0], kind: axis[1], code: text.slice(5, 8) } : null;
}

function wcsMatrix(map: HeaderMap): [number, number, number, number] | null {
  const has = (keys: string[]) => keys.some((key) => num(map, key) !== undefined);
  if (has(["CD1_1", "CD1_2", "CD2_1", "CD2_2"])) {
    return [num(map, "CD1_1") ?? 0, num(map, "CD1_2") ?? 0, num(map, "CD2_1") ?? 0, num(map, "CD2_2") ?? 0];
  }
  if (has(["PC1_1", "PC1_2", "PC2_1", "PC2_2"])) {
    const d1 = num(map, "CDELT1") ?? 1, d2 = num(map, "CDELT2") ?? 1;
    return [d1 * (num(map, "PC1_1") ?? 1), d1 * (num(map, "PC1_2") ?? 0), d2 * (num(map, "PC2_1") ?? 0), d2 * (num(map, "PC2_2") ?? 1)];
  }
  const d1 = num(map, "CDELT1"), d2 = num(map, "CDELT2");
  if (d1 === undefined || d2 === undefined) return null;
  const rho = (num(map, "CROTA2") ?? num(map, "CROTA1") ?? 0) * DEG;
  return [d1 * Math.cos(rho), -d2 * Math.sin(rho), d1 * Math.sin(rho), d2 * Math.cos(rho)];
}

export function parseWcs(cards: readonly Card[]): WcsParseResult {
  const map = buildMap(cards);
  const axis1 = classify(str(map, "CTYPE1")), axis2 = classify(str(map, "CTYPE2"));
  if (!axis1 || !axis2 || axis1.system !== axis2.system || axis1.kind === axis2.kind) return { status: "none" };
  const code1 = axis1.code, projectionName = code1 || "unknown";
  if (code1 !== axis2.code || !(PROJECTIONS as readonly string[]).includes(code1)) {
    return { status: "unsupported", projection: projectionName, reason: `Unsupported WCS projection: ${projectionName}` };
  }
  const projection = code1 as WcsProjection;
  const crpix1 = num(map, "CRPIX1"), crpix2 = num(map, "CRPIX2");
  const crval1 = num(map, "CRVAL1"), crval2 = num(map, "CRVAL2");
  if (crpix1 === undefined || crpix2 === undefined || crval1 === undefined || crval2 === undefined) return { status: "none" };
  const cd = wcsMatrix(map);
  if (!cd) return { status: "none" };
  const [m11, m12, m21, m22] = cd;
  const det = m11 * m22 - m12 * m21;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-30) {
    return { status: "unsupported", projection, reason: "Singular WCS matrix" };
  }
  const swapped = axis1.kind === "lat";
  const crval: [number, number] = swapped ? [crval2, crval1] : [crval1, crval2];
  const lonpole = num(map, "LONPOLE") ?? (projection === "CAR" && crval[1] < 0 ? 180 : projection === "CAR" ? 0 : 180);
  const labels = LABELS[axis1.system];
  return {
    status: "ok",
    wcs: {
      projection, coordSystem: axis1.system, lonLabel: labels[0], latLabel: labels[1], swapped,
      crpix: [crpix1, crpix2], crval, cd, invCd: [m22 / det, -m12 / det, -m21 / det, m11 / det],
      lonpole, latpole: num(map, "LATPOLE") ?? 90,
    },
  };
}

interface Rotation { alphaP: number; deltaP: number; phiP: number; }

function clampUnit(value: number): number { return Math.max(-1, Math.min(1, value)); }

function wrapPi(rad: number): number {
  let value = (rad + Math.PI) % TAU;
  if (value < 0) value += TAU;
  return value - Math.PI;
}

function getRotation(wcs: Wcs2D): Rotation | null {
  const alpha0 = wcs.crval[0] * DEG, delta0 = wcs.crval[1] * DEG, phiP = wcs.lonpole * DEG;
  if (wcs.projection !== "CAR") return { alphaP: alpha0, deltaP: delta0, phiP };
  const cosPhi = Math.cos(phiP);
  if (Math.abs(cosPhi) < 1e-15) return null;
  const ratio = Math.sin(delta0) / Math.abs(cosPhi);
  if (Math.abs(ratio) > 1 + 1e-12) return null;
  const base = cosPhi < 0 ? Math.PI : 0, angle = Math.acos(clampUnit(ratio));
  const target = wcs.latpole * DEG, candidates: number[] = [];
  for (const raw of [base + angle, base - angle]) {
    const candidate = wrapPi(raw);
    if (Math.abs(candidate) <= Math.PI / 2 + 1e-12) {
      candidates.push(Math.max(-Math.PI / 2, Math.min(Math.PI / 2, candidate)));
    }
  }
  if (candidates.length === 0) return null;
  const deltaP = candidates.reduce((a, b) => (Math.abs(a - target) <= Math.abs(b - target) ? a : b));
  const cosDp = Math.cos(deltaP), cosD0 = Math.cos(delta0);
  let alphaP: number;
  if (Math.abs(cosDp) < 1e-12) {
    alphaP = deltaP > 0 ? alpha0 + phiP - Math.PI : alpha0 - phiP;
  } else if (Math.abs(cosD0) < 1e-12) {
    alphaP = alpha0;
  } else {
    alphaP = alpha0 - Math.atan2(Math.sin(phiP) * cosDp, -Math.sin(deltaP) * Math.sin(delta0));
  }
  return { alphaP, deltaP, phiP };
}

function nativeToCelestial(rot: Rotation, phi: number, theta: number): { lon: number; lat: number } {
  const { alphaP, deltaP, phiP } = rot;
  if (Math.abs(Math.cos(deltaP)) < 1e-12) {
    return deltaP > 0 ? { lon: alphaP + phi - phiP - Math.PI, lat: theta } : { lon: alphaP - phi + phiP, lat: -theta };
  }
  const st = Math.sin(theta), ct = Math.cos(theta), sd = Math.sin(deltaP), cd = Math.cos(deltaP);
  const dphi = phi - phiP;
  const lat = Math.asin(clampUnit(st * sd + ct * cd * Math.cos(dphi)));
  const lon = alphaP + Math.atan2(-ct * Math.sin(dphi), st * cd - ct * sd * Math.cos(dphi));
  return { lon, lat };
}

function celestialToNative(rot: Rotation, lon: number, lat: number): { phi: number; theta: number } {
  const { alphaP, deltaP, phiP } = rot;
  if (Math.abs(Math.cos(deltaP)) < 1e-12) {
    return deltaP > 0 ? { phi: lon - alphaP + phiP + Math.PI, theta: lat } : { phi: alphaP + phiP - lon, theta: -lat };
  }
  const sl = Math.sin(lat), cl = Math.cos(lat), sd = Math.sin(deltaP), cd = Math.cos(deltaP);
  const dl = lon - alphaP;
  const theta = Math.asin(clampUnit(sl * sd + cl * cd * Math.cos(dl)));
  const phi = phiP + Math.atan2(-cl * Math.sin(dl), sl * cd - cl * sd * Math.cos(dl));
  return { phi, theta };
}

function wrap360(deg: number): number {
  const value = deg % 360, wrapped = value < 0 ? value + 360 : value;
  return wrapped >= 360 || Object.is(wrapped, -0) ? 0 : wrapped;
}

export function pixelToSky(wcs: Wcs2D, x: number, y: number): { lon: number; lat: number } | null {
  const dx = x - wcs.crpix[0], dy = y - wcs.crpix[1];
  const u = wcs.cd[0] * dx + wcs.cd[1] * dy, v = wcs.cd[2] * dx + wcs.cd[3] * dy;
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  const xi = wcs.swapped ? v : u, eta = wcs.swapped ? u : v;
  let phi = 0, theta = 0;

  if (wcs.projection === "TAN") {
    const r = Math.hypot(xi, eta);
    if (r === 0) theta = Math.PI / 2;
    else { theta = Math.atan2(RAD, r); phi = Math.atan2(xi, -eta); }
  } else if (wcs.projection === "SIN") {
    const r = Math.hypot(xi, eta), radius = r * DEG;
    if (radius > 1 + 1e-12) return null;
    theta = Math.acos(clampUnit(radius));
    phi = r === 0 ? 0 : Math.atan2(xi, -eta);
  } else if (wcs.projection === "ARC") {
    const r = Math.hypot(xi, eta), radius = r * DEG;
    if (radius > Math.PI) return null;
    theta = Math.PI / 2 - radius;
    phi = radius === 0 ? 0 : Math.atan2(xi, -eta);
  } else {
    phi = xi * DEG; theta = eta * DEG;
    if (Math.abs(theta) > Math.PI / 2 + 1e-12) return null;
    theta = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, theta));
  }

  const rotation = getRotation(wcs);
  if (!rotation) return null;
  const sky = nativeToCelestial(rotation, phi, theta);
  if (!Number.isFinite(sky.lon) || !Number.isFinite(sky.lat)) return null;
  return { lon: wrap360(sky.lon * RAD), lat: sky.lat * RAD };
}

export function skyToPixel(wcs: Wcs2D, lonDeg: number, latDeg: number): { x: number; y: number } | null {
  if (!Number.isFinite(lonDeg) || !Number.isFinite(latDeg) || latDeg < -90 || latDeg > 90) return null;
  const rotation = getRotation(wcs);
  if (!rotation) return null;
  const { phi, theta } = celestialToNative(rotation, wrap360(lonDeg) * DEG, latDeg * DEG);
  const st = Math.sin(theta), ct = Math.cos(theta);
  let xi: number, eta: number;

  if (wcs.projection === "TAN") {
    if (st <= 0) return null;
    xi = (ct / st) * Math.sin(phi); eta = (-ct / st) * Math.cos(phi);
  } else if (wcs.projection === "SIN") {
    if (st < 0) return null;
    xi = ct * Math.sin(phi); eta = -ct * Math.cos(phi);
  } else if (wcs.projection === "ARC") {
    const r = Math.PI / 2 - theta;
    xi = r * Math.sin(phi); eta = -r * Math.cos(phi);
  } else {
    xi = wrapPi(phi); eta = theta;
  }

  xi *= RAD; eta *= RAD;
  if (!Number.isFinite(xi) || !Number.isFinite(eta)) return null;
  const u = wcs.swapped ? eta : xi, v = wcs.swapped ? xi : eta;
  const px = wcs.crpix[0] + wcs.invCd[0] * u + wcs.invCd[1] * v;
  const py = wcs.crpix[1] + wcs.invCd[2] * u + wcs.invCd[3] * v;
  return Number.isFinite(px) && Number.isFinite(py) ? { x: px, y: py } : null;
}

export function formatRa(deg: number): string {
  const total = Math.round(wrap360(deg) * 24000) % 8640000;
  const h = Math.floor(total / 360000), m = Math.floor((total % 360000) / 6000), s = total % 6000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(Math.floor(s / 100)).padStart(2, "0")}.${String(s % 100).padStart(2, "0")}`;
}

export function formatDec(deg: number): string {
  const clamped = Math.max(-90, Math.min(90, deg)), sign = clamped < 0 ? "-" : "+";
  const total = Math.min(Math.round(Math.abs(clamped) * 36000), 3240000);
  const d = Math.floor(total / 36000), rem = total % 36000, m = Math.floor(rem / 600), s = rem % 600;
  return `${sign}${String(d).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(Math.floor(s / 10)).padStart(2, "0")}.${s % 10}`;
}
