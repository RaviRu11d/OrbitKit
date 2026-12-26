import { describe, expect, it } from "vitest";
import {
  ALL_ACCEPTED_EXTENSIONS,
  TOOLS,
  UPCOMING_FORMATS,
  getToolById,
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
    expect(parseHashRoute("#/tables")).toEqual({ kind: "tool", toolId: "tables" });
    expect(parseHashRoute("#/fits/")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute(" #/TABLES ")).toEqual({ kind: "tool", toolId: "tables" });
  });

  it("ignores query parameters such as view-state theme overrides", () => {
    expect(parseHashRoute("#/fits?theme=light")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/fits/?theme=dark")).toEqual({ kind: "tool", toolId: "fits" });
    expect(parseHashRoute("#/tables?x=1")).toEqual({ kind: "tool", toolId: "tables" });
    expect(parseHashRoute("#/tables?theme=light&x=1")).toEqual({
      kind: "tool",
      toolId: "tables",
    });
    expect(parseHashRoute("#/?theme=light")).toEqual({ kind: "dashboard" });
    expect(parseHashRoute("#/fits?")).toEqual({ kind: "tool", toolId: "fits" });
  });
});

describe("format-to-tool mapping", () => {
  it("routes each detected format to the matching live tool", () => {
    const cases: Array<[ToolFormat, ToolId | null]> = [
      ["FITS", "fits"],
      ["ECSV", "tables"],
      ["CSV", "tables"],
      ["TSV", "tables"],
      ["PARQUET", "tables"],
      ["UNKNOWN", null],
      ["HDF5", null],
      ["NETCDF3", null],
      ["GEOTIFF", null],
      ["VOTABLE", "tables"],
      ["GZIP", null],
    ];
    for (const [format, expected] of cases) {
      expect(getToolForFormat(format)?.id ?? null, format).toBe(expected);
    }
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
  it("defines the two live tools with stable titles, routes, and filters", () => {
    expect(TOOLS.map((tool) => tool.id)).toEqual(["fits", "tables"]);
    for (const tool of TOOLS) {
      expect(tool.route).toBe(`#/${tool.id}`);
      expect(parseHashRoute(tool.route)).toEqual({ kind: "tool", toolId: tool.id });
      expect(tool.title.length).toBeGreaterThan(0);
      expect(tool.tagline.length).toBeGreaterThan(0);
      expect(tool.badges.length).toBeGreaterThan(0);
      const extensions = tool.accept.split(",");
      expect(extensions.length).toBeGreaterThan(1);
      for (const ext of extensions) expect(ext).toMatch(/^\.[a-z0-9]+$/);
      expect(getToolById(tool.id)).toBe(tool);
    }
    expect(getToolById("fits").title).toBe("FITS Inspector");
    expect(getToolById("tables").title).toBe("CSV / ECSV Explorer");
    expect(getToolById("fits").formats).toEqual(["FITS"]);
    expect(getToolById("tables").formats).toEqual([
      "ECSV",
      "CSV",
      "TSV",
      "PARQUET",
      "VOTABLE",
    ]);
    expect(getToolById("fits").accept).toBe(".fits,.fit,.fts,.fz,.gz");
    expect(getToolById("tables").accept).toBe(
      ".ecsv,.csv,.tsv,.tab,.txt,.parquet,.pq,.vot,.votable,.xml",
    );
    expect(() => getToolById("nope" as ToolId)).toThrow(/Unknown tool/);
  });

  it("keeps every sample URL, MIME type, and extension well-formed", () => {
    const seenIds = new Set<string>();
    const seenFiles = new Set<string>();
    for (const tool of TOOLS) {
      const extensions = tool.accept.split(",");
      expect(tool.samples).toHaveLength(2);
      for (const sample of tool.samples) {
        expect(sample.id).not.toBe("");
        expect(seenIds.has(sample.id)).toBe(false);
        seenIds.add(sample.id);
        expect(sample.label.length).toBeGreaterThan(0);
        expect(sample.subtitle.length).toBeGreaterThan(0);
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
    expect(getToolById("tables").samples.map((s) => s.url)).toEqual([
      "./samples/asteroid_taxonomy.ecsv",
      "./samples/gaia_catalog.csv",
    ]);
  });

  it("derives the universal accept filter from all live tools", () => {
    expect(ALL_ACCEPTED_EXTENSIONS).toBe(
      ".fits,.fit,.fts,.fz,.gz,.ecsv,.csv,.tsv,.tab,.txt,.parquet,.pq,.vot,.votable,.xml",
    );
    const parts = ALL_ACCEPTED_EXTENSIONS.split(",");
    expect(new Set(parts).size).toBe(parts.length);
    for (const tool of TOOLS) {
      for (const ext of tool.accept.split(",")) expect(parts).toContain(ext);
    }
  });

  it("lists roadmap formats only as a separate muted strip", () => {
    expect(UPCOMING_FORMATS).toEqual([
      "Parquet", "VOTable", "GeoTIFF", "HDF5 / NetCDF",
    ]);
  });
});
