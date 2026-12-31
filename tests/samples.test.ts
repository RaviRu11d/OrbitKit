import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { routeFile } from "../src/core/fileRouter";
import { getToolForFormat, type ToolFormat } from "../src/core/toolRegistry";
import { parseCsvBlob, readCsvNumericColumn, readCsvRows } from "../src/parsers/csvParser";
import { parseEcsvBlob, readEcsvNumericColumn, readEcsvRows } from "../src/parsers/ecsvParser";
import { scanHdus } from "../src/parsers/fitsHdus";
import { summarizeFits } from "../src/parsers/fitsParser";
import { readPreview } from "../src/parsers/fitsPreview";
import { parseFitsTableSchema, readFitsNumericColumn, readFitsTableRows } from "../src/parsers/fitsTable";
import { parseParquetBlob, readParquetNumericColumn, readParquetRows } from "../src/parsers/parquetParser";
import { parseVotableBlob, readVotableNumericColumn } from "../src/parsers/votableParser";
import { parseWcs, pixelToSky } from "../src/utils/wcs";

const SAMPLE_NAMES = ["starfield_wcs.fits", "kepler_lightcurve.fits", "gaia_catalog.csv",
  "asteroid_taxonomy.ecsv", "gaia_nearby.parquet", "vizier_clusters.vot",
  "crater_dem.tif", "solar_cube.h5", "classic.nc"] as const;

const samplePath = (name: string): string => fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
const sampleBlob = (name: string): Blob => new Blob([readFileSync(samplePath(name))]);

describe("bundled sample datasets", () => {
  it("stays within the offline cache budget", () => {
    const total = SAMPLE_NAMES.reduce((sum, name) => sum + statSync(samplePath(name)).size, 0);
    expect(total).toBeLessThanOrEqual(100 * 1024);
    for (const name of ["gaia_nearby.parquet", "vizier_clusters.vot", "crater_dem.tif", "solar_cube.h5", "classic.nc"]) expect(statSync(samplePath(name)).size, name).toBeLessThanOrEqual(15 * 1024);
  });

  it("routes all nine samples cleanly to their live tools", async () => {
    const expected: Record<(typeof SAMPLE_NAMES)[number], [string, string]> = {
      "starfield_wcs.fits": ["FITS", "fits"], "kepler_lightcurve.fits": ["FITS", "fits"], "gaia_catalog.csv": ["CSV", "csv"],
      "asteroid_taxonomy.ecsv": ["ECSV", "ecsv"], "gaia_nearby.parquet": ["PARQUET", "parquet"], "vizier_clusters.vot": ["VOTABLE", "votable"],
      "crater_dem.tif": ["GEOTIFF", "geotiff"], "solar_cube.h5": ["HDF5", "hdf5"], "classic.nc": ["NETCDF3", "netcdf"],
    };
    for (const name of SAMPLE_NAMES) {
      const file = new File([new Uint8Array(readFileSync(samplePath(name)))], name);
      const route = await routeFile(file);
      const [format, toolId] = expected[name];
      expect(route.format, name).toBe(format);
      expect(getToolForFormat(route.format as ToolFormat)?.id, name).toBe(toolId);
    }
  });

  it("parses the Parquet sample with unsafe 19-digit source_id strings", async () => {
    const bytes = new Uint8Array(readFileSync(samplePath("gaia_nearby.parquet")));
    expect(bytes.length).toBeLessThanOrEqual(15 * 1024);
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("PAR1");
    const table = await parseParquetBlob(new Blob([bytes]));
    expect(table.metadata).toMatchObject({
      format: "PARQUET", rowCount: 30, columnCount: 6, rowGroupCount: 1, codecs: ["SNAPPY"],
    });
    const kv = Object.fromEntries(table.metadata.keyValueMeta.map((e) => [e.key, e.value]));
    expect(kv).toMatchObject({ project: "OrbitKit", catalog: "Gaia DR3 nearby stars (synthetic subset)" });
    expect(kv.description).toContain("19-digit source_id");
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["source_id", "string", false], ["ra", "number", true], ["dec", "number", true],
      ["parallax", "number", true], ["phot_g_mean_mag", "number", true], ["bp_rp", "number", true],
    ]);
    const rows = (await readParquetRows(table, 0, 30)).rows;
    expect(rows).toHaveLength(30);
    expect(rows.every((r) => typeof r[0] === "string" && /^\d{19}$/.test(r[0]) &&
      BigInt(r[0]) > BigInt(Number.MAX_SAFE_INTEGER))).toBe(true);
    expect(rows[0][0]).toBe("5853498713190525696");
    expect(rows.filter((r) => r[3] === null)).toHaveLength(4);
    const parallax = Array.from(await readParquetNumericColumn(table, 3));
    expect(parallax.filter(Number.isNaN)).toHaveLength(4);
    expect(Array.from(await readParquetNumericColumn(table, 1)).every(Number.isFinite)).toBe(true);
    await expect(readParquetNumericColumn(table, 0)).rejects.toThrow(/not numeric/);
  });

  it("parses the VOTable sample with two named tables and rich metadata", async () => {
    const raw = readFileSync(samplePath("vizier_clusters.vot"), "utf8");
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThanOrEqual(15 * 1024);
    expect(raw).toContain('<VOTABLE version="1.4"');
    const parsed = await parseVotableBlob(sampleBlob("vizier_clusters.vot"));
    expect(parsed.version).toBe("1.4");
    expect(parsed.tables.map((t) => t.summary.name)).toEqual(["clusters", "members"]);
    const [clusters, members] = parsed.tables;
    expect(clusters.summary).toMatchObject({
      encoding: "TABLEDATA", rowCount: 10, columnCount: 7, resource: "VizieR Cluster Sample",
    });
    expect(members.summary).toMatchObject({ encoding: "TABLEDATA", rowCount: 12, columnCount: 9 });
    expect(clusters.summary.params.map((p) => p.name)).toEqual(["release", "epoch"]);
    expect(clusters.summary.infos.map((i) => i.name)).toEqual(["QUERY_STATUS", "SAMPLE_ORIGIN"]);
    expect(clusters.summary.coosys[0]).toMatchObject({ id: "ICRS", system: "ICRS", equinox: "J2000" });
    const ra = clusters.summary.fields.find((field) => field.name === "ra");
    expect(ra).toMatchObject({ datatype: "double", unit: "deg", ucd: "pos.eq.ra;meta.main" });
    expect(clusters.summary.fields.every((field) => field.description !== "")).toBe(true);
    expect(clusters.schema.columns.filter((c) => c.plottable).map((c) => c.name))
      .toEqual(["ra", "dec", "parallax", "phot_g_mean_mag", "bp_rp", "members"]);
    const first = clusters.getRows(0, 1).rows[0];
    expect([first[0], first[1], first[6]]).toEqual(["NGC 104", 6.02375, 18]);
    expect(Array.from(readVotableNumericColumn(clusters, 4)).every(Number.isFinite)).toBe(true);
    expect(members.getRows(0, 20).rows).toHaveLength(12);
    const pmra = Array.from(readVotableNumericColumn(members, 5));
    expect(pmra.some((value) => value > 0) && pmra.some((value) => value < 0)).toBe(true);
  });

  it("parses the star field image, preview, and WCS", async () => {
    const blob = sampleBlob("starfield_wcs.fits");
    const hdus = await scanHdus(blob);
    expect(hdus).toHaveLength(1);
    expect(hdus[0]).toMatchObject({ kind: "IMAGE", bitpix: -32, axes: [64, 64] });

    const summary = await summarizeFits(blob);
    const keys = summary.hdus[0].cards.map((card) => card.key);
    expect(keys).toEqual(expect.arrayContaining(["BUNIT", "TELESCOP", "EXPTIME", "DATE-OBS"]));
    expect(summary.hdus[0].cards.find((card) => card.key === "BUNIT")?.value).toBe("ADU");

    const preview = await readPreview(blob, hdus[0], 1024);
    expect(preview).toMatchObject({ width: 64, height: 64, srcWidth: 64, srcHeight: 64, step: 1 });
    expect(Number.isFinite(preview.min)).toBe(true);
    expect(preview.max - preview.min).toBeGreaterThan(500);

    const parsed = parseWcs(hdus[0].cards);
    expect(parsed.status).toBe("ok");
    if (parsed.status !== "ok") return;
    expect(parsed.wcs.projection).toBe("TAN");
    expect(parsed.wcs.coordSystem).toBe("equatorial");
    const sky = pixelToSky(parsed.wcs, 0, 0);
    expect(sky).not.toBeNull();
    expect(Number.isFinite(sky?.lon)).toBe(true);
    expect(Number.isFinite(sky?.lat)).toBe(true);
  });

  it("parses the Kepler light-curve table and aperture image", async () => {
    const blob = sampleBlob("kepler_lightcurve.fits");
    const hdus = await scanHdus(blob);
    expect(hdus.map((hdu) => hdu.kind)).toEqual(["IMAGE", "BINTABLE", "IMAGE"]);
    expect(hdus[0].axes).toEqual([]);
    expect(hdus[1].axes).toEqual([24, 150]);
    expect(hdus[2].axes).toEqual([5, 5]);

    const schema = parseFitsTableSchema(hdus[1], hdus[1].cards);
    expect(schema.rowCount).toBe(150);
    expect(schema.columns.map((column) => column.name)).toEqual([
      "TIME", "SAP_FLUX", "PDCSAP_FLUX", "PDCSAP_FLUX_ERR", "QUALITY",
    ]);
    expect(schema.columns.every((column) => column.plottable)).toBe(true);

    const flux = await readFitsNumericColumn(blob, hdus[1], schema, 2);
    const finite = Array.from(flux).filter(Number.isFinite).sort((a, b) => a - b);
    expect(finite).toHaveLength(147);
    expect(Array.from(flux).filter(Number.isNaN)).toHaveLength(3);
    expect(finite[0]).toBeLessThan(finite[Math.floor(finite.length / 2)] * 0.995);

    const gapRow = await readFitsTableRows(blob, hdus[1], schema, 37, 1);
    expect(gapRow.rows[0][2]).toBeNull();
    expect(gapRow.rows[0][4]).toBe(128);

    const aperture = await readPreview(blob, hdus[2], 1024);
    expect(aperture).toMatchObject({ width: 5, height: 5, min: 0, max: 1 });
  });

  it("parses the Gaia catalog, keeping unsafe 18-digit IDs as strings", async () => {
    const raw = readFileSync(samplePath("gaia_catalog.csv"), "utf8");
    const dataLines = raw.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
    expect(dataLines).toHaveLength(26); // header + 25 rows
    for (const line of dataLines.slice(1)) {
      expect(line).toMatch(/^\d{18},/);
    }

    const blob = sampleBlob("gaia_catalog.csv");
    const table = await parseCsvBlob(blob, "gaia_catalog.csv");
    expect(table.metadata).toEqual({
      delimiter: ",",
      rowCount: 25,
      columnCount: 9,
      commentLines: 3,
      hasHeader: true,
    });
    expect(table.headers).toEqual([
      "source_id", "ra", "dec", "parallax", "pmra", "pmdec",
      "phot_g_mean_mag", "bp_rp", "radial_velocity",
    ]);

    const idColumn = table.schema.columns.find((column) => column.name === "source_id");
    expect(idColumn).toMatchObject({ kind: "string", plottable: false });
    const firstRow = readCsvRows(table, 0, 25).rows[0];
    expect(firstRow[0]).toBe("521234567890123456");
    expect(firstRow[1]).toBeTypeOf("number");

    const rvIndex = table.schema.columns.findIndex((column) => column.name === "radial_velocity");
    const rv = readCsvNumericColumn(table, rvIndex);
    expect(Array.from(rv).filter(Number.isFinite)).toHaveLength(19);
    expect(Array.from(rv).filter(Number.isNaN)).toHaveLength(6);
  });

  it("bundles a compact ECSV asteroid taxonomy sample", async () => {
    const bytes = statSync(samplePath("asteroid_taxonomy.ecsv")).size;
    expect(bytes).toBeLessThanOrEqual(6 * 1024);

    const raw = readFileSync(samplePath("asteroid_taxonomy.ecsv"), "utf8");
    expect(raw.startsWith("# %ECSV 1.0")).toBe(true);
    expect(raw).toContain("meta: !!omap");
    expect(raw).toContain("delimiter: ' '");

    const table = await parseEcsvBlob(sampleBlob("asteroid_taxonomy.ecsv"));
    expect(table.metadata).toMatchObject({
      ecsvVersion: "1.0",
      delimiter: " ",
      rowCount: 25,
      columnCount: 8,
      schema: "astropy-2.0",
    });
    expect(table.headers).toEqual([
      "designation", "tax_class", "a_au", "ecc", "inc_deg", "albedo", "diameter_km", "mpc_id",
    ]);
    expect(table.schema.columns.map((column) => [
      column.name, column.kind, column.plottable, column.unit,
    ])).toEqual([
      ["designation", "string", false, ""],
      ["tax_class", "string", false, ""],
      ["a_au", "number", true, "AU"],
      ["ecc", "number", true, ""],
      ["inc_deg", "number", true, "deg"],
      ["albedo", "number", true, ""],
      ["diameter_km", "number", true, "km"],
      ["mpc_id", "number", true, ""],
    ]);

    const metaKeys = table.metadata.tableMeta.map((entry) => entry.key);
    expect(metaKeys).toEqual(["survey", "source", "notes"]);
    expect(table.metadata.tableMeta.every((entry) => entry.value !== "")).toBe(true);
    expect(table.metadata.columnSpecs.every((spec) => spec.description !== "")).toBe(true);
    expect(table.metadata.columnSpecs.find((spec) => spec.name === "a_au")?.unit).toBe("AU");
    expect(table.metadata.columnSpecs.find((spec) => spec.name === "inc_deg")?.unit).toBe("deg");
    expect(table.metadata.columnSpecs.find((spec) => spec.name === "diameter_km")?.unit).toBe("km");

    // The first two numeric columns drive the default plot: Main Belt a vs e.
    expect(table.schema.columns.filter((column) => column.plottable).map((column) => column.name))
      .toEqual(["a_au", "ecc", "inc_deg", "albedo", "diameter_km", "mpc_id"]);

    const rows = readEcsvRows(table, 0, 25).rows;
    expect(rows).toHaveLength(25);
    expect(rows.every((row) => row.length === 8)).toBe(true);
    expect(rows.filter((row) => row[5] === null)).toHaveLength(4);
    expect(rows.filter((row) => typeof row[5] === "number")).toHaveLength(21);
    expect(rows.map((row) => row[7])).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(rows.every((row) => Number.isSafeInteger(row[7]))).toBe(true);
    expect(rows.every((row) => typeof row[0] === "string" && typeof row[1] === "string")).toBe(true);
    expect(rows.map((row) => row[0])).toContain("Ceres");
    expect(rows.map((row) => row[0])).toContain("Vesta");

    const albedo = Array.from(readEcsvNumericColumn(table, 5));
    expect(albedo.filter(Number.isNaN)).toHaveLength(4);
    expect(albedo.filter((value) => Number.isFinite(value) && value > 0 && value <= 1))
      .toHaveLength(21);
    const semiMajorAxis = Array.from(readEcsvNumericColumn(table, 2));
    expect(semiMajorAxis.every((value) => value >= 2 && value <= 3.5)).toBe(true);
  });

  it("lists every sample extension in the Workbox precache glob patterns", () => {
    const config = readFileSync(
      fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
      "utf8",
    );
    const patterns = /globPatterns:\s*\[([^\]]*)\]/.exec(config);
    expect(patterns).not.toBeNull();
    const brace = /\{([^}]*)\}/.exec(patterns?.[1] ?? "");
    expect(brace).not.toBeNull();
    const extensions = (brace?.[1] ?? "").split(",").map((ext) => ext.trim());
    for (const ext of ["fits", "csv", "ecsv", "parquet", "vot", "tif", "h5", "nc"]) {
      expect(extensions).toContain(ext);
    }
    for (const name of SAMPLE_NAMES) {
      expect(extensions).toContain(name.slice(name.lastIndexOf(".") + 1));
    }
  });
});

describe("Cloudflare Pages headers", () => {
  it("keeps the strict CSP and security headers", () => {
    const headers = readFileSync(
      fileURLToPath(new URL("../public/_headers", import.meta.url)),
      "utf8",
    );
    for (const directive of [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "img-src 'self' blob: data:",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ]) {
      expect(headers).toContain(directive);
    }
    expect(headers).toContain("X-Content-Type-Options: nosniff");
    expect(headers).toContain("Referrer-Policy: no-referrer");
    expect(headers).not.toContain("'unsafe-inline'");
    expect(headers).not.toContain("'unsafe-eval'");
  });
});
