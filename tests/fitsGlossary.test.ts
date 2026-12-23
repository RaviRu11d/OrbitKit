import { describe, expect, it } from "vitest";
import { explainFitsKeyword } from "../src/utils/fitsGlossary";

const FIXED_KEYWORDS = [
  "SIMPLE", "XTENSION", "BITPIX", "NAXIS", "NAXIS1", "NAXIS2", "NAXIS3",
  "PCOUNT", "GCOUNT", "EXTEND", "EXTNAME", "EXTVER", "NEXTEND", "CHECKSUM", "DATASUM",
  "BSCALE", "BZERO", "BLANK", "BUNIT", "DATAMIN", "DATAMAX",
  "WCSAXES", "RADESYS", "EQUINOX", "LONPOLE", "LATPOLE",
  "TFIELDS",
  "ZIMAGE", "ZCMPTYPE", "ZBITPIX", "ZNAXIS", "ZQUANTIZ",
  "TELESCOP", "INSTRUME", "OBJECT", "OBSERVER", "ORIGIN", "DATE", "DATE-OBS",
  "MJD-OBS", "TIMESYS", "EXPTIME", "EXPOSURE", "FILTER", "GAIN", "RDNOISE",
  "AIRMASS", "RA", "DEC", "OBJCTRA", "OBJCTDEC", "CREATOR", "COMMENT", "HISTORY",
] as const;

describe("explainFitsKeyword", () => {
  it("explains every required fixed keyword", () => {
    for (const keyword of FIXED_KEYWORDS) {
      const explanation = explainFitsKeyword(keyword);
      expect(explanation, keyword).toBeTypeOf("string");
      expect(explanation?.length ?? 0, keyword).toBeGreaterThan(10);
    }
  });

  it("returns exact plain-language entries for representative keywords", () => {
    expect(explainFitsKeyword("BITPIX")).toBe(
      "Bits per pixel or value: 8, 16, 32, 64, -32 (float), or -64 (double).",
    );
    expect(explainFitsKeyword("NAXIS2")).toBe(
      "Number of pixels along axis 2 (height for 2D images)",
    );
    expect(explainFitsKeyword("RADESYS")).toBe(
      "Reference frame for celestial coordinates, such as ICRS or FK5.",
    );
    expect(explainFitsKeyword("EXPTIME")).toBe(
      "Total exposure time in seconds (may sum multiple integrations).",
    );
    expect(explainFitsKeyword("ZCMPTYPE")).toBe(
      "Compression codec used for tile-compressed image data (e.g. RICE_1 or GZIP_1).",
    );
  });

  it("normalizes surrounding whitespace and letter case", () => {
    expect(explainFitsKeyword("  bitpix  ")).toBe(explainFitsKeyword("BITPIX"));
    expect(explainFitsKeyword("Date-Obs")).toBe(explainFitsKeyword("DATE-OBS"));
    expect(explainFitsKeyword("  ttype14")).toBe("Name of column 14 in this table");
  });

  it("explains indexed keyword families", () => {
    expect(explainFitsKeyword("TTYPE14")).toBe("Name of column 14 in this table");
    expect(explainFitsKeyword("NAXIS3")).toBe(
      "Number of pixels along axis 3 (depth for 3D cubes)",
    );
    expect(explainFitsKeyword("NAXIS4")).toBe("Number of pixels along axis 4");
    expect(explainFitsKeyword("CD1_2")).toBe(
      "WCS linear transformation matrix element (axis 1, pixel axis 2)",
    );
    expect(explainFitsKeyword("CD2_1")).toBe(
      "WCS linear transformation matrix element (axis 2, pixel axis 1)",
    );
    expect(explainFitsKeyword("PC2_1")).toBe(
      "WCS linear transformation matrix element relative to CDELT (axis 2, pixel axis 1)",
    );
    expect(explainFitsKeyword("ZTILE2")).toBe(
      "Tile size along axis 2 for compressed image storage",
    );
    expect(explainFitsKeyword("TFORM3")).toContain("column 3");
    expect(explainFitsKeyword("CRVAL1")).toContain("axis 1");
    expect(explainFitsKeyword("CROTA2")).toContain("axis 2");
    expect(explainFitsKeyword("ZNAXIS1")).toContain("axis 1");
  });

  it("returns null for unknown or malformed keywords", () => {
    expect(explainFitsKeyword("")).toBeNull();
    expect(explainFitsKeyword("   ")).toBeNull();
    expect(explainFitsKeyword("NOT_A_FITS_KEYWORD")).toBeNull();
    expect(explainFitsKeyword("CONSTRUCTOR")).toBeNull();
    expect(explainFitsKeyword("NAXIS0")).toBeNull();
    expect(explainFitsKeyword("NAXIS")).not.toBeNull();
    expect(explainFitsKeyword("CD0_1")).toBeNull();
    expect(explainFitsKeyword("CD1_10")).toBeNull();
    expect(explainFitsKeyword("TTYPE")).toBeNull();
    expect(explainFitsKeyword("TTYPE001")).toBeNull();
  });
});
