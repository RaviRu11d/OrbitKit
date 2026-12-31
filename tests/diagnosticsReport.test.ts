import { describe, expect, it } from "vitest";
import {
  browserSummary, createDiagnosticSnapshot, extractExtension, formatBugReport,
  formatByteSize, getTroubleshootingHints, redactFileName, type DiagnosticSnapshot,
} from "../src/utils/diagnosticsReport";

const CHROME_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function baseSnapshot(patch: Partial<DiagnosticSnapshot> = {}): DiagnosticSnapshot {
  return {
    extension: ".fits", byteSize: 1024, format: "FITS",
    routerReason: 'head starts with ASCII "SIMPLE  ="', errorMessage: "FITS image data is truncated",
    activeRoute: "#/fits", online: true, browser: "Chrome 126 on Windows", ...patch,
  };
}
const hintsFor = (patch: Partial<DiagnosticSnapshot> = {}): string =>
  getTroubleshootingHints(baseSnapshot(patch)).join(" ");

describe("extension extraction", () => {
  it("returns lowercase compound and simple extensions without paths", () => {
    expect(extractExtension("C:\\Users\\me\\StarField.FITS")).toBe(".fits");
    expect(extractExtension("data.fits.gz")).toBe(".fits.gz");
    expect(extractExtension("data.fits.fz")).toBe(".fits.fz");
    expect(extractExtension("catalog.ECSV")).toBe(".ecsv");
    expect(extractExtension("weird.fz")).toBe(".fz");
    expect(extractExtension("no-extension")).toBe("(none)");
    expect(extractExtension(".hidden")).toBe("(none)");
    expect(extractExtension("trailing.")).toBe("(none)");
  });
});

describe("redaction and zero-data snapshots", () => {
  it("redacts file names with regex-special characters literally", () => {
    const name = "star [1]+(a).fits";
    const text = `could not read "${name}" and STAR [1]+(a).FITS again`;
    expect(redactFileName(text, name)).toBe('could not read "<file>" and <file> again');
    expect(redactFileName("other.name.fits failed", "other.name.fits")).toBe("<file> failed");
    expect(redactFileName("x [1]+ y", "[1]+")).toBe("x <file> y");
    expect(redactFileName("nothing here", "")).toBe("nothing here");
  });

  it("drops raw file names and contents from the diagnostic snapshot", () => {
    const fileName = "secret target (v2)+[x].fits.gz";
    const snapshot = createDiagnosticSnapshot({
      fileName, fileSize: 2048, format: "FITS",
      routerReason: `name "${fileName}" ends in .fits.gz`,
      errorMessage: `Failed to decompress gzip file "${fileName}": checksum mismatch`,
      activeRoute: "#/fits?theme=light", online: false, userAgent: CHROME_UA,
    });
    expect(snapshot).toMatchObject({
      extension: ".fits.gz", byteSize: 2048, browser: "Chrome 126 on Windows", online: false,
    });
    const report = formatBugReport(snapshot);
    expect(report).not.toContain("secret target");
    expect(report).toContain("<file>");
    expect(report).toContain("Extension: .fits.gz");
    expect(report).toContain("Network: offline");
  });

  it("handles missing data and whitespace-only text safely", () => {
    const snapshot = createDiagnosticSnapshot({
      fileName: null, fileSize: Number.NaN, format: "  ",
      routerReason: null, errorMessage: "   ", online: null,
    });
    expect(snapshot).toMatchObject({
      extension: "(none)", byteSize: 0, format: "(none)", online: true, browser: "Unknown browser",
    });
  });

  it("caps very long messages", () => {
    const snapshot = createDiagnosticSnapshot({ fileName: "a.fits", routerReason: "r".repeat(900) });
    expect(snapshot.routerReason.length).toBeLessThanOrEqual(501);
    expect(snapshot.routerReason.endsWith("…")).toBe(true);
  });
});

describe("browser summary", () => {
  it("recognizes common browsers and operating systems", () => {
    expect(browserSummary(CHROME_UA)).toBe("Chrome 126 on Windows");
    expect(browserSummary("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.4 Safari/605.1.15")).toBe("Safari 17 on macOS");
    expect(browserSummary("Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0")).toBe("Firefox 127 on Linux");
    expect(browserSummary("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Edg/126.0")).toBe("Edge 126 on Windows");
    expect(browserSummary("CustomAgent/1.0")).toBe("Unknown browser");
    expect(browserSummary("")).toBe("Unknown browser");
  });
});

describe("troubleshooting hints", () => {
  it("matches the 512 MiB gzip decompression cap", () => {
    const capped = { extension: ".fits.gz", errorMessage: "Gzip file exceeds the 536870912-byte decompressed size limit." };
    expect(hintsFor({ ...capped, byteSize: 600 * 1024 * 1024 })).toMatch(/512 MiB cap/);
    expect(hintsFor(capped)).toMatch(/decompressed in memory/);
  });

  it("matches tile-compressed .fits.fz files and ZIMAGE notices", () => {
    expect(hintsFor({ extension: ".fits.fz", errorMessage: "" })).toMatch(/Tile-compressed FITS/);
    expect(hintsFor({ errorMessage: "Image HDU is tile-compressed (ZIMAGE = T)" })).toMatch(/Tile-compressed FITS/);
  });

  it("matches missing ECSV headers", () => {
    expect(hintsFor({
      extension: ".ecsv", format: "ECSV",
      routerReason: "file name ends in .ecsv but first line does not declare # %ECSV",
      errorMessage: 'Not an ECSV file: the first line must start with "# %ECSV <version>"',
    })).toMatch(/# %ECSV 1\.0/);
  });

  it("gives GeoTIFF codec advice without calling the file corrupt", () => {
    for (const codec of ["LERC", "ZSTD", "WebP", "JPEG (old-style)"]) {
      const hints = hintsFor({
        extension: ".tif", format: "GEOTIFF",
        errorMessage: `Compression "${codec}" is not supported by the built-in TIFF decoder.`,
      });
      expect(hints, codec).toMatch(/LERC, Zstandard, WebP, or old-style JPEG/);
      expect(hints, codec).toMatch(/Deflate, LZW, PackBits, or no compression/);
      expect(hints, codec).not.toMatch(/truncated or corrupt|not supported yet/i);
    }
    expect(hintsFor({
      extension: ".geotiff", format: "UNKNOWN", errorMessage: "Compression LERC is not supported",
    })).toMatch(/built-in decoder cannot read/);
  });

  it("matches truncated and corrupt TIFF/GeoTIFF errors by format or extension", () => {
    for (const error of [
      "TIFF contains no image directories.",
      "TIFF image directory 0 not found.",
      "Could not decode IFD 0, Band 1: decoded raster is incomplete.",
      "Truncated TIFF header: unexpected end of file",
    ]) {
      const hints = hintsFor({ extension: ".tiff", format: "GEOTIFF", errorMessage: error });
      expect(hints, error).toMatch(/TIFF\/GeoTIFF may be truncated or corrupt/);
      expect(hints, error).not.toMatch(/not supported yet|built-in decoder cannot read/);
    }
  });

  it("matches HDF5 LZF/SZIP filter and compound-dataset limitations", () => {
    for (const name of ["LZF", "SZIP"]) {
      const hints = hintsFor({
        extension: ".h5", format: "HDF5",
        errorMessage: `Dataset "/x" uses the unsupported HDF5 filter ${name} (id 32000).`,
      });
      expect(hints, name).toMatch(/LZF or SZIP filter/);
      expect(hints, name).not.toMatch(/truncated or corrupt/i);
    }
    const compound = hintsFor({
      extension: ".h5", format: "HDF5",
      errorMessage: "Compound datasets are not supported by jsfive 0.4.2.",
    });
    expect(compound).toMatch(/Compound HDF5 datasets are listed/);
    expect(compound).not.toMatch(/truncated or corrupt|LZF or SZIP/i);
  });

  it("matches the 256 MiB file cap and 16M-element dataset cap", () => {
    const fileHints = hintsFor({
      extension: ".nc", format: "HDF5", byteSize: 300 * 1024 * 1024,
      errorMessage: "File is too large for in-memory HDF5/NetCDF parsing.",
    });
    expect(fileHints).toMatch(/256 MiB file cap/);
    expect(fileHints).toMatch(/16M-element dataset cap/);
    const elementHints = hintsFor({
      extension: ".h5", format: "HDF5",
      errorMessage: 'Dataset "/cube" is too large to decode in memory (17,000,000 elements; limit 16,000,000).',
    });
    expect(elementHints).toMatch(/16M-element dataset cap/);
    expect(elementHints).not.toMatch(/truncated or corrupt/i);
  });

  it("matches corrupt/truncated HDF5 and NetCDF-3 files by format or extension", () => {
    for (const [extension, format, errorMessage] of [
      [".h5", "HDF5", "Could not read HDF5 file: the file is corrupt, truncated, or uses an unsupported HDF5 feature"],
      [".nc", "UNKNOWN", "NetCDF-3 superblock is truncated"],
      [".hdf5", "HDF5", "invalid HDF5 header"],
    ]) {
      const hints = hintsFor({ extension, format, errorMessage });
      expect(hints, errorMessage).toMatch(/HDF5\/NetCDF file may be truncated or corrupt/);
      expect(hints, errorMessage).not.toMatch(/not supported yet/i);
    }
  });

  it("no longer reports any planned or unimplemented format", () => {
    for (const patch of [
      { extension: ".h5", format: "HDF5", errorMessage: "" },
      { extension: ".tif", format: "GEOTIFF", errorMessage: "" },
      { format: "UNKNOWN", errorMessage: "unsupported file format" },
    ]) {
      expect(hintsFor(patch)).not.toMatch(/not supported yet|planned next|Parquet, or VOTable/i);
    }
  });

  it("matches Parquet footer, magic, and truncation errors", () => {
    for (const error of [
      'Not a Parquet file: missing "PAR1" magic bytes at the start of the file.',
      'Truncated or corrupt Parquet file: footer does not end with "PAR1".',
      "Truncated Parquet file: metadata length is out of bounds.",
      "Corrupt Parquet metadata: could not read footer",
    ]) {
      const hints = hintsFor({ extension: ".parquet", format: "PARQUET", errorMessage: error });
      expect(hints, error).toMatch(/truncated or corrupt/);
      expect(hints, error).not.toMatch(/not supported yet/);
    }
    expect(hintsFor({
      extension: ".pq", format: "UNKNOWN", errorMessage: "missing PAR1 header magic",
    })).toMatch(/truncated or corrupt/);
  });

  it("matches VOTable XML, tag, parse, FITS, and gzip errors by format/extension", () => {
    for (const [extension, format, errorMessage] of [
      [".vot", "VOTABLE", "XML parse error: mismatched closing tag </RESOURCE>"],
      [".xml", "VOTABLE", "Unexpected end of XML input while parsing root element"],
      [".votable", "VOTABLE", 'Table "stars": VOTable <FITS> data is not supported.'],
      [".vot", "UNKNOWN", "Failed to decompress gzip stream: invalid gzip header"],
    ]) {
      const hints = hintsFor({ extension, format, errorMessage });
      expect(hints, errorMessage).toMatch(/truncated or corrupt/);
      expect(hints, errorMessage).not.toMatch(/not supported yet/);
    }
  });

  it("matches truncated/corrupt files including out-of-bounds reads", () => {
    for (const error of [
      "FITS image data is truncated", "Unexpected end of gzip stream", "FITS table is corrupt",
      "Invalid ECSV header YAML", "Range start is out of bounds",
    ]) {
      expect(hintsFor({ errorMessage: error }), error).toMatch(/truncated or corrupt/);
    }
  });

  it("matches the 8-tab cap message", () => {
    expect(hintsFor({
      errorMessage: "You can have up to 8 open files at once. Close a tab to open another file.",
    })).toMatch(/8 file tabs/);
  });

  it("adds offline advice and falls back when nothing matches", () => {
    expect(hintsFor({ errorMessage: "boom", online: false })).toMatch(/offline/i);
    expect(hintsFor({ errorMessage: "boom" })).toMatch(/No known cause matched/);
  });
});

describe("bug report formatting", () => {
  it("includes structured fields and hints as plain text", () => {
    const report = formatBugReport(baseSnapshot({
      extension: ".fits", byteSize: 2048, format: "FITS", routerReason: "head starts with SIMPLE",
      errorMessage: "FITS image data is truncated", activeRoute: "#/fits", online: true,
      browser: "Firefox 127 on Linux",
    }));
    expect(report.split("\n")).toEqual([
      "OrbitKit diagnostics report (zero-data)", "Extension: .fits", "Size: 2.0 KB (2048 bytes)",
      "Detected format: FITS", "Router reason: head starts with SIMPLE",
      "Error: FITS image data is truncated", "Active route: #/fits", "Network: online",
      "Browser: Firefox 127 on Linux", "", "What to try:",
      "- The file may be truncated or corrupt. Re-download or re-export it and confirm the copy finished completely.",
    ]);
  });

  it("formats byte sizes across units", () => {
    expect(formatByteSize(0)).toBe("0 B");
    expect(formatByteSize(999)).toBe("999 B");
    expect(formatByteSize(1024)).toBe("1.0 KB");
    expect(formatByteSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
