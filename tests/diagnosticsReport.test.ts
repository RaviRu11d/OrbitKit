import { describe, expect, it } from "vitest";
import {
  browserSummary,
  createDiagnosticSnapshot,
  extractExtension,
  formatBugReport,
  formatByteSize,
  getTroubleshootingHints,
  redactFileName,
  type DiagnosticSnapshot,
} from "../src/utils/diagnosticsReport";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Chrome/126.0.0.0 Safari/537.36";

function baseSnapshot(patch: Partial<DiagnosticSnapshot> = {}): DiagnosticSnapshot {
  return {
    extension: ".fits",
    byteSize: 1024,
    format: "FITS",
    routerReason: 'head starts with ASCII "SIMPLE  ="',
    errorMessage: "FITS image data is truncated",
    activeRoute: "#/fits",
    online: true,
    browser: "Chrome 126 on Windows",
    ...patch,
  };
}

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
      fileName,
      fileSize: 2048,
      format: "FITS",
      routerReason: `name "${fileName}" ends in .fits.gz`,
      errorMessage: `Failed to decompress gzip file "${fileName}": checksum mismatch`,
      activeRoute: "#/fits?theme=light",
      online: false,
      userAgent: CHROME_UA,
    });
    expect(snapshot.extension).toBe(".fits.gz");
    expect(snapshot.byteSize).toBe(2048);
    expect(snapshot.browser).toBe("Chrome 126 on Windows");
    expect(snapshot.online).toBe(false);
    const report = formatBugReport(snapshot);
    expect(report).not.toContain("secret target");
    expect(report).not.toContain("secret target (v2)+[x].fits.gz");
    expect(report).toContain("<file>");
    expect(report).toContain("Extension: .fits.gz");
    expect(report).toContain("Network: offline");
  });

  it("handles missing data and whitespace-only text safely", () => {
    const snapshot = createDiagnosticSnapshot({
      fileName: null,
      fileSize: Number.NaN,
      format: "  ",
      routerReason: null,
      errorMessage: "   ",
      online: null,
    });
    expect(snapshot.extension).toBe("(none)");
    expect(snapshot.byteSize).toBe(0);
    expect(snapshot.format).toBe("(none)");
    expect(snapshot.online).toBe(true);
    expect(snapshot.browser).toBe("Unknown browser");
  });

  it("caps very long messages", () => {
    const snapshot = createDiagnosticSnapshot({
      fileName: "a.fits",
      routerReason: "r".repeat(900),
    });
    expect(snapshot.routerReason.length).toBeLessThanOrEqual(501);
    expect(snapshot.routerReason.endsWith("…")).toBe(true);
  });
});

describe("browser summary", () => {
  it("recognizes common browsers and operating systems", () => {
    expect(browserSummary(CHROME_UA)).toBe("Chrome 126 on Windows");
    expect(
      browserSummary("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.4 Safari/605.1.15"),
    ).toBe("Safari 17 on macOS");
    expect(browserSummary("Mozilla/5.0 (X11; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0"))
      .toBe("Firefox 127 on Linux");
    expect(
      browserSummary("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Edg/126.0"),
    ).toBe("Edge 126 on Windows");
    expect(browserSummary("CustomAgent/1.0")).toBe("Unknown browser");
    expect(browserSummary("")).toBe("Unknown browser");
  });
});

describe("troubleshooting hints", () => {
  it("matches the 512 MiB gzip decompression cap", () => {
    const snapshot = baseSnapshot({
      extension: ".fits.gz",
      byteSize: 600 * 1024 * 1024,
      errorMessage: "Gzip file exceeds the 536870912-byte decompressed size limit.",
    });
    expect(getTroubleshootingHints(snapshot).join(" ")).toMatch(/512 MiB cap/);
    const smallCapped = baseSnapshot({
      extension: ".fits.gz",
      errorMessage: "Gzip file exceeds the 536870912-byte decompressed size limit.",
    });
    expect(getTroubleshootingHints(smallCapped).join(" ")).toMatch(/decompressed in memory/);
  });

  it("matches tile-compressed .fits.fz files and ZIMAGE notices", () => {
    expect(
      getTroubleshootingHints(baseSnapshot({ extension: ".fits.fz", errorMessage: "" })).join(" "),
    ).toMatch(/Tile-compressed FITS/);
    expect(
      getTroubleshootingHints(
        baseSnapshot({ errorMessage: "Image HDU is tile-compressed (ZIMAGE = T)" }),
      ).join(" "),
    ).toMatch(/Tile-compressed FITS/);
  });

  it("matches missing ECSV headers", () => {
    const snapshot = baseSnapshot({
      extension: ".ecsv",
      format: "ECSV",
      routerReason: "file name ends in .ecsv but first line does not declare # %ECSV",
      errorMessage: 'Not an ECSV file: the first line must start with "# %ECSV <version>"',
    });
    expect(getTroubleshootingHints(snapshot).join(" ")).toMatch(/# %ECSV 1\.0/);
  });

  it("matches unsupported formats from format, extension, or reason", () => {
    for (const snapshot of [
      baseSnapshot({ extension: ".h5", format: "HDF5", errorMessage: "" }),
      baseSnapshot({ extension: ".tif", format: "GEOTIFF", errorMessage: "" }),
      baseSnapshot({
        format: "UNKNOWN",
        errorMessage: "unsupported file format",
      }),
    ]) {
      const hints = getTroubleshootingHints(snapshot).join(" ");
      expect(hints).toMatch(/not supported yet/);
      expect(hints).toMatch(/Parquet, or VOTable/);
    }
  });

  it("matches Parquet footer, magic, and truncation errors", () => {
    for (const error of [
      'Not a Parquet file: missing "PAR1" magic bytes at the start of the file.',
      'Truncated or corrupt Parquet file: footer does not end with "PAR1".',
      "Truncated Parquet file: metadata length is out of bounds.",
      "Corrupt Parquet metadata: could not read footer",
    ]) {
      const snapshot = baseSnapshot({
        extension: ".parquet",
        format: "PARQUET",
        errorMessage: error,
      });
      const hints = getTroubleshootingHints(snapshot).join(" ");
      expect(hints, error).toMatch(/truncated or corrupt/);
      expect(hints, error).not.toMatch(/not supported yet/);
    }
    const magicOnly = baseSnapshot({
      extension: ".pq",
      format: "UNKNOWN",
      errorMessage: "missing PAR1 header magic",
    });
    expect(getTroubleshootingHints(magicOnly).join(" ")).toMatch(/truncated or corrupt/);
  });

  it("matches VOTable XML, tag, parse, FITS, and gzip errors by format/extension", () => {
    for (const snapshot of [
      baseSnapshot({
        extension: ".vot",
        format: "VOTABLE",
        errorMessage: "XML parse error: mismatched closing tag </RESOURCE>",
      }),
      baseSnapshot({
        extension: ".xml",
        format: "VOTABLE",
        errorMessage: "Unexpected end of XML input while parsing root element",
      }),
      baseSnapshot({
        extension: ".votable",
        format: "VOTABLE",
        errorMessage: 'Table "stars": VOTable <FITS> data is not supported.',
      }),
      baseSnapshot({
        extension: ".vot",
        format: "UNKNOWN",
        errorMessage: "Failed to decompress gzip stream: invalid gzip header",
      }),
    ]) {
      const hints = getTroubleshootingHints(snapshot).join(" ");
      expect(hints, snapshot.errorMessage).toMatch(/truncated or corrupt/);
      expect(hints, snapshot.errorMessage).not.toMatch(/not supported yet/);
    }
  });

  it("matches truncated/corrupt files including out-of-bounds reads", () => {
    for (const error of [
      "FITS image data is truncated",
      "Unexpected end of gzip stream",
      "FITS table is corrupt",
      "Invalid ECSV header YAML",
      "Range start is out of bounds",
    ]) {
      const hints = getTroubleshootingHints(baseSnapshot({ errorMessage: error })).join(" ");
      expect(hints, error).toMatch(/truncated or corrupt/);
    }
  });

  it("matches the 8-tab cap message", () => {
    const snapshot = baseSnapshot({
      errorMessage: "You can have up to 8 open files at once. Close a tab to open another file.",
    });
    expect(getTroubleshootingHints(snapshot).join(" ")).toMatch(/8 file tabs/);
  });

  it("adds offline advice and falls back when nothing matches", () => {
    const offline = getTroubleshootingHints(baseSnapshot({ errorMessage: "boom", online: false }));
    expect(offline.join(" ")).toMatch(/offline/i);
    const unknown = getTroubleshootingHints(baseSnapshot({ errorMessage: "boom" }));
    expect(unknown.join(" ")).toMatch(/No known cause matched/);
  });
});

describe("bug report formatting", () => {
  it("includes structured fields and hints as plain text", () => {
    const snapshot = baseSnapshot({
      extension: ".fits",
      byteSize: 2048,
      format: "FITS",
      routerReason: "head starts with SIMPLE",
      errorMessage: "FITS image data is truncated",
      activeRoute: "#/fits",
      online: true,
      browser: "Firefox 127 on Linux",
    });
    const report = formatBugReport(snapshot);
    expect(report.split("\n")).toEqual([
      "OrbitKit diagnostics report (zero-data)",
      "Extension: .fits",
      "Size: 2.0 KB (2048 bytes)",
      "Detected format: FITS",
      "Router reason: head starts with SIMPLE",
      "Error: FITS image data is truncated",
      "Active route: #/fits",
      "Network: online",
      "Browser: Firefox 127 on Linux",
      "",
      "What to try:",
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
