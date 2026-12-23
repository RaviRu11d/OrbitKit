import { describe, expect, it } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseCsvBlob, readCsvNumericColumn, readCsvRows } from "../src/parsers/csvParser";
import { scanHdus } from "../src/parsers/fitsHdus";
import { summarizeFits } from "../src/parsers/fitsParser";
import { readPreview } from "../src/parsers/fitsPreview";
import {
  parseFitsTableSchema,
  readFitsNumericColumn,
  readFitsTableRows,
} from "../src/parsers/fitsTable";
import { parseWcs, pixelToSky } from "../src/utils/wcs";

const SAMPLE_NAMES = [
  "starfield_wcs.fits",
  "kepler_lightcurve.fits",
  "gaia_catalog.csv",
] as const;

function samplePath(name: string): string {
  return fileURLToPath(new URL(`../public/samples/${name}`, import.meta.url));
}

function sampleBlob(name: string): Blob {
  return new Blob([readFileSync(samplePath(name))]);
}

describe("bundled sample datasets", () => {
  it("stays within the offline cache budget", () => {
    const total = SAMPLE_NAMES.reduce((sum, name) => sum + statSync(samplePath(name)).size, 0);
    expect(total).toBeLessThanOrEqual(80 * 1024);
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
