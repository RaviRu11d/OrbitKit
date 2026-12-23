import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Card } from "../src/parsers/fitsHeader";
import { type HduInfo, scanHdus } from "../src/parsers/fitsHdus";
import { readPreview } from "../src/parsers/fitsPreview";
import { applyScaling, computeCubeAxisValue, getImageInfo, readRegion, readSpectrum1D } from "../src/parsers/fitsPixels";

/** Load a fixture from tests/fixtures as raw bytes. */
const fixtureBytes = (name: string): Uint8Array =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

/** Load a fixture from tests/fixtures as a Blob. */
const fixture = (name: string): Blob => new Blob([fixtureBytes(name)]);

/** A minimal HduInfo used to exercise getImageInfo's header logic only. */
const fakeHdu = (bitpix: number | null, axes: number[]): HduInfo => ({
  index: 0, kind: "IMAGE", headerStart: 0, headerBytes: 0, dataStart: 0,
  dataBytes: 0, paddedDataBytes: 0, bitpix, axes, truncated: false, cards: [], keywords: {},
});

/** Build one 80-character FITS header card. */
function rawCard(key: string, value: string | number | boolean): string {
  const text = typeof value === "string" ? `'${value}'`
    : typeof value === "boolean" ? (value ? "T" : "F") : String(value);
  return `${key.padEnd(8)}= ${text}`.padEnd(80, " ");
}

/** Build a single-HDU FITS Blob from big-endian sample bytes. */
function synthFits(bitpix: number, axes: number[], data: Uint8Array, extra: string[] = []): Blob {
  const cards = [
    rawCard("SIMPLE", true), rawCard("BITPIX", bitpix), rawCard("NAXIS", axes.length),
    ...axes.map((n, i) => rawCard(`NAXIS${i + 1}`, n)), ...extra, "END".padEnd(80, " "),
  ];
  const text = cards.join("");
  const headerBytes = Math.ceil(text.length / 2880) * 2880;
  const dataBytes = Math.ceil(data.length / 2880) * 2880;
  const out = new Uint8Array(headerBytes + dataBytes);
  out.set(Uint8Array.from(text.padEnd(headerBytes, " "), (c) => c.charCodeAt(0)));
  out.set(data, headerBytes);
  return new Blob([out]);
}

/** Encode values big-endian for the requested BITPIX. */
function encode(bitpix: number, values: number[]): Uint8Array {
  const size = Math.abs(bitpix) / 8;
  const buffer = new ArrayBuffer(values.length * size);
  const view = new DataView(buffer);
  values.forEach((value, i) => {
    const o = i * size;
    if (bitpix === 8) view.setUint8(o, value);
    else if (bitpix === 16) view.setInt16(o, value, false);
    else if (bitpix === 32) view.setInt32(o, value, false);
    else if (bitpix === 64) view.setBigInt64(o, BigInt(value), false);
    else if (bitpix === -32) view.setFloat32(o, value, false);
    else view.setFloat64(o, value, false);
  });

  return new Uint8Array(buffer);
}

const mkCard = (keyword: string, value: Card["value"]): Card =>
  ({ keyword, value, comment: "", raw: "" });
const range = (count: number, start = 0): number[] =>
  Array.from({ length: count }, (_, i) => start + i);

describe("getImageInfo", () => {
  it("describes the int16-scaled fixture", async () => {
    const [hdu] = await scanHdus(fixture("int16-scaled.fits"));
    const info = getImageInfo(hdu);
    expect(info).toMatchObject({
      width: 4, height: 3, depth: 1, bitpix: 16, dtype: "int16",
      bscale: 2, bzero: 10, blank: -32768,
    });
  });
  it("defaults BSCALE/BZERO and nulls BLANK for float data", async () => {
    const [hdu] = await scanHdus(fixture("float32.fits"));
    const info = getImageInfo(hdu);
    expect(info.dtype).toBe("float32");
    expect(info.bscale).toBe(1);
    expect(info.bzero).toBe(0);
    expect(info.blank).toBeNull();
  });
  it("computes depth from NAXIS3 and beyond", () => {
    expect(getImageInfo(fakeHdu(16, [4, 3, 2, 5])).depth).toBe(10);
  });
  it("throws for an HDU with no image data", () => {
    expect(() => getImageInfo(fakeHdu(null, [4, 3]))).toThrow("HDU has no image data");
    expect(() => getImageInfo(fakeHdu(8, []))).toThrow("HDU has no image data");
  });
  it("throws for unsupported BITPIX values", () => {
    expect(() => getImageInfo(fakeHdu(64, [4, 3]))).toThrow("Unsupported BITPIX 64");
    expect(() => getImageInfo(fakeHdu(0, [4, 3]))).toThrow("Unsupported BITPIX 0");
  });
  it("rejects the empty primary HDU of with-extension.fits", async () => {
    const hdus = await scanHdus(fixture("with-extension.fits"));
    expect(() => getImageInfo(hdus[0])).toThrow("HDU has no image data");
  });
});

describe("readRegion", () => {
  it("reads a full int16 region unscaled", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    const region = await readRegion(file, hdu, 0, 0, 4, 3);
    expect([region.dtype, region.width, region.height]).toEqual(["int16", 4, 3]);
    expect(Array.from(region.data)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -32768,
    ]);
  });
  it("reads a sub-region with row-major indexing", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    const region = await readRegion(file, hdu, 1, 1, 2, 2);
    expect(Array.from(region.data)).toEqual([5, 6, 9, 10]);
  });
  it("reads float32 data including NaN", async () => {
    const file = fixture("float32.fits");
    const [hdu] = await scanHdus(file);
    const region = await readRegion(file, hdu, 0, 0, 2, 2);
    expect(region.dtype).toBe("float32");
    const values = Array.from(region.data);
    expect(values[0]).toBe(1.5);
    expect(Number.isNaN(values[1])).toBe(true);
    expect(values[2]).toBe(-2);
    expect(values[3]).toBe(4.25);
  });
  it("reads the uint8 IMAGE extension of with-extension.fits", async () => {
    const file = fixture("with-extension.fits");
    const hdus = await scanHdus(file);
    const region = await readRegion(file, hdus[1], 0, 0, 3, 2);
    expect(region.dtype).toBe("uint8");
    expect(Array.from(region.data)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("throws RangeError on negative origin", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, -1, 0, 1, 1)).rejects.toThrow("Region out of bounds");
  });
  it("throws RangeError when width/height < 1", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, 0, 0, 0, 1)).rejects.toThrow("Region out of bounds");
    await expect(readRegion(file, hdu, 0, 0, 1, 0)).rejects.toThrow("Region out of bounds");
  });
  it("throws RangeError when the region exceeds the image", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, 3, 0, 2, 1)).rejects.toThrow("Region out of bounds");
    await expect(readRegion(file, hdu, 0, 2, 1, 2)).rejects.toThrow("Region out of bounds");
  });
  it("throws RangeError for a slice outside [0, depth)", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, 0, 0, 1, 1, 1)).rejects.toThrow("Region out of bounds");
    await expect(readRegion(file, hdu, 0, 0, 1, 1, -1)).rejects.toThrow("Region out of bounds");
  });
  it("throws when the pixel data is truncated", async () => {
    const bytes = fixtureBytes("int16-scaled.fits");
    const file = new Blob([bytes]);
    const [hdu] = await scanHdus(file);
    const truncated = new Blob([bytes.subarray(0, hdu.dataStart + 10)]);
    await expect(readRegion(truncated, hdu, 0, 0, 4, 3)).rejects.toThrow(
      "FITS image data is truncated",
    );
  });
});

describe("applyScaling", () => {
  it("applies bzero + bscale * raw and maps BLANK to NaN", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    const region = await readRegion(file, hdu, 0, 0, 4, 3);
    const scaled = applyScaling(region, getImageInfo(hdu));
    expect(Array.from(scaled)).toEqual([
      10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, NaN,
    ]);
  });
  it("leaves identity scaling of float data with NaN intact", async () => {
    const file = fixture("float32.fits");
    const [hdu] = await scanHdus(file);
    const region = await readRegion(file, hdu, 0, 0, 2, 2);
    const scaled = applyScaling(region, getImageInfo(hdu));
    expect(scaled[0]).toBe(1.5);
    expect(Number.isNaN(scaled[1])).toBe(true);
    expect(scaled[2]).toBe(-2);
    expect(scaled[3]).toBe(4.25);
  });
  it("converts the unsigned-16 convention via BZERO", async () => {
    const file = fixture("uint16.fits");
    const [hdu] = await scanHdus(file);
    const info = getImageInfo(hdu);
    expect(info.blank).toBeNull();
    const region = await readRegion(file, hdu, 0, 0, 2, 1);
    expect(Array.from(region.data)).toEqual([-32768, 32767]);
    expect(Array.from(applyScaling(region, info))).toEqual([0, 65535]);
  });
});

describe("3D cube previews", () => {
  const cube = synthFits(16, [4, 3, 3], encode(16, range(36, 1)));
  it("reads each Z plane without cross-slice leakage", async () => {
    const [hdu] = await scanHdus(cube);
    const previews = await Promise.all([0, 1, 2].map((slice) =>
      readPreview(cube, hdu, 100, slice)));
    expect(previews.map((p) => [p.width, p.height])).toEqual([[4, 3], [4, 3], [4, 3]]);
    expect(Array.from(previews[0].data)).toEqual(range(12, 1));
    expect(Array.from(previews[1].data)).toEqual(range(12, 13));
    expect(Array.from(previews[2].data)).toEqual(range(12, 25));
  });
  it("clamps out-of-range slices to the first/last plane", async () => {
    const [hdu] = await scanHdus(cube);
    const low = await readPreview(cube, hdu, 100, -5);
    const high = await readPreview(cube, hdu, 100, 99);
    expect(Array.from(low.data)).toEqual(range(12, 1));
    expect(Array.from(high.data)).toEqual(range(12, 25));
  });
});

describe("readSpectrum1D", () => {
  it("scales int16, maps BLANK to NaN, and builds a linear WCS axis", async () => {
    const file = synthFits(16, [4], encode(16, [100, 200, -32768, 400]), [
      rawCard("BZERO", 10), rawCard("BSCALE", 2), rawCard("BLANK", -32768),
      rawCard("CRPIX1", 2), rawCard("CRVAL1", 500), rawCard("CDELT1", -2),
      rawCard("CTYPE1", "WAVE"), rawCard("CUNIT1", "nm"), rawCard("BUNIT", "Flux"),
    ]);
    const [hdu] = await scanHdus(file);
    const spectrum = await readSpectrum1D(file, hdu, hdu.cards);
    expect(spectrum.length).toBe(4);
    expect(spectrum.values[0]).toBe(210);
    expect(spectrum.values[1]).toBe(410);
    expect(Number.isNaN(spectrum.values[2])).toBe(true);
    expect(spectrum.values[3]).toBe(810);
    expect(Array.from(spectrum.axis)).toEqual([502, 500, 498, 496]);
    expect(spectrum.xLabel).toBe("WAVE (nm)");
    expect(spectrum.yLabel).toBe("Flux");
  });
  it("defaults CRPIX1 to 1 when omitted", async () => {
    const file = synthFits(16, [3], encode(16, [1, 2, 3]), [
      rawCard("CRVAL1", 10), rawCard("CDELT1", 0.5), rawCard("CTYPE1", "AWAV"),
    ]);
    const [hdu] = await scanHdus(file);
    const spectrum = await readSpectrum1D(file, hdu, hdu.cards);
    expect(Array.from(spectrum.axis)).toEqual([10, 10.5, 11]);
    expect(spectrum.xLabel).toBe("AWAV");
    expect(spectrum.yLabel).toBe("Value");
  });
  it("decodes float32 NaN with pixel-index fallback labels", async () => {
    const file = synthFits(-32, [3], encode(-32, [1.5, NaN, -2.25]));
    const [hdu] = await scanHdus(file);
    const spectrum = await readSpectrum1D(file, hdu, hdu.cards);
    expect(spectrum.values[0]).toBe(1.5);
    expect(Number.isNaN(spectrum.values[1])).toBe(true);
    expect(spectrum.values[2]).toBe(-2.25);
    expect(Array.from(spectrum.axis)).toEqual([1, 2, 3]);
    expect(spectrum.xLabel).toBe("Pixel");
    expect(spectrum.yLabel).toBe("Value");
  });
  it("decodes 8-, 32-, 64-, and -64-bit samples", async () => {
    const cases: Array<[number, number[], number[]]> = [
      [8, [1, 255], [1, 255]],
      [32, [-70000, 70000], [-70000, 70000]],
      [64, [-5, 7], [-5, 7]],
      [-64, [1.5, -2.5], [1.5, -2.5]],
    ];
    for (const [bitpix, raw, expected] of cases) {
      const file = synthFits(bitpix, [2], encode(bitpix, raw));
      const [hdu] = await scanHdus(file);
      const spectrum = await readSpectrum1D(file, hdu, hdu.cards);
      expect(Array.from(spectrum.values)).toEqual(expected);
    }
  });
});

describe("computeCubeAxisValue", () => {
  const cards = [
    mkCard("CRVAL3", 100), mkCard("CDELT3", 10.25), mkCard("CRPIX3", 1),
    mkCard("CTYPE3", "VELO"), mkCard("CUNIT3", "km/s"),
  ];
  it("formats the third-axis WCS value for a slice", () => {
    expect(computeCubeAxisValue(cards, 2)).toBe("VELO: 120.5 km/s");
    const noCrpix = cards.filter((card) => card.keyword !== "CRPIX3");
    expect(computeCubeAxisValue(noCrpix, 2)).toBe("VELO: 120.5 km/s");
  });
  it("returns null when CRVAL3 or CDELT3 is missing", () => {
    expect(computeCubeAxisValue([mkCard("CRVAL3", 100)], 2)).toBeNull();
    expect(computeCubeAxisValue([mkCard("CDELT3", 10)], 2)).toBeNull();
  });
});
