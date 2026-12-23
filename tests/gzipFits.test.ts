import { describe, expect, it } from "vitest";
import { scanHdus } from "../src/parsers/fitsHdus";
import {
  DEFAULT_MAX_DECOMPRESSED_BYTES,
  decompressGzipBlob,
  decompressGzipFits,
  isGzipMagic,
  verifyFitsSignature,
} from "../src/parsers/gzipFits";

const enc = new TextEncoder();

/** Pad/truncate a string to a real 80-column FITS card. */
const card = (s: string): string => s.padEnd(80, " ").slice(0, 80);

/** Build one 2880-byte header block from card lines (END appended). */
function headerBlock(lines: string[]): Uint8Array {
  const text = [...lines, "END"].map(card).join("");
  return enc.encode(text.padEnd(2880, " "));
}

/** Compress bytes with native gzip streams (Node 24 / modern browsers). */
async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Asynchronous bytes of a Blob. */
async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** A tiny valid 2x2 uint8 FITS file: header + one padded data block. */
function tinyFits(): Uint8Array {
  const header = headerBlock([
    "SIMPLE  =                    T",
    "BITPIX  =                    8",
    "NAXIS   =                    2",
    "NAXIS1  =                    2",
    "NAXIS2  =                    2",
  ]);
  const out = new Uint8Array(header.length + 2880);
  out.set(header, 0);
  out.set([1, 2, 3, 4], header.length);
  return out;
}

describe("gzipFits", () => {
  it("recognizes gzip magic bytes only for 0x1f 0x8b", () => {
    expect(isGzipMagic(new Uint8Array([0x1f, 0x8b]))).toBe(true);
    expect(isGzipMagic(new Uint8Array([0x1f, 0x8b, 0x08, 0x00]))).toBe(true);
    expect(isGzipMagic(new Uint8Array([]))).toBe(false);
    expect(isGzipMagic(new Uint8Array([0x1f]))).toBe(false);
    expect(isGzipMagic(new Uint8Array([0x1f, 0x00]))).toBe(false);
  });

  it("round-trips a gzipped FITS file and scans the decompressed blob", async () => {
    const original = tinyFits();
    const gz = await gzipBytes(original);
    expect(isGzipMagic(gz)).toBe(true);

    const gzBlob = new Blob([gz as BlobPart]);
    expect(await verifyFitsSignature(gzBlob)).toBe(false); // compressed bytes

    const { blob, uncompressedBytes } = await decompressGzipBlob(gzBlob);
    expect(uncompressedBytes).toBe(original.byteLength);
    expect(await blobBytes(blob)).toEqual(original);
    expect(await verifyFitsSignature(blob)).toBe(true);

    const hdus = await scanHdus(blob);
    expect(hdus).toHaveLength(1);
    expect(hdus[0].kind).toBe("IMAGE");
    expect(hdus[0].axes).toEqual([2, 2]);
    expect(hdus[0].dataBytes).toBe(4);
    expect(hdus[0].truncated).toBe(false);
  });

  it("returns false from verifyFitsSignature for non-FITS gzipped bytes", async () => {
    const gz = await gzipBytes(enc.encode("hello, not FITS"));
    const { blob, uncompressedBytes } = await decompressGzipBlob(
      new Blob([gz as BlobPart]),
    );
    expect(uncompressedBytes).toBe("hello, not FITS".length);
    expect(await verifyFitsSignature(blob)).toBe(false);
    await expect(
      decompressGzipFits(new Blob([gz as BlobPart])),
    ).rejects.toThrow(
      "Gzipped file does not contain a valid FITS header (missing SIMPLE =).",
    );
  });

  it("exposes a 512 MiB default cap and rejects output over maxBytes", async () => {
    expect(DEFAULT_MAX_DECOMPRESSED_BYTES).toBe(512 * 1024 * 1024);
    const gz = await gzipBytes(tinyFits());
    await expect(
      decompressGzipBlob(new Blob([gz as BlobPart]), 16),
    ).rejects.toThrow(/Gzip file exceeds the 16-byte decompressed size limit/);
  });

  it("wraps corrupt gzip bytes in a plain-language error", async () => {
    const corrupt = new Uint8Array([
      0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00, 0x01,
    ]);
    await expect(
      decompressGzipBlob(new Blob([corrupt])),
    ).rejects.toThrow(/Failed to decompress gzip file/);
  });
});
