import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scanHdus } from "../src/parsers/fitsHdus";

/** Pad/truncate a string to a real 80-column FITS card. */
const card = (s: string): string => s.padEnd(80, " ").slice(0, 80);

const enc = new TextEncoder();

/** Load a fixture from tests/fixtures as a Blob. */
const fixture = (name: string): Blob =>
  new Blob([
    readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))),
  ]);

/** Build one space-padded 2880-byte header block from card lines. */
const headerBlock = (lines: string[], withEnd = true): Uint8Array => {
  const cards = withEnd ? [...lines, "END"] : lines;
  const text = cards.map(card).join("");
  return enc.encode(text.padEnd(2880, " "));
};

/** Concatenate blocks into a single Blob. */
const blobOf = (blocks: Uint8Array[]): Blob => new Blob(blocks);

describe("scanHdu", () => {
  it("rejects an empty blob", async () => {
    await expect(scanHdus(new Blob([]))).rejects.toThrow(
      "Not a FITS file: missing SIMPLE card",
    );
  });

  it("rejects random bytes that are not FITS", async () => {
    const random = new Uint8Array(100);
    crypto.getRandomValues(random);
    await expect(scanHdus(new Blob([random]))).rejects.toThrow(
      "Not a FITS file: missing SIMPLE card",
    );
  });

  it("scans a single-HDU int16 file", async () => {
    const hdus = await scanHdus(fixture("int16-scaled.fits"));
    expect(hdus).toHaveLength(1);
    const hdu = hdus[0];
    expect(hdu.index).toBe(0);
    expect(hdu.kind).toBe("IMAGE");
    expect(hdu.headerStart).toBe(0);
    expect(hdu.headerBytes).toBe(2880);
    expect(hdu.dataStart).toBe(2880);
    expect(hdu.dataBytes).toBe(24);
    expect(hdu.paddedDataBytes).toBe(2880);
    expect(hdu.bitpix).toBe(16);
    expect(hdu.axes).toEqual([4, 3]);
    expect(hdu.truncated).toBe(false);
    expect(hdu.keywords.SIMPLE).toBe(true);
  });

  it("scans a two-HDU file with an IMAGE extension", async () => {
    const hdus = await scanHdus(fixture("with-extension.fits"));
    expect(hdus).toHaveLength(2);

    const [primary, image] = hdus;
    expect(primary.index).toBe(0);
    expect(primary.kind).toBe("IMAGE");
    expect(primary.headerStart).toBe(0);
    expect(primary.dataStart).toBe(2880);
    expect(primary.dataBytes).toBe(0);
    expect(primary.paddedDataBytes).toBe(0);

    expect(image.index).toBe(1);
    expect(image.kind).toBe("IMAGE");
    expect(image.headerStart).toBe(2880);
    expect(image.headerBytes).toBe(2880);
    expect(image.dataStart).toBe(5760);
    expect(image.dataBytes).toBe(6);
    expect(image.paddedDataBytes).toBe(2880);
    expect(image.bitpix).toBe(8);
    expect(image.axes).toEqual([3, 2]);
    expect(image.truncated).toBe(false);
    expect(image.keywords.XTENSION).toBe("IMAGE");
  });

  it("scans a float32 file with negative BITPIX", async () => {
    const hdus = await scanHdus(fixture("float32.fits"));
    expect(hdus).toHaveLength(1);
    const hdu = hdus[0];
    expect(hdu.bitpix).toBe(-32);
    expect(hdu.axes).toEqual([2, 2]);
    expect(hdu.dataBytes).toBe(16);
    expect(hdu.paddedDataBytes).toBe(2880);
    expect(hdu.truncated).toBe(false);
  });

  it("flags an HDU whose data section is cut off", async () => {
    // Valid header declaring a 4x3 int16 image (24 data bytes), no data follows.
    const block = headerBlock([
      "SIMPLE  =                    T",
      "BITPIX  =                   16",
      "NAXIS   =                    2",
      "NAXIS1  =                    4",
      "NAXIS2  =                    3",
    ]);
    const hdus = await scanHdus(new Blob([block]));
    expect(hdus).toHaveLength(1);
    expect(hdus[0].truncated).toBe(true);
  });

  it("rejects a header that ends before END", async () => {
    // Two header blocks with cards but no END card, then EOF.
    const block = headerBlock(
      ["SIMPLE  =                    T", "BITPIX  =                   16"],
      false,
    );
    await expect(scanHdus(blobOf([block, block]))).rejects.toThrow(
      "FITS header is truncated",
    );
  });

  it("rejects a header longer than 1000 blocks", async () => {
    // 1001 filler blocks after the first: the safety limit fires first.
    const blocks = [headerBlock(["SIMPLE  =                    T"], false)];
    const filler = enc.encode(" ".repeat(2880));
    for (let i = 0; i < 1001; i++) blocks.push(filler);
    await expect(scanHdus(blobOf(blocks))).rejects.toThrow(
      "FITS header has no END card",
    );
  });

  it("classifies ZIMAGE=T BINTABLE as a compressed image and keeps PCOUNT stepping", async () => {
    const primary = headerBlock([
      "SIMPLE  =                    T",
      "BITPIX  =                    8",
      "NAXIS   =                    0",
    ]);
    const compressed = headerBlock([
      "XTENSION= 'BINTABLE'           / tile-compressed image extension",
      "BITPIX  =                    8",
      "NAXIS   =                    2",
      "NAXIS1  =                   10",
      "NAXIS2  =                    4",
      "PCOUNT  =                  100",
      "GCOUNT  =                    1",
      "TFIELDS =                    1",
      "ZIMAGE  =                    T",
      "ZCMPTYPE= 'RICE_1'",
      "ZBITPIX =                   16",
      "ZNAXIS  =                    2",
      "ZNAXIS1 =                 1024",
      "ZNAXIS2 =                  512",
      "ZTILE1  =                 1024",
      "ZTILE2  =                   16",
    ]);
    const third = headerBlock([
      "XTENSION= 'IMAGE'",
      "BITPIX  =                   16",
      "NAXIS   =                    2",
      "NAXIS1  =                    2",
      "NAXIS2  =                    2",
    ]);
    // Two padded data blocks: the compressed BINTABLE's (PCOUNT + heap) and
    // the third HDU's 8-byte image data.
    const hdus = await scanHdus(
      blobOf([primary, compressed, new Uint8Array(2880), third, new Uint8Array(2880)]),
    );
    expect(hdus).toHaveLength(3);

    const tile = hdus[1];
    expect(tile.kind).toBe("COMPRESSED_IMAGE");
    expect(tile.compression).toEqual({
      zcmptype: "RICE_1",
      zbitpix: 16,
      zshape: [1024, 512],
      ztile: [1024, 16],
    });
    // Display shape/bit depth follow the uncompressed image.
    expect(tile.axes).toEqual([1024, 512]);
    expect(tile.bitpix).toBe(16);
    // Physical size includes the heap: 1 * (100 + 10*4) = 140 bytes -> 2880.
    expect(tile.dataBytes).toBe(140);
    expect(tile.paddedDataBytes).toBe(2880);

    // Stepping past the tile HDU lands exactly on the third HDU.
    const image = hdus[2];
    expect(image.kind).toBe("IMAGE");
    expect(image.index).toBe(2);
    expect(image.headerStart).toBe(tile.dataStart + 2880);
    expect(image.axes).toEqual([2, 2]);
    expect(image.truncated).toBe(false);
  });

  it("keeps ordinary BINTABLE HDUs as BINTABLE without compression info", async () => {
    const primary = headerBlock([
      "SIMPLE  =                    T",
      "BITPIX  =                    8",
      "NAXIS   =                    0",
    ]);
    const bintable = headerBlock([
      "XTENSION= 'BINTABLE'",
      "BITPIX  =                    8",
      "NAXIS   =                    2",
      "NAXIS1  =                    0",
      "NAXIS2  =                    0",
      "PCOUNT  =                    0",
      "GCOUNT  =                    1",
      "TFIELDS =                    1",
    ]);
    const hdus = await scanHdus(blobOf([primary, bintable]));
    expect(hdus).toHaveLength(2);
    expect(hdus[1].kind).toBe("BINTABLE");
    expect(hdus[1].compression).toBeUndefined();
  });
});