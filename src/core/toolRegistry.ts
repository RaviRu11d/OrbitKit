/**
 * Declarative tool registry for the hybrid dashboard: live tools, their
 * routes, file-picker filters, badges, bundled samples, and hash routing.
 * Pure and DOM-free so Vitest runs without jsdom.
 */
import type { RouteFormat } from "./fileRouter";

export type ToolId = "fits" | "tables" | "parquet" | "votable";
/** Route formats plus TSV (tabs are routed as CSV; TSV is a tables alias). */
export type ToolFormat = RouteFormat | "TSV";

export interface SampleSpec {
  id: string;
  label: string;
  subtitle: string;
  fileName: string;
  url: string;
  mimeType: string;
}

export interface ToolSpec {
  id: ToolId;
  route: string;
  title: string;
  tagline: string;
  formats: readonly ToolFormat[];
  accept: string;
  badges: readonly string[];
  samples: readonly SampleSpec[];
}

export type HashRoute =
  | { kind: "dashboard" }
  | { kind: "tool"; toolId: ToolId };

export const TOOLS: readonly ToolSpec[] = [
  {
    id: "fits",
    route: "#/fits",
    title: "FITS Inspector",
    tagline: "Inspect FITS images, cubes, spectra, headers, WCS, and binary tables.",
    formats: ["FITS", "GEOTIFF", "HDF5", "NETCDF3"],
    accept: ".fits,.fit,.fts,.fz,.gz,.tif,.tiff,.geotiff,.h5,.hdf5,.he5,.nc,.nc4",
    badges: ["2D Images", "3D Cubes", "1D Spectra", "WCS", "Tables", ".fits.gz"],
    samples: [
      {
        id: "starfield",
        label: "Star field (FITS + WCS)",
        subtitle: "64×64 float image with sky coordinates",
        fileName: "starfield_wcs.fits",
        url: "./samples/starfield_wcs.fits",
        mimeType: "application/fits",
      },
      {
        id: "kepler-lightcurve",
        label: "Light curve (FITS table + image)",
        subtitle: "Kepler-like BINTABLE, header-only primary, aperture image",
        fileName: "kepler_lightcurve.fits",
        url: "./samples/kepler_lightcurve.fits",
        mimeType: "application/fits",
      },
    ],
  },
  {
    id: "tables",
    route: "#/tables",
    title: "CSV / ECSV Explorer",
    tagline: "Explore ECSV, CSV, and TSV tables with schema, units, paging, and plots.",
    formats: ["ECSV", "CSV", "TSV"],
    accept: ".ecsv,.csv,.tsv,.tab,.txt",
    badges: ["ECSV 1.0", "CSV / TSV", "Units & Schema", "2D Plots"],
    samples: [
      {
        id: "asteroid-taxonomy",
        label: "Asteroid taxonomy (ECSV)",
        subtitle: "25 Main Belt asteroids with orbital elements, albedo, and class",
        fileName: "asteroid_taxonomy.ecsv",
        url: "./samples/asteroid_taxonomy.ecsv",
        mimeType: "text/x-ecsv",
      },
      {
        id: "gaia-catalog",
        label: "Gaia catalog (CSV)",
        subtitle: "25 synthetic stars with missing radial velocities",
        fileName: "gaia_catalog.csv",
        url: "./samples/gaia_catalog.csv",
        mimeType: "text/csv",
      },
    ],
  },
  {
    id: "parquet",
    route: "#/parquet",
    title: "Parquet Explorer",
    tagline: "Read lazy Parquet footers, row groups, metadata, and typed columns on demand.",
    formats: ["PARQUET"],
    accept: ".parquet,.pq",
    badges: ["PARQUET", "Snappy", "Lazy Paging", "19-digit IDs", "Plots"],
    samples: [
      {
        id: "gaia-nearby",
        label: "Gaia nearby stars (Parquet)",
        subtitle: "30 nearby stars with 19-digit source_id values and Snappy compression",
        fileName: "gaia_nearby.parquet",
        url: "./samples/gaia_nearby.parquet",
        mimeType: "application/vnd.apache.parquet",
      },
    ],
  },
  {
    id: "votable",
    route: "#/votable",
    title: "VOTable Inspector",
    tagline: "Explore multi-table VOTable catalogs with UCDs, units, COOSYS, and plots.",
    formats: ["VOTABLE"],
    accept: ".vot,.votable,.xml",
    badges: ["VOTable 1.4", "Multi-Table", "UCDs & Units", "COOSYS / PARAM", "Plots"],
    samples: [
      {
        id: "vizier-clusters",
        label: "VizieR clusters (VOTable)",
        subtitle: "Two named tables with UCDs, units, descriptions, and COOSYS",
        fileName: "vizier_clusters.vot",
        url: "./samples/vizier_clusters.vot",
        mimeType: "application/xml",
      },
    ],
  },
];

export const UPCOMING_FORMATS: readonly string[] = [
  "GeoTIFF", "HDF5 / NetCDF",
];

/** Union of every live tool's file-picker extensions, in declaration order. */
export const ALL_ACCEPTED_EXTENSIONS: string = Array.from(
  new Set(TOOLS.flatMap((tool) => tool.accept.split(","))),
).join(",");

export function getToolById(id: ToolId): ToolSpec {
  const tool = TOOLS.find((candidate) => candidate.id === id);
  if (tool === undefined) throw new Error(`Unknown tool: ${id}`);
  return tool;
}

export function getToolForFormat(format: ToolFormat): ToolSpec | null {
  return TOOLS.find((tool) => tool.formats.includes(format)) ?? null;
}

/** Known tool routes map to a tool launch view; anything else is the dashboard. */
export function parseHashRoute(hash: string): HashRoute {
  const path = hash.split("?", 1)[0] ?? "";
  const normalized = path.trim().toLowerCase().replace(/\/+$/, "");
  const match = TOOLS.find((tool) => tool.route === normalized);
  return match === undefined
    ? { kind: "dashboard" }
    : { kind: "tool", toolId: match.id };
}
