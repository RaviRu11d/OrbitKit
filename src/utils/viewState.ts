/**
 * Shareable OrbitKit view state: route + theme only. Strictly non-data so a
 * copied link or JSON never carries file names, paths, or file contents.
 * Pure and DOM-free so Vitest runs without jsdom.
 */
import { getToolById, parseHashRoute } from "../core/toolRegistry";

export const VIEW_STATE_VERSION = 1 as const;
export type ViewRoute =
  | "#/" | "#/fits" | "#/tables" | "#/parquet" | "#/votable" | "#/geotiff" | "#/hdf5" | "#/netcdf";
export type ViewTheme = "dark" | "light";

export interface OrbitKitViewState {
  version: 1;
  route: ViewRoute;
  theme: ViewTheme;
}

/** Route plus an explicit theme override only when `?theme=` was supplied. */
export interface DecodedViewStateHash {
  route: ViewRoute;
  theme?: ViewTheme;
}

export type ParseViewStateResult =
  | { ok: true; state: OrbitKitViewState }
  | { ok: false; error: string };

export const VIEW_ROUTES: readonly ViewRoute[] = [
  "#/", "#/fits", "#/tables", "#/parquet", "#/votable", "#/geotiff", "#/hdf5", "#/netcdf",
];
export const VIEW_THEMES: readonly ViewTheme[] = ["dark", "light"];
export const DEFAULT_VIEW_STATE: OrbitKitViewState = {
  version: VIEW_STATE_VERSION,
  route: "#/",
  theme: "dark",
};

const ALLOWED_KEYS: readonly string[] = ["version", "route", "theme"];

function isViewRoute(value: unknown): value is ViewRoute {
  return typeof value === "string" && (VIEW_ROUTES as readonly string[]).includes(value);
}

function isViewTheme(value: unknown): value is ViewTheme {
  return value === "dark" || value === "light";
}

function routeFromHash(hash: string): ViewRoute {
  const route = parseHashRoute(hash);
  if (route.kind === "dashboard") return "#/";
  const candidate = getToolById(route.toolId).route;
  return isViewRoute(candidate) ? candidate : "#/";
}

function decodeQueryPart(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return "";
  }
}

/**
 * Decode route and valid `theme` override from a location hash. Never throws:
 * unknown or invalid parameters are ignored, and `theme` is present only when
 * a valid `?theme=dark` or `?theme=light` was explicitly supplied.
 */
export function decodeViewStateHash(hash: string): DecodedViewStateHash {
  const route = routeFromHash(hash);
  const queryStart = hash.indexOf("?");
  if (queryStart < 0) return { route };
  const query = hash.slice(queryStart + 1).split("#", 1)[0] ?? "";
  for (const pair of query.split("&")) {
    const equals = pair.indexOf("=");
    if (equals < 0) continue;
    if (decodeQueryPart(pair.slice(0, equals)) !== "theme") continue;
    const value = decodeQueryPart(pair.slice(equals + 1));
    if (isViewTheme(value)) return { route, theme: value };
  }
  return { route };
}

/** Encode route plus the exact theme so a shared link restores both. */
export function encodeViewStateHash(state: OrbitKitViewState): string {
  const route = isViewRoute(state.route) ? state.route : DEFAULT_VIEW_STATE.route;
  const theme = isViewTheme(state.theme) ? state.theme : DEFAULT_VIEW_STATE.theme;
  return `${route}?theme=${theme}`;
}

export function viewStateFromHash(hash: string, fallbackTheme: ViewTheme): OrbitKitViewState {
  const decoded = decodeViewStateHash(hash);
  return {
    version: VIEW_STATE_VERSION,
    route: decoded.route,
    theme: decoded.theme ?? fallbackTheme,
  };
}

export function serializeViewStateJson(state: OrbitKitViewState): string {
  return JSON.stringify({
    version: VIEW_STATE_VERSION,
    route: state.route,
    theme: state.theme,
  });
}

/** Strictly validate pasted view-state JSON and return plain-language errors. */
export function parseViewStateJson(raw: string): ParseViewStateResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: "That is not valid JSON. Paste a copied OrbitKit view-state JSON object.",
    };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "View state must be a JSON object with version, route, and theme." };
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.includes(key)) {
      return {
        ok: false,
        error: "View state contains an unsupported field. Only version, route, and theme are allowed.",
      };
    }
  }
  if (record.version !== VIEW_STATE_VERSION) {
    return { ok: false, error: "View state version must be 1." };
  }
  if (!isViewRoute(record.route)) {
    return {
      ok: false,
      error: 'Route must be "#/", "#/fits", "#/tables", "#/parquet", "#/votable", "#/geotiff", "#/hdf5", or "#/netcdf".',
    };
  }
  if (!isViewTheme(record.theme)) {
    return { ok: false, error: 'Theme must be "dark" or "light".' };
  }
  return {
    ok: true,
    state: { version: VIEW_STATE_VERSION, route: record.route, theme: record.theme },
  };
}
