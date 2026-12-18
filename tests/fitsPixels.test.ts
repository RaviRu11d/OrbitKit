import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type HduInfo, scanHdus } from "../src/parsers/fitsHdus";
import {
  applyScaling,
  getImageInfo,
  readRegion,
} from "../src/parsers/fitsPixels";

/** Load a fixture from tests/fixtures as raw bytes. */
const fixtureBytes = (name: string): Uint8Array =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));

/** Load a fixture from tests/fixtures as a Blob. */
const fixture = (name: string): Blob => new Blob([fixtureBytes(name)]);

/** A minimal HduInfo used to exercise getImageInfo's header logic only. */
const fakeHdu = (bitpix: number | null, axes: number[]): HduInfo => ({
  index: 0,
  kind: "IMAGE",
  headerStart: 0,
  headerBytes: 0,
  dataStart: 0,
  dataBytes: 0,
  paddedDataBytes: 0,
  bitpix,
  axes,
  truncated: false,
  cards: [],
  keywords: {},
});

describe("getImageInfo", () => {
  it("describes the int16-scaled fixture", async () => {
    const [hdu] = await scanHdus(fixture("int16-scaled.fits"));
    const info = getImageInfo(hdu);
    expect(info.width).toBe(4);
    expect(info.height).toBe(3);
    expect(info.depth).toBe(1);
    expect(info.bitpix).toBe(16);
    expect(info.dtype).toBe("int16");
    expect(info.bscale).toBe(2);
    expect(info.bzero).toBe(10);
    expect(info.blank).toBe(-32768);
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
    const info = getImageInfo(fakeHdu(16, [4, 3, 2, 5]));
    expect(info.depth).toBe(10);
  });

  it("throws for an HDU with no image data", () => {
    expect(() => getImageInfo(fakeHdu(null, [4, 3]))).toThrow(
      "HDU has no image data",
    );
    expect(() => getImageInfo(fakeHdu(8, []))).toThrow(
      "HDU has no image data",
    );
  });

  it("throws for unsupported BITPIX values", () => {
    expect(() => getImageInfo(fakeHdu(64, [4, 3]))).toThrow(
      "Unsupported BITPIX 64",
    );
    expect(() => getImageInfo(fakeHdu(0, [4, 3]))).toThrow(
      "Unsupported BITPIX 0",
    );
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
    expect(region.dtype).toBe("int16");
    expect(region.width).toBe(4);
    expect(region.height).toBe(3);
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
    await expect(readRegion(file, hdu, -1, 0, 1, 1)).rejects.toThrow(
      "Region out of bounds",
    );
  });

  it("throws RangeError when width/height < 1", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, 0, 0, 0, 1)).rejects.toThrow(
      "Region out of bounds",
    );
    await expect(readRegion(file, hdu, 0, 0, 1, 0)).rejects.toThrow(
      "Region out of bounds",
    );
  });

  it("throws RangeError when the region exceeds the image", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    await expect(readRegion(file, hdu, 3, 0, 2, 1)).rejects.toThrow(
      "Region out of bounds",
    );
    await expect(readRegion(file, hdu, 0, 2, 1, 2)).rejects.toThrow(
      "Region out of bounds",
    );
  });

  it("throws RangeError for a slice outside [0, depth)", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    // A plain 2D image has depth 1, so only slice 0 is valid.
    await expect(readRegion(file, hdu, 0, 0, 1, 1, 1)).rejects.toThrow(
      "Region out of bounds",
    );
    await expect(readRegion(file, hdu, 0, 0, 1, 1, -1)).rejects.toThrow(
      "Region out of bounds",
    );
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
    const info = getImageInfo(hdu);
    const region = await readRegion(file, hdu, 0, 0, 4, 3);
    const scaled = applyScaling(region, info);
    expect(Array.from(scaled)).toEqual([
      10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, NaN,
    ]);
  });

  it("leaves identity scaling of float data with NaN intact", async () => {
    const file = fixture("float32.fits");
    const [hdu] = await scanHdus(file);
    const info = getImageInfo(hdu);
    const region = await readRegion(file, hdu, 0, 0, 2, 2);
    const scaled = applyScaling(region, info);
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
    const scaled = applyScaling(region, info);
    expect(Array.from(scaled)).toEqual([0, 65535]);
  });
});
