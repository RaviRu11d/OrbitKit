import { describe, expect, it } from "vitest";
import { routeFile, sniffFormat } from "../src/core/fileRouter";

const enc = new TextEncoder();

/** Concatenate byte sources into one Uint8Array. */
function bytes(...parts: Array<ArrayLike<number>>): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const ascii = (s: string): Uint8Array => enc.encode(s);

/** Deterministic pseudo-random bytes (LCG), masked to 0x7f so they can never
 *  accidentally look like a magic-byte prefix. */
function randomBytes(count: number, seed = 42): Uint8Array {
  const out = new Uint8Array(count);
  let state = seed >>> 0;
  for (let i = 0; i < count; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out[i] = (state >>> 16) & 0x7f;
  }
  return out;
}

describe("sniffFormat", () => {
  it("returns UNKNOWN for empty input", () => {
    const r = sniffFormat(new Uint8Array(0), "mystery.bin");
    expect(r.format).toBe("UNKNOWN");
    expect(r.reason.length).toBeGreaterThan(0);
  });
  it("detects FITS via 'SIMPLE  ='", () => {
    const head = ascii("SIMPLE  =                    T / standard FITS card");
    expect(sniffFormat(head, "image.fits").format).toBe("FITS");
  });
  it("keeps FITS magic ahead of a misleading .csv extension", () => {
    const head = ascii("SIMPLE  =                    T / misnamed table");
    expect(sniffFormat(head, "table.csv").format).toBe("FITS");
  });
  it("detects HDF5 via full \\x89HDF\\r\\n\\x1a\\n magic (covers NetCDF-4)", () => {
    const magic = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
    const r = sniffFormat(bytes(magic, [1, 2, 3, 4]), "data.h5");
    expect(r.format).toBe("HDF5");
    expect(r.reason).toContain("\\x89HDF\\r\\n\\x1a\\n");
  });
  it("requires all 8 HDF5 magic bytes before magic detection", () => {
    const partial = bytes([0x89, 0x48, 0x44, 0x46], [0x00]);
    expect(sniffFormat(partial, "partial.bin").format).toBe("UNKNOWN");
    const fallback = sniffFormat(partial, "partial.h5");
    expect(fallback.format).toBe("HDF5");
    expect(fallback.reason).toContain("do not start with the full");
  });
  it("detects NETCDF3 via CDF\\x01 and CDF\\x02", () => {
    for (const versionByte of [0x01, 0x02]) {
      const head = bytes([0x43, 0x44, 0x46], [versionByte], ascii(" rest of header"));
      expect(sniffFormat(head, "old.nc").format).toBe("NETCDF3");
    }
    // "CDF" followed by anything else is not NetCDF-3 magic.
    expect(sniffFormat(bytes([0x43, 0x44, 0x46], [0x00]), "x.bin").format).toBe("UNKNOWN");
  });
  it("falls back by extension when HDF5/NetCDF magic is missing", () => {
    const text = ascii("not really hdf5");
    for (const name of ["data.h5", "DATA.HDF5", "data.he5", "data.nc4"]) {
      const r = sniffFormat(text, name);
      expect(r.format, name).toBe("HDF5");
      expect(r.reason).toContain("do not start with the full");
    }
    const nc = sniffFormat(text, "data.nc");
    expect(nc.format).toBe("NETCDF3");
    expect(nc.reason).toContain("CDF\\x01/CDF\\x02");
    const magic = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
    expect(sniffFormat(bytes(magic, [0]), "netcdf4.nc").format).toBe("HDF5");
  });
  it("detects GEOTIFF classic and BigTIFF signatures", () => {
    const magics = [
      [0x49, 0x49, 0x2a, 0x00], // II*\0  (little endian)
      [0x4d, 0x4d, 0x00, 0x2a], // MM\0*  (big endian)
      [0x49, 0x49, 0x2b, 0x00], // II+\0  (BigTIFF LE)
      [0x4d, 0x4d, 0x00, 0x2b], // MM\0+  (BigTIFF BE)
    ];
    for (const magic of magics) {
      const head = bytes(magic, [0x2a, 0x00, 0x00, 0x00]);
      expect(sniffFormat(head, "raster.tiff").format).toBe("GEOTIFF");
    }
  });
  it("falls back to GEOTIFF for .tif/.tiff/.geotiff names without TIFF magic", () => {
    for (const name of ["raster.tif", "RASTER.TIFF", "dem.geotiff", "x.GeoTiff"]) {
      const r = sniffFormat(ascii("not a tiff at all"), name);
      expect(r.format).toBe("GEOTIFF");
      expect(r.reason).toContain(".tif/.tiff/.geotiff");
      expect(r.reason).toContain("do not start with TIFF/BigTIFF magic");
    }
  });
  it("keeps earlier magic ahead of a misleading .tif extension", () => {
    expect(sniffFormat(ascii("SIMPLE  =                    T"), "x.tif").format).toBe("FITS");
    expect(sniffFormat(bytes([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a], [0]), "x.tif").format).toBe("HDF5");
    expect(sniffFormat(bytes([0x1f, 0x8b, 0x08, 0x00]), "x.tif").format).toBe("UNKNOWN");
  });
  it("routes gzip-magic .fits.gz/.fit.gz/.fts.gz/.fz.gz as gzip FITS", () => {
    const head = bytes([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for (const name of [
      "table.fits.gz",
      "TABLE.FIT.GZ",
      "image.fts.gz",
      "cube.fz.gz",
    ]) {
      const r = sniffFormat(head, name);
      expect(r.format).toBe("FITS");
      expect(r.compression).toBe("gzip");
      expect(r.reason).toContain(".fits.gz");
    }
  });
  it("routes .fz tile-compressed FITS via SIMPLE magic as uncompressed FITS", () => {
    const head = ascii("SIMPLE  =                    T / tile-compressed FITS");
    const r = sniffFormat(head, "image.fits.fz");
    expect(r.format).toBe("FITS");
    expect(r.compression).toBeUndefined();
    expect(sniffFormat(head, "image.fz").format).toBe("FITS");
  });
  it("rejects gzip-magic files without a FITS-gz extension honestly", () => {
    const head = bytes([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
    for (const name of ["data.gz", "archive.tar.gz", "table.csv.gz"]) {
      const r = sniffFormat(head, name);
      expect(r.format).toBe("UNKNOWN");
      expect(r.compression).toBeUndefined();
      // Must not start with "gzip:" so main.ts does not show the stale
      // "Gzipped FITS is not supported yet." message.
      expect(r.reason.startsWith("gzip:")).toBe(false);
      expect(r.reason).toContain(".fits.gz/.fit.gz/.fts.gz/.fz.gz");
    }
  });
  it("detects ECSV by magic even with BOM/CRLF and any extension", () => {
    const head = bytes(
      [0xef, 0xbb, 0xbf],
      ascii("# %ECSV 1.0\r\n# datatype:\r\n# - {name: a, datatype: int64}\r\na\r\n1\r\n"),
    );
    for (const name of ["table.ecsv", "table.csv", "table.txt", "notes.dat"]) {
      const result = sniffFormat(head, name);
      expect(result.format).toBe("ECSV");
      expect(result.reason).toContain("1.0");
    }
    const noSpace = ascii("#%ECSV 1.1\n# datatype: []\na\n1\n");
    expect(sniffFormat(noSpace, "table.csv").format).toBe("ECSV");
  });
  it("falls back to ECSV for .ecsv names when the magic header is missing", () => {
    const missing = sniffFormat(ascii("a,b\n1,2\n"), "table.ecsv");
    expect(missing.format).toBe("ECSV");
    expect(missing.reason).toContain("# %ECSV <version>");
    expect(missing.reason).toContain("missing header");

    const malformed = sniffFormat(
      ascii("# %ECSV one\n# datatype: []\na\n1\n"),
      "TABLE.ECSV",
    );
    expect(malformed.format).toBe("ECSV");
    expect(malformed.reason).toContain("missing header");

    // A versionless marker is not the ECSV magic; .csv falls back to CSV.
    expect(
      sniffFormat(ascii("# %ECSV\n# datatype: []\na\n1\n"), "table.csv").format,
    ).toBe("CSV");
  });
  it("keeps FITS and gzip magic ahead of ECSV", () => {
    const fits = ascii("SIMPLE  =                    T / misnamed as ECSV");
    expect(sniffFormat(fits, "table.ecsv").format).toBe("FITS");
    const gzip = bytes([0x1f, 0x8b, 0x08, 0x00], ascii("# %ECSV 1.0\n"));
    expect(sniffFormat(gzip, "table.ecsv").format).toBe("UNKNOWN");
    expect(sniffFormat(gzip, "table.fits.gz").format).toBe("FITS");
  });
  it("does not treat '# something else' as ECSV", () => {
    const head = ascii("# just a comment\n1,2,3\n");
    // Not ECSV (the '# ' prefix alone is not the '# %ECSV' marker). The .txt
    // extension tiebreaker then classifies the text head as CSV.
    expect(sniffFormat(head, "notes.txt").format).toBe("CSV");
  });
  it("detects a <VOTABLE> root, case-insensitive, after an XML preamble", () => {
    const withDecl = ascii(
      '<?xml version="1.0"?>\n<!-- note -->\n<VOTABLE version="1.1"></VOTABLE>',
    );
    expect(sniffFormat(withDecl, "q.xml").format).toBe("VOTABLE");

    const lowercase = ascii("<votable>...</votable>");
    expect(sniffFormat(lowercase, "q.xml").format).toBe("VOTABLE");
  });
  it("detects VOTABLE behind a UTF-8 BOM and leading whitespace", () => {
    const bom = bytes([0xef, 0xbb, 0xbf], ascii('\n  <VOTABLE version="1.1"/>'));
    expect(sniffFormat(bom, "q.xml").format).toBe("VOTABLE");
  });
  it("skips DOCTYPE declarations with and without an internal subset", () => {
    const plain = ascii('<!DOCTYPE VOTABLE>\n<VOTABLE/>');
    expect(sniffFormat(plain, "q.xml").format).toBe("VOTABLE");
    const subset = ascii(
      '<!DOCTYPE VOTABLE [<!ENTITY x "y">]>\n<VOTABLE/>',
    );
    expect(sniffFormat(subset, "q.xml").format).toBe("VOTABLE");
  });
  it("detects a namespace-prefixed root such as <v:VOTABLE>", () => {
    const prefixed = ascii('<v:VOTABLE xmlns:v="ivo://votable"><v:RESOURCE/></v:VOTABLE>');
    expect(sniffFormat(prefixed, "q.xml").format).toBe("VOTABLE");
  });
  it("rejects documents that only mention VOTABLE in a comment or PI", () => {
    const commentOnly = ascii("<!-- VOTABLE -->\n<catalog><star/></catalog>");
    expect(sniffFormat(commentOnly, "q.xml").format).toBe("UNKNOWN");
    const piOnly = ascii("<?xml-stylesheet href='votable.xsl'?>\n<catalog/>");
    expect(sniffFormat(piOnly, "q.xml").format).toBe("UNKNOWN");
  });
  it("rejects a VOTABLE mention in a nested tag", () => {
    const nested = ascii('<catalog><VOTABLE/></catalog>');
    expect(sniffFormat(nested, "q.xml").format).toBe("UNKNOWN");
  });
  it("falls back to the .vot/.votable extension when the head is not VOTable", () => {
    for (const name of ["table.vot", "table.VOTABLE"]) {
      const r = sniffFormat(ascii("not xml at all"), name);
      expect(r.format).toBe("VOTABLE");
      expect(r.reason).toContain("does not start with a <VOTABLE> root");
    }
  });
  it("detects CSV/TSV/TAB/TXT by extension when head is text", () => {
    const text = ascii("a,b,c\n1,2,3\n4,5,6\n");
    expect(sniffFormat(text, "data.csv").format).toBe("CSV");
    expect(sniffFormat(text, "data.tsv").format).toBe("CSV");
    expect(sniffFormat(text, "data.tab").format).toBe("CSV");
    expect(sniffFormat(text, "data.txt").format).toBe("CSV");
  });
  it("does not treat binary as CSV even with a .csv name", () => {
    const binary = bytes(ascii("a,b"), [0x00], ascii("c"));
    expect(sniffFormat(binary, "data.csv").format).toBe("UNKNOWN");
  });
  it("returns UNKNOWN for random bytes", () => {
    const r = sniffFormat(randomBytes(256), "blob.dat");
    expect(r.format).toBe("UNKNOWN");
    expect(r.reason.length).toBeGreaterThan(0);
  });
  it("returns UNKNOWN for a .xml file that is not VOTable", () => {
    const xml = ascii(
      '<?xml version="1.0" encoding="UTF-8"?>\n<catalog><star id="1"/></catalog>',
    );
    expect(sniffFormat(xml, "catalog.xml").format).toBe("UNKNOWN");
  });
});

describe("Parquet routing", () => {
  it("detects PAR1 magic ahead of misleading extensions and confirms the footer", () => {
    const head = bytes(ascii("PAR1"), new Uint8Array(8), ascii("PAR1"));
    const withTail = sniffFormat(head, "table.csv", ascii("PAR1"));
    expect(withTail.format).toBe("PARQUET");
    expect(withTail.reason).toContain('trailing 4 bytes end with "PAR1"');
    expect(sniffFormat(head, "table.csv").format).toBe("PARQUET");
    expect(sniffFormat(head, "table.csv").reason).toContain("header magic");
  });
  it("flags a PAR1 head with a non-PAR1 footer as truncated", () => {
    const head = bytes(ascii("PAR1"), new Uint8Array(8), [0x00, 0x01, 0x02, 0x03]);
    const r = sniffFormat(head, "broken.parquet", [0x00, 0x01, 0x02, 0x03]);
    expect(r.format).toBe("PARQUET");
    expect(r.reason).toContain("truncated or corrupt Parquet footer");
  });
  it("falls back to PARQUET for .parquet/.pq names without PAR1 bytes", () => {
    for (const name of ["data.parquet", "DATA.PQ"]) {
      const r = sniffFormat(ascii("not really parquet"), name);
      expect(r.format).toBe("PARQUET");
      expect(r.reason).toContain('do not start with "PAR1"');
    }
  });
  it("keeps earlier binary magic ahead of a .parquet extension", () => {
    expect(sniffFormat(ascii("SIMPLE  =                    T"), "x.parquet").format).toBe("FITS");
    expect(sniffFormat(bytes([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a], [0]), "x.parquet").format).toBe("HDF5");
    expect(sniffFormat(bytes([0x1f, 0x8b, 0x08, 0x00]), "x.parquet").format).toBe("UNKNOWN");
  });
  it("routeFile reads only the trailing 4 bytes for PAR1 files", async () => {
    const good = new File([bytes(ascii("PAR1"), new Uint8Array(8), ascii("PAR1"))], "x.pq");
    const goodRoute = await routeFile(good);
    expect(goodRoute.format).toBe("PARQUET");
    expect(goodRoute.reason).toContain('trailing 4 bytes end with "PAR1"');
    const truncated = new File(
      [bytes(ascii("PAR1"), new Uint8Array(8), [1, 2, 3, 4])],
      "x.parquet",
    );
    const truncatedRoute = await routeFile(truncated);
    expect(truncatedRoute.format).toBe("PARQUET");
    expect(truncatedRoute.reason).toContain("truncated or corrupt Parquet footer");
    const csv = await routeFile(new File([ascii("a,b\n1,2\n")], "table.csv"));
    expect(csv.format).toBe("CSV");
  });
});