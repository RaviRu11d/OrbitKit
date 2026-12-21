import { describe, expect, it } from "vitest";
import type { Card } from "../src/parsers/fitsHeader";
import type { Preview } from "../src/parsers/fitsPreview";
import {
  formatPixelValue,
  formatReadoutText,
  samplePreviewPixel,
  type PixelSample,
} from "../src/utils/cursorReadout";
import { parseWcs, type WcsParseResult } from "../src/utils/wcs";

function makePreview(
  width: number,
  height: number,
  data: number[],
  srcWidth = width,
  srcHeight = height,
  step = 1,
): Preview {
  const data32 = Float32Array.from(data);
  return { width, height, data: data32, min: 0, max: 1, srcWidth, srcHeight, step };
}

function wcsFrom(entries: Record<string, Card["value"]>): WcsParseResult {
  const cards: Card[] = Object.entries(entries).map(([keyword, value]) => ({
    keyword, value, comment: "", raw: "",
  }));
  return parseWcs(cards);
}

const NONE: WcsParseResult = { status: "none" };
const EQUATORIAL_TAN = wcsFrom({
  CTYPE1: "RA---TAN", CTYPE2: "DEC--TAN", CRPIX1: 1, CRPIX2: 1,
  CRVAL1: 150, CRVAL2: 2, CDELT1: -0.001, CDELT2: 0.001,
});
const GALACTIC_TAN = wcsFrom({
  CTYPE1: "GLON-TAN", CTYPE2: "GLAT-TAN", CRPIX1: 1, CRPIX2: 1,
  CRVAL1: 10, CRVAL2: 20, CDELT1: 0.01, CDELT2: 0.01,
});
const UNSUPPORTED = wcsFrom({
  CTYPE1: "RA---BAD", CTYPE2: "DEC--BAD", CRPIX1: 1, CRPIX2: 1,
  CRVAL1: 10, CRVAL2: 20, CDELT1: 0.01, CDELT2: 0.01,
});

function at(fitsX: number, fitsY: number, value: number): PixelSample {
  return { previewX: 0, previewY: 0, fitsX, fitsY, value };
}

describe("samplePreviewPixel", () => {
  const preview = makePreview(3, 2, [1, 2, 3, 4, 5, 6]);

  it("reads preview.data and maps (0, 0) to FITS (1, 1) when step is 1", () => {
    expect(samplePreviewPixel(preview, 0, 0))
      .toEqual({ previewX: 0, previewY: 0, fitsX: 1, fitsY: 1, value: 1 });
    // Row-major with x fastest: (2, 1) is index 1 * 3 + 2 = 5.
    expect(samplePreviewPixel(preview, 2, 1))
      .toEqual({ previewX: 2, previewY: 1, fitsX: 3, fitsY: 2, value: 6 });
  });

  it("maps (10, 5) with step 3 to FITS (31, 16)", () => {
    const down = makePreview(12, 6, new Array(72).fill(7), 100, 60, 3);
    expect(samplePreviewPixel(down, 10, 5))
      .toEqual({ previewX: 10, previewY: 5, fitsX: 31, fitsY: 16, value: 7 });
  });

  it("clamps FITS coordinates at srcWidth and srcHeight", () => {
    const short = makePreview(4, 4, new Array(16).fill(0), 9, 8, 3);
    expect(samplePreviewPixel(short, 3, 0)).toMatchObject({ fitsX: 9, fitsY: 1 });
    expect(samplePreviewPixel(short, 0, 3)).toMatchObject({ fitsX: 1, fitsY: 8 });
  });

  it("returns null out of bounds or for non-integer coordinates", () => {
    expect(samplePreviewPixel(preview, -1, 0)).toBeNull();
    expect(samplePreviewPixel(preview, 0, -1)).toBeNull();
    expect(samplePreviewPixel(preview, 3, 0)).toBeNull();
    expect(samplePreviewPixel(preview, 0, 2)).toBeNull();
    expect(samplePreviewPixel(preview, 1.5, 0)).toBeNull();
    expect(samplePreviewPixel(preview, 0, NaN)).toBeNull();
    expect(samplePreviewPixel(preview, 2, 1)).not.toBeNull();
  });

  it("preserves NaN values from preview.data", () => {
    const result = samplePreviewPixel(makePreview(2, 1, [NaN, 4]), 0, 0);
    expect(result).not.toBeNull();
    expect(Number.isNaN(result!.value)).toBe(true);
  });
});

describe("formatPixelValue", () => {
  it("handles non-finite values", () => {
    expect(formatPixelValue(NaN)).toBe("NaN");
    expect(formatPixelValue(Infinity)).toBe("Inf");
    expect(formatPixelValue(-Infinity)).toBe("-Inf");
  });

  it("formats integers as exact integer strings", () => {
    expect(formatPixelValue(42)).toBe("42");
    expect(formatPixelValue(-7)).toBe("-7");
    expect(formatPixelValue(0)).toBe("0");
    expect(formatPixelValue(-0)).toBe("0");
    expect(formatPixelValue(1234567)).toBe("1234567");
  });

  it("formats floats compactly without long tails", () => {
    expect(formatPixelValue(1.5)).toBe("1.5");
    expect(formatPixelValue(0.30000000000000004)).toBe("0.3");
    expect(formatPixelValue(Math.PI)).toBe("3.14159");
    expect(formatPixelValue(123.456789)).toBe("123.457");
    expect(formatPixelValue(-1e-7)).toBe("-1.0000e-7");
    expect(formatPixelValue(2.5e7 + 0.5)).toBe("2.5000e+7");
  });
});

describe("formatReadoutText", () => {
  it("shows the idle placeholder with status none and no WCS text", () => {
    expect(formatReadoutText(null, NONE)).toBe("X —  Y —  Val —");
  });

  it("shows Val NaN for a NaN pixel sample", () => {
    const text = formatReadoutText(at(5, 9, NaN), NONE);
    expect(text).toContain("Val NaN");
    expect(text).toBe("X 5  Y 9  Val NaN");
  });

  it("formats equatorial TAN WCS as RA and Dec strings", () => {
    expect(EQUATORIAL_TAN.status).toBe("ok");
    expect(formatReadoutText(at(1, 1, 12.5), EQUATORIAL_TAN))
      .toBe("X 1  Y 1  Val 12.5  |  RA 10:00:00.00  Dec +02:00:00.0");
    expect(formatReadoutText(null, EQUATORIAL_TAN))
      .toBe("X —  Y —  Val —  |  RA —  Dec —");
  });

  it("formats galactic WCS in signed degrees", () => {
    expect(GALACTIC_TAN.status).toBe("ok");
    expect(formatReadoutText(at(1, 1, 3), GALACTIC_TAN))
      .toBe("X 1  Y 1  Val 3  |  GLON 10.0000°  GLAT +20.0000°");
    expect(formatReadoutText(null, GALACTIC_TAN))
      .toBe("X —  Y —  Val —  |  GLON —  GLAT —");
  });

  it("shows unsupported WCS reasons while idle and while hovering", () => {
    expect(UNSUPPORTED.status).toBe("unsupported");
    expect(formatReadoutText(null, UNSUPPORTED))
      .toBe("X —  Y —  Val —  |  WCS: Unsupported WCS projection: BAD");
    expect(formatReadoutText(at(7, 10, 8), UNSUPPORTED))
      .toBe("X 7  Y 10  Val 8  |  WCS: Unsupported WCS projection: BAD");
  });

  it("falls back to WCS placeholder dashes when pixelToSky is out of domain", () => {
    // SIN is only valid within 90 degrees of the reference point.
    const sin = wcsFrom({
      CTYPE1: "RA---SIN", CTYPE2: "DEC--SIN", CRPIX1: 1, CRPIX2: 1,
      CRVAL1: 0, CRVAL2: 0, CDELT1: 1, CDELT2: 1,
    });
    expect(sin.status).toBe("ok");
    expect(formatReadoutText(at(200, 200, 1), sin))
      .toBe("X 200  Y 200  Val 1  |  RA —  Dec —");
  });
});
