import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scanHdus } from "../src/parsers/fitsHdus";
import { readPreview } from "../src/parsers/fitsPreview";

/** Load a fixture from tests/fixtures as a Blob. */
const fixture = (name: string): Blob =>
  new Blob([
    readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))),
  ]);

describe("readPreview", () => {
  it("keeps the full image when maxDim exceeds both dimensions", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    const preview = await readPreview(file, hdu, 100);
    expect(preview.width).toBe(4);
    expect(preview.height).toBe(3);
    expect(preview.step).toBe(1);
    expect(preview.srcWidth).toBe(4);
    expect(preview.srcHeight).toBe(3);
    expect(Array.from(preview.data)).toEqual([
      10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, NaN,
    ]);
    expect(preview.min).toBe(10);
    expect(preview.max).toBe(30);
  });

  it("downsamples so the longest side fits within maxDim", async () => {
    const file = fixture("int16-scaled.fits");
    const [hdu] = await scanHdus(file);
    const preview = await readPreview(file, hdu, 2);
    expect(preview.step).toBe(2);
    expect(preview.width).toBe(2);
    expect(preview.height).toBe(2);
    expect(Array.from(preview.data)).toEqual([10, 14, 26, 30]);
  });

  it("ignores NaN samples when computing min and max", async () => {
    const file = fixture("float32.fits");
    const [hdu] = await scanHdus(file);
    const preview = await readPreview(file, hdu, 100);
    expect(preview.min).toBe(-2);
    expect(preview.max).toBe(4.25);
    expect(Number.isNaN(preview.data[1])).toBe(true);
  });

  it("throws for an HDU with no image data", async () => {
    const file = fixture("with-extension.fits");
    const [primary] = await scanHdus(file);
    await expect(readPreview(file, primary, 100)).rejects.toThrow(
      "HDU has no image data",
    );
  });
});