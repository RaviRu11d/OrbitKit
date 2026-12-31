/**
 * Declarative tool registry for the v0.5 industrial dashboard: eight distinct
 * instruments, their routes, file-picker filters, bundled samples, and hash
 * routing. Pure and DOM-free so Vitest runs without jsdom.
 */
import type { RouteFormat } from "./fileRouter";

export type ToolId =
  | "fits" | "geotiff" | "ecsv" | "csv"
  | "parquet" | "votable" | "hdf5" | "netcdf";
/** Route formats plus TSV (tabs are routed as CSV; TSV is the CSV tool alias). */
export type ToolFormat = RouteFormat | "TSV";

export interface SampleSpec {
  id: string;
  label: string;
  subtitle: string;
  fileName: string;
  url: string;
  mimeType: string;
  /** Exact byte length of the bundled file, used by the sample picker. */
  sizeBytes: number;
}

export interface ToolSpec {
  id: ToolId;
  route: string;
  title: string;
  tagline: string;
  formats: readonly ToolFormat[];
  accept: string;
  badges: readonly string[];
  /** Primary sample file name loaded by the card's [Sample] button. */
  sample: string;
  sampleLabel: string;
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
    formats: ["FITS"],
    accept: ".fits,.fit,.fts,.fz,.gz",
    badges: ["2D Images", "3D Cubes", "1D Spectra", "WCS", "Tables", ".fits.gz"],
    sample: "starfield_wcs.fits",
    sampleLabel: "Star field",
    samples: [
      {
        id: "starfield",
        label: "Star field (FITS + WCS)",
        subtitle: "64×64 float image with sky coordinates",
        fileName: "starfield_wcs.fits",
        url: "./samples/starfield_wcs.fits",
        mimeType: "application/fits",
        sizeBytes: 20160,
      },
      {
        id: "kepler-lightcurve",
        label: "Light curve (FITS table + image)",
        subtitle: "Kepler-like BINTABLE, header-only primary, aperture image",
        fileName: "kepler_lightcurve.fits",
        url: "./samples/kepler_lightcurve.fits",
        mimeType: "application/fits",
        sizeBytes: 17280,
      },
    ],
  },
  {
    id: "geotiff",
    route: "#/geotiff",
    title: "GeoTIFF Viewer",
    tagline: "Inspect GeoTIFF terrain bands with CRS coordinates, stretch, colormaps, and NoData masking.",
    formats: ["GEOTIFF"],
    accept: ".tif,.tiff,.geotiff",
    badges: ["EPSG / CRS", "Float32 DEMs", "NoData", "WebGL2 Stretch", "Lon/Lat Hover"],
    sample: "crater_dem.tif",
    sampleLabel: "Crater DEM",
    samples: [
      {
        id: "crater-dem",
        label: "Crater DEM (GeoTIFF)",
        subtitle: "Float32 crater terrain with EPSG:4326 coordinates and NoData cells",
        fileName: "crater_dem.tif",
        url: "./samples/crater_dem.tif",
        mimeType: "image/tiff",
        sizeBytes: 6208,
      },
    ],
  },
  {
    id: "ecsv",
    route: "#/tables",
    title: "ECSV Explorer",
    tagline: "Explore ECSV tables with schema, units, metadata, paging, and plots.",
    formats: ["ECSV"],
    accept: ".ecsv",
    badges: ["ECSV 1.0", "Schema & Units", "Metadata", "2D Plots"],
    sample: "asteroid_taxonomy.ecsv",
    sampleLabel: "Asteroid taxonomy",
    samples: [
      {
        id: "asteroid-taxonomy",
        label: "Asteroid taxonomy (ECSV)",
        subtitle: "25 Main Belt asteroids with orbital elements, albedo, and class",
        fileName: "asteroid_taxonomy.ecsv",
        url: "./samples/asteroid_taxonomy.ecsv",
        mimeType: "text/x-ecsv",
        sizeBytes: 2103,
      },
    ],
  },
  {
    id: "csv",
    route: "#/tables",
    title: "CSV / TSV Explorer",
    tagline: "Explore CSV and TSV tables with delimiter detection, paging, and plots.",
    formats: ["CSV", "TSV"],
    accept: ".csv,.tsv,.tab,.txt",
    badges: ["CSV", "TSV / TAB", "Auto-Delimiter", "2D Plots"],
    sample: "gaia_catalog.csv",
    sampleLabel: "Gaia catalog",
    samples: [
      {
        id: "gaia-catalog",
        label: "Gaia catalog (CSV)",
        subtitle: "25 synthetic stars with missing radial velocities",
        fileName: "gaia_catalog.csv",
        url: "./samples/gaia_catalog.csv",
        mimeType: "text/csv",
        sizeBytes: 2204,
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
    sample: "gaia_nearby.parquet",
    sampleLabel: "Gaia nearby stars",
    samples: [
      {
        id: "gaia-nearby",
        label: "Gaia nearby stars (Parquet)",
        subtitle: "30 nearby stars with 19-digit source_id values and Snappy compression",
        fileName: "gaia_nearby.parquet",
        url: "./samples/gaia_nearby.parquet",
        mimeType: "application/vnd.apache.parquet",
        sizeBytes: 3450,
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
    sample: "vizier_clusters.vot",
    sampleLabel: "VizieR clusters",
    samples: [
      {
        id: "vizier-clusters",
        label: "VizieR clusters (VOTable)",
        subtitle: "Two named tables with UCDs, units, descriptions, and COOSYS",
        fileName: "vizier_clusters.vot",
        url: "./samples/vizier_clusters.vot",
        mimeType: "application/xml",
        sizeBytes: 7221,
      },
    ],
  },
  {
    id: "hdf5",
    route: "#/hdf5",
    title: "HDF5 Explorer",
    tagline: "Browse HDF5 groups, attributes, and datasets as tables, plots, images, or cubes.",
    formats: ["HDF5"],
    accept: ".h5,.hdf5,.he5",
    badges: ["Groups & Attrs", "1D Plot / Table", "2D Image", "3D Cube"],
    sample: "solar_cube.h5",
    sampleLabel: "Solar active region",
    samples: [
      {
        id: "solar-cube",
        label: "Solar active region (HDF5)",
        subtitle: "Nested light curve, 2D image, and 3D wavelength cube with _FillValue",
        fileName: "solar_cube.h5",
        url: "./samples/solar_cube.h5",
        mimeType: "application/x-hdf5",
        sizeBytes: 14016,
      },
    ],
  },
  {
    id: "netcdf",
    route: "#/netcdf",
    title: "NetCDF Explorer",
    tagline: "NetCDF-3 & NetCDF-4 dimensions, variables, unlimited records.",
    formats: ["NETCDF3"],
    accept: ".nc,.nc4",
    badges: ["NetCDF-3", "Dimensions", "Attributes", "Table / Plot / Image"],
    sample: "classic.nc",
    sampleLabel: "Climate series",
    samples: [
      {
        id: "climate-series",
        label: "Climate series (NetCDF)",
        subtitle: "Classic NetCDF-3 climate cube with time, temperature, and grid variables",
        fileName: "classic.nc",
        url: "./samples/classic.nc",
        mimeType: "application/x-netcdf",
        sizeBytes: 720,
      },
    ],
  },
];

export const UPCOMING_FORMATS: readonly string[] = [];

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

/** Resolve a file extension (with or without a leading dot) to its live tool. */
export function getToolForExtension(extension: string): ToolSpec | null {
  const cleaned = extension.trim().toLowerCase();
  if (cleaned === "") return null;
  const dotted = cleaned.startsWith(".") ? cleaned : `.${cleaned}`;
  for (const tool of TOOLS) {
    for (const accepted of tool.accept.split(",")) {
      if (dotted === accepted || dotted.endsWith(accepted)) return tool;
    }
  }
  return null;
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
