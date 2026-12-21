import { describe, expect, it } from "vitest";
import type { Card } from "../src/parsers/fitsHeader";
import {
  formatDec,
  formatRa,
  parseWcs,
  pixelToSky,
  skyToPixel,
  type Wcs2D,
  type WcsProjection,
} from "../src/utils/wcs";

type Entries = Record<string, Card["value"]>;

const PROJECTIONS: readonly WcsProjection[] = ["TAN", "SIN", "CAR", "ARC"];

function card(keyword: string, value: Card["value"]): Card {
  return { keyword, value, comment: "", raw: "" };
}

function header(entries: Entries): Card[] {
  return Object.entries(entries).map(([keyword, value]) => card(keyword, value));
}

function wcsOf(entries: Entries): Wcs2D {
  const result = parseWcs(header(entries));
  if (result.status !== "ok") throw new Error(`Expected WCS, got ${result.status}`);
  return result.wcs;
}

describe("parseWcs", () => {
  it.each(PROJECTIONS)("maps the reference pixel to CRVAL for %s", (projection) => {
    const crval2 = projection === "CAR" ? 30 : -12.5;
    const wcs = wcsOf({
      CTYPE1: `RA---${projection}`,
      CTYPE2: `DEC--${projection}`,
      CRPIX1: 100,
      CRPIX2: 200,
      CRVAL1: 210.5,
      CRVAL2: crval2,
      CDELT1: -0.02,
      CDELT2: 0.02,
    });

    const sky = pixelToSky(wcs, 100, 200);
    expect(sky).not.toBeNull();
    expect(sky!.lon).toBeCloseTo(210.5, 8);
    expect(sky!.lat).toBeCloseTo(crval2, 8);
    expect(wcs.crval).toEqual([210.5, crval2]);
  });

  it("recognizes coordinate systems, labels, and swapped axes", () => {
    const galactic = wcsOf({
      CTYPE1: "GLON-CAR",
      CTYPE2: "GLAT-CAR",
      CRPIX1: 1,
      CRPIX2: 1,
      CRVAL1: 10,
      CRVAL2: 20,
      CDELT1: 1,
      CDELT2: 1,
    });
    expect(galactic.coordSystem).toBe("galactic");
    expect(galactic.lonLabel).toBe("GLON");
    expect(galactic.latLabel).toBe("GLAT");
    expect(galactic.swapped).toBe(false);

    const ecliptic = wcsOf({
      CTYPE1: "ELAT-TAN",
      CTYPE2: "ELON-TAN",
      CRPIX1: 1,
      CRPIX2: 1,
      CRVAL1: -5,
      CRVAL2: 120,
      CDELT1: 0.1,
      CDELT2: 0.1,
    });
    expect(ecliptic.coordSystem).toBe("ecliptic");
    expect(ecliptic.lonLabel).toBe("ELON");
    expect(ecliptic.latLabel).toBe("ELAT");
    expect(ecliptic.swapped).toBe(true);
    expect(ecliptic.crval).toEqual([120, -5]);
  });

  it("reports unsupported projections, singular matrices, and missing WCS", () => {
    expect(
      parseWcs(header({ CTYPE1: "RA---AIT", CTYPE2: "DEC--AIT" })),
    ).toEqual({
      status: "unsupported",
      projection: "AIT",
      reason: "Unsupported WCS projection: AIT",
    });
    expect(
      parseWcs(header({ CTYPE1: "RA---TAN", CTYPE2: "DEC--SIN" })),
    ).toEqual({
      status: "unsupported",
      projection: "TAN",
      reason: "Unsupported WCS projection: TAN",
    });
    expect(parseWcs(header({ SIMPLE: true, NAXIS: 2 }))).toEqual({ status: "none" });
    expect(parseWcs([])).toEqual({ status: "none" });
    expect(parseWcs(header({ CTYPE1: "RA---TAN" }))).toEqual({ status: "none" });

    expect(
      parseWcs(
        header({
          CTYPE1: "RA---TAN",
          CTYPE2: "DEC--TAN",
          CRPIX1: 1,
          CRPIX2: 1,
          CRVAL1: 0,
          CRVAL2: 0,
          CD1_1: 0,
          CD1_2: 0,
          CD2_1: 0,
          CD2_2: 0,
        }),
      ),
    ).toEqual({
      status: "unsupported",
      projection: "TAN",
      reason: "Singular WCS matrix",
    });
  });

  it("matches keywords case-insensitively and lets the last occurrence win", () => {
    const result = parseWcs([
      card("ctype1", "RA---TAN"),
      card("CTYPE1", "RA---TAN"),
      card("ctype2", "DEC--TAN"),
      card("crpix1", 5),
      card("CRPIX2", 6),
      card("crval1", 10),
      card("CRVAL1", 30),
      card("CRVAL2", -10),
      card("cdelt1", 0.01),
      card("CDELT2", 0.01),
    ]);
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.wcs.crval).toEqual([30, -10]);
      expect(result.wcs.crpix).toEqual([5, 6]);
    }
  });
});

describe("pixel and sky transformations", () => {
  it.each(PROJECTIONS)(
    "round-trips across RA=0/360 at +85 declination for %s",
    (projection) => {
      const wcs = wcsOf({
        CTYPE1: `RA---${projection}`,
        CTYPE2: `DEC--${projection}`,
        CRPIX1: 500,
        CRPIX2: 600,
        CRVAL1: 0,
        CRVAL2: 85,
        CDELT1: -0.001,
        CDELT2: 0.001,
      });
      const offsets = [
        [0, 0],
        [60, -40],
        [-60, 40],
        [30, 150],
        [-45, -200],
        [15, 300],
      ];
      let belowOne = false;
      let above359 = false;

      for (const [dx, dy] of offsets) {
        const x = 500 + dx;
        const y = 600 + dy;
        const sky = pixelToSky(wcs, x, y);
        expect(sky).not.toBeNull();
        if (sky!.lon < 1) belowOne = true;
        if (sky!.lon > 359) above359 = true;

        const pixel = skyToPixel(wcs, sky!.lon, sky!.lat);
        expect(pixel).not.toBeNull();
        expect(Math.abs(pixel!.x - x)).toBeLessThan(1e-6);
        expect(Math.abs(pixel!.y - y)).toBeLessThan(1e-6);
      }
      expect(belowOne).toBe(true);
      expect(above359).toBe(true);
    },
  );

  it("produces matching coordinates for CD, PC+CDELT, CROTA2, and CROTA1", () => {
    const scale = 0.01;
    const rho = 2.1376;
    const cos = Math.cos((rho * Math.PI) / 180);
    const sin = Math.sin((rho * Math.PI) / 180);
    const common: Entries = {
      CTYPE1: "RA---TAN",
      CTYPE2: "DEC--TAN",
      CRPIX1: 64,
      CRPIX2: 32,
      CRVAL1: 150,
      CRVAL2: 25,
    };
    const fromCd = wcsOf({
      ...common,
      CD1_1: scale * cos,
      CD1_2: -scale * sin,
      CD2_1: scale * sin,
      CD2_2: scale * cos,
    });
    const fromPc = wcsOf({
      ...common,
      CDELT1: scale,
      CDELT2: scale,
      PC1_1: cos,
      PC1_2: -sin,
      PC2_1: sin,
      PC2_2: cos,
    });
    const fromCrota2 = wcsOf({ ...common, CDELT1: scale, CDELT2: scale, CROTA2: rho });
    const fromCrota1 = wcsOf({ ...common, CDELT1: scale, CDELT2: scale, CROTA1: rho });
    const points = [
      [64, 32],
      [80, 10],
      [0, 100],
      [200, -50],
      [150, 120],
    ];

    for (const [x, y] of points) {
      const reference = pixelToSky(fromCd, x, y)!;
      for (const other of [fromPc, fromCrota2, fromCrota1]) {
        const sky = pixelToSky(other, x, y)!;
        expect(Math.abs(sky.lon - reference.lon)).toBeLessThan(1e-7);
        expect(Math.abs(sky.lat - reference.lat)).toBeLessThan(1e-7);
      }
    }
  });

  it("handles the XY14 TAN + CROTA1 header", () => {
    const wcs = wcsOf({
      CTYPE1: "RA---TAN",
      CTYPE2: "DEC--TAN",
      CRVAL1: 85.532299623156,
      CRVAL2: 20.5427411,
      CRPIX1: 1211.5,
      CRPIX2: 1217.5,
      CDELT1: 0.0000711295,
      CDELT2: 0.0000711295,
      CROTA1: 2.1376,
    });

    const reference = pixelToSky(wcs, 1211.5, 1217.5);
    expect(reference).not.toBeNull();
    expect(reference!.lon).toBeCloseTo(85.532299623156, 9);
    expect(reference!.lat).toBeCloseTo(20.5427411, 9);

    for (const [x, y] of [
      [1, 1],
      [2423, 2434],
    ]) {
      const sky = pixelToSky(wcs, x, y);
      expect(sky).not.toBeNull();
      const pixel = skyToPixel(wcs, sky!.lon, sky!.lat);
      expect(pixel).not.toBeNull();
      expect(Math.abs(pixel!.x - x)).toBeLessThan(1e-6);
      expect(Math.abs(pixel!.y - y)).toBeLessThan(1e-6);
    }
  });

  it("round-trips swapped axes cleanly", () => {
    const wcs = wcsOf({
      CTYPE1: "DEC--TAN",
      CTYPE2: "RA---TAN",
      CRPIX1: 50,
      CRPIX2: 80,
      CRVAL1: 15,
      CRVAL2: 200,
      CDELT1: 0.01,
      CDELT2: -0.01,
    });
    expect(wcs.swapped).toBe(true);
    expect(wcs.crval).toEqual([200, 15]);

    const reference = pixelToSky(wcs, 50, 80);
    expect(reference).not.toBeNull();
    expect(reference!.lon).toBeCloseTo(200, 8);
    expect(reference!.lat).toBeCloseTo(15, 8);

    for (const [x, y] of [
      [50, 80],
      [10, 20],
      [90, 140],
      [0, 80],
      [50, 0],
    ]) {
      const sky = pixelToSky(wcs, x, y);
      expect(sky).not.toBeNull();
      const pixel = skyToPixel(wcs, sky!.lon, sky!.lat);
      expect(pixel).not.toBeNull();
      expect(Math.abs(pixel!.x - x)).toBeLessThan(1e-6);
      expect(Math.abs(pixel!.y - y)).toBeLessThan(1e-6);
    }
  });

  it("rejects out-of-domain projections", () => {
    const sinWcs = wcsOf({
      CTYPE1: "RA---SIN",
      CTYPE2: "DEC--SIN",
      CRPIX1: 1,
      CRPIX2: 1,
      CRVAL1: 0,
      CRVAL2: 0,
      CDELT1: 1,
      CDELT2: 1,
    });
    expect(pixelToSky(sinWcs, 70, 1)).toBeNull();

    const tanWcs = wcsOf({
      CTYPE1: "RA---TAN",
      CTYPE2: "DEC--TAN",
      CRPIX1: 1,
      CRPIX2: 1,
      CRVAL1: 0,
      CRVAL2: 0,
      CDELT1: 0.01,
      CDELT2: 0.01,
    });
    expect(skyToPixel(tanWcs, 180, 0)).toBeNull();
  });
});

describe("coordinate formatting", () => {
  it("formats RA with wrapping and carry-over", () => {
    expect(formatRa(0)).toBe("00:00:00.00");
    expect(formatRa(180)).toBe("12:00:00.00");
    expect(formatRa(360)).toBe("00:00:00.00");
    expect(formatRa(-15)).toBe("23:00:00.00");
    expect(formatRa(359.999999)).toBe("00:00:00.00");
    expect(formatRa(14.999999)).toBe("01:00:00.00");
  });

  it("formats Dec with sign preservation and carry-over", () => {
    expect(formatDec(0)).toBe("+00:00:00.0");
    expect(formatDec(12.5)).toBe("+12:30:00.0");
    expect(formatDec(-12.5)).toBe("-12:30:00.0");
    expect(formatDec(-0.5)).toBe("-00:30:00.0");
    expect(formatDec(89.99999)).toBe("+90:00:00.0");
    expect(formatDec(-89.99999)).toBe("-90:00:00.0");
  });
});
