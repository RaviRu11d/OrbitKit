import { describe, expect, it } from "vitest";
import {
  ALL_ACCEPTED_EXTENSIONS,
  TOOLS,
  UPCOMING_FORMATS,
  getToolById,
  getToolForExtension,
  getToolForFormat,
  parseHashRoute,
  type ToolFormat,
  type ToolId,
} from "../src/core/toolRegistry";

describe("hash routing", () => {
  it("falls back to the dashboard for empty, unknown, or malformed hashes", () => {
    for (const hash of [
      "",
      "#",
      "#/",
      "#/unknown",
      "#/fits/extra",
      "#/unknown?theme=light",
      "#dashboard",
    ]) {
      expect(parseHashRoute(hash)).toEqual({ kind: "dashboard" });
    }
  });

  it("maps the known tool routes to their tool launch views", () => {
    expect(parseHashRoute("#/fits")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/tables")).toEqual({ kind: "tool", toolId: "ecsv" });
    expect(parseHashRoute("#/parquet")).toEqual({ kind: "tool", toolId: "parquet" });
    expect(parseHashRoute("#/votable")).toEqual({ kind: "tool", toolId: "votable" });
    expect(parseHashRoute("#/geotiff")).toEqual({ kind: "tool", toolId: "geotiff" });
    expect(parseHashRoute("#/hdf5")).toEqual({ kind: "tool", toolId: "hdf5" });
    expect(parseHashRoute("#/netcdf")).toEqual({ kind: "tool", toolId: "netcdf" });
    expect(parseHashRoute("#/fits/")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/parquet/")).toEqual({ kind: "tool", toolId: "parquet" });
    expect(parseHashRoute("#/votable/")).toEqual({ kind: "tool", toolId: "votable" });
    expect(parseHashRoute("#/geotiff/")).toEqual({ kind: "tool", toolId: "geotiff" });
    expect(parseHashRoute("#/hdf5/")).toEqual({ kind: "tool", toolId: "hdf5" });
    expect(parseHashRoute("#/netcdf/")).toEqual({ kind: "tool", toolId: "netcdf" });
    expect(parseHashRoute(" #/TABLES ")).toEqual({ kind: "tool", toolId: "ecsv" });
  });

  it("ignores query parameters such as view-state theme overrides", () => {
    expect(parseHashRoute("#/fits?theme=light")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/fits/?theme=dark")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/tables?x=1")).toEqual({ kind: "tool", toolId: "ecsv" });
    expect(parseHashRoute("#/tables?theme=light&x=1")).toEqual({
      kind: "tool",
      toolId: "ecsv",
    });
    expect(parseHashRoute("#/parquet?theme=light")).toEqual({
      kind: "tool",
      toolId: "parquet",
    });
    expect(parseHashRoute("#/votable?x=1")).toEqual({ kind: "tool", toolId: "votable" });
    expect(parseHashRoute("#/geotiff?theme=light")).toEqual({ kind: "tool", toolId: "geotiff" });
    expect(parseHashRoute("#/hdf5?x=1")).toEqual({ kind: "tool", toolId: "hdf5" });
    expect(parseHashRoute("#/netcdf?x=1")).toEqual({ kind: "tool", toolId: "netcdf" });
    expect(parseHashRoute("#/?theme=light")).toEqual({ kind: "dashboard" });
    expect(parseHashRoute("#/fits?")).toEqual({ kind: "tool", toolId: "fits" });
  });
});

describe("format-to-tool mapping", () => {
  it("routes each detected format to its distinct live tool", () => {
    const cases: Array<[ToolFormat, ToolId | null]> = [
      ["FITS", "fits"],
      ["ECSV", "ecsv"],
      ["CSV", "csv"],
      ["TSV", "csv"],
      ["PARQUET", "parquet"],
      ["VOTABLE", "votable"],
      ["GEOTIFF", "geotiff"],
      ["HDF5", "hdf5"],
      ["NETCDF3", "netcdf"],
      ["UNKNOWN", null],
      ["GZIP", null],
    ];
    for (const [format, expected] of cases) {
      expect(getToolForFormat(format)?.id ?? null, format).toBe(expected);
    }
  });

  it("maps extensions (with or without a dot) to their owning tool", () => {
    expect(getToolForExtension(".fits")?.id).toBe("fits");
    expect(getToolForExtension("fit")?.id).toBe("fits");
    expect(getToolForExtension(".tif")?.id).toBe("geotiff");
    expect(getToolForExtension(".ecsv")?.id).toBe("ecsv");
    expect(getToolForExtension(".csv")?.id).toBe("csv");
    expect(getToolForExtension("TSV")?.id).toBe("csv");
    expect(getToolForExtension(".pq")?.id).toBe("parquet");
    expect(getToolForExtension(".vot")?.id).toBe("votable");
    expect(getToolForExtension(".h5")?.id).toBe("hdf5");
    expect(getToolForExtension(".nc")?.id).toBe("netcdf");
    expect(getToolForExtension(".nc4")?.id).toBe("netcdf");
    expect(getToolForExtension(".unknown")).toBeNull();
    expect(getToolForExtension("")).toBeNull();
  });

  it("maps every declared tool format back to its owning tool", () => {
    for (const tool of TOOLS) {
      for (const format of tool.formats) {
        expect(getToolForFormat(format)).toBe(tool);
      }
    }
  });
});

describe("tool registry", () => {
  it("defines the eight distinct live instruments with stable titles, routes, and filters", () => {
    expect(TOOLS.map((tool) => tool.id)).toEqual([
      "fits", "geotiff", "ecsv", "csv", "parquet", "votable", "hdf5", "netcdf",
    ]);
    for (const tool of TOOLS) {
      const expectedRoute = tool.id === "ecsv" || tool.id === "csv" ? "#/tables" : `#/${tool.id}`;
      expect(tool.route).toBe(expectedRoute);
      expect(parseHashRoute(tool.route).kind).toBe("tool");
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.tagline.length).toBeGreaterThan(0);
      expect(tool.badges.length).toBeGreaterThan(0);
      const extensions = tool.accept.split(",");
      expect(extensions.length).toBeGreaterThan(0);
      for (const ext of extensions) expect(ext).toMatch(/^\.[a-z0-9]+$/);
      expect(getToolById(tool.id)).toBe(tool);
      expect(tool.sampleLabel.length).toBeGreaterThan(0);
    }
    expect(getToolById("fits").title).toBe("FITS Inspector");
    expect(getToolById("geotiff").title).toBe("GeoTIFF Viewer");
    expect(getToolById("ecsv").title).toBe("ECSV Explorer");
    expect(getToolById("csv").title).toBe("CSV / TSV Explorer");
    expect(getToolById("parquet").title).toBe("Parquet Explorer");
    expect(getToolById("votable").title).toBe("VOTable Inspector");
    expect(getToolById("hdf5").title).toBe("HDF5 Explorer");
    expect(getToolById("netcdf").title).toBe("NetCDF Explorer");
    expect(getToolById("fits").formats).toEqual(["FITS"]);
    expect(getToolById("geotiff").formats).toEqual(["GEOTIFF"]);
    expect(getToolById("ecsv").formats).toEqual(["ECSV"]);
    expect(getToolById("csv").formats).toEqual(["CSV", "TSV"]);
    expect(getToolById("parquet").formats).toEqual(["PARQUET"]);
    expect(getToolById("votable").formats).toEqual(["VOTABLE"]);
    expect(getToolById("hdf5").formats).toEqual(["HDF5"]);
    expect(getToolById("netcdf").formats).toEqual(["NETCDF3"]);
    expect(getToolById("fits").accept).toBe(".fits,.fit,.fts,.fz,.gz");
    expect(getToolById("geotiff").accept).toBe(".tif,.tiff,.geotiff");
    expect(getToolById("ecsv").accept).toBe(".ecsv");
    expect(getToolById("csv").accept).toBe(".csv,.tsv,.tab,.txt");
    expect(getToolById("parquet").accept).toBe(".parquet,.pq");
    expect(getToolById("votable").accept).toBe(".vot,.votable,.xml");
    expect(getToolById("hdf5").accept).toBe(".h5,.hdf5,.he5");
    expect(getToolById("netcdf").accept).toBe(".nc,.nc4");
    expect(() => getToolById("nope" as ToolId)).toThrow(/Unknown tool/);
  });

  it("keeps every sample URL, MIME type, and extension well-formed", () => {
    const seenIds = new Set<string>();
    const seenFiles = new Set<string>();
    const sampleCounts: Record<ToolId, number> = {
      fits: 2,
      geotiff: 1,
      ecsv: 1,
      csv: 1,
      parquet: 1,
      votable: 1,
      hdf5: 1,
      netcdf: 1,
    };
    for (const tool of TOOLS) {
      const extensions = tool.accept.split(",");
      expect(tool.samples).toHaveLength(sampleCounts[tool.id]);
      expect(tool.samples.some((sample) => sample.fileName === tool.sample)).toBe(true);
      for (const sample of tool.samples) {
        expect(sample.id).not.toBe("");
        expect(seenIds.has(sample.id)).toBe(false);
        seenIds.add(sample.id);
        expect(sample.label.length).toBeGreaterThan(0);
        expect(sample.subtitle.length).toBeGreaterThan(0);
        expect(Number.isInteger(sample.sizeBytes) && sample.sizeBytes > 0).toBe(true);
        expect(sample.mimeType).toMatch(/^[a-z]+\/[a-z0-9.+-]+$/);
        expect(sample.url).toBe(`./samples/${sample.fileName}`);
        expect(sample.url).not.toMatch(/^(?:[a-z]+:|\/|\.\.)/i);
        expect(seenFiles.has(sample.fileName)).toBe(false);
        seenFiles.add(sample.fileName);
        const dot = sample.fileName.lastIndexOf(".");
        expect(dot).toBeGreaterThan(0);
        const ext = sample.fileName.slice(dot).toLowerCase();
        expect(extensions).toContain(ext);
      }
    }
    expect(getToolById("fits").samples.map((s) => s.fileName)).toEqual([
      "starfield_wcs.fits",
      "kepler_lightcurve.fits",
    ]);
    expect(getToolById("ecsv").samples.map((s) => s.url)).toEqual([
      "./samples/asteroid_taxonomy.ecsv",
    ]);
    expect(getToolById("csv").samples.map((s) => s.url)).toEqual([
      "./samples/gaia_catalog.csv",
    ]);
    expect(getToolById("parquet").samples.map((s) => s.fileName)).toEqual([
      "gaia_nearby.parquet",
    ]);
    expect(getToolById("votable").samples.map((s) => s.fileName)).toEqual([
      "vizier_clusters.vot",
    ]);
    expect(getToolById("geotiff").samples.map((s) => s.fileName)).toEqual(["crater_dem.tif"]);
    expect(getToolById("hdf5").samples.map((s) => s.fileName)).toEqual(["solar_cube.h5"]);
    expect(getToolById("netcdf").samples.map((s) => s.fileName)).toEqual(["classic.nc"]);
    expect(getToolById("fits").sample).toBe("starfield_wcs.fits");
    expect(getToolById("fits").sampleLabel).toBe("Star field");
    expect(getToolById("geotiff").sampleLabel).toBe("Crater DEM");
    expect(getToolById("ecsv").sampleLabel).toBe("Asteroid taxonomy");
    expect(getToolById("csv").sampleLabel).toBe("Gaia catalog");
    expect(getToolById("parquet").sampleLabel).toBe("Gaia nearby stars");
    expect(getToolById("votable").sampleLabel).toBe("VizieR clusters");
    expect(getToolById("hdf5").sampleLabel).toBe("Solar active region");
    expect(getToolById("netcdf").sampleLabel).toBe("Climate series");
  });

  it("derives the universal accept filter from all live tools", () => {
    expect(ALL_ACCEPTED_EXTENSIONS).toBe(
      ".fits,.fit,.fts,.fz,.gz,.tif,.tiff,.geotiff,.ecsv,.csv,.tsv,.tab,.txt,.parquet,.pq,.vot,.votable,.xml,.h5,.hdf5,.he5,.nc,.nc4",
    );
    const parts = ALL_ACCEPTED_EXTENSIONS.split(",");
    expect(new Set(parts).size).toBe(parts.length);
    for (const tool of TOOLS) {
      for (const ext of tool.accept.split(",")) expect(parts).toContain(ext);
    }
  });

  it("retires the planned-formats strip now that all eight instruments are live", () => {
    expect(UPCOMING_FORMATS).toEqual([]);
  });
});
