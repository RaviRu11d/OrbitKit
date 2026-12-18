import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { summarizeFits } from "../src/parsers/fitsParser";

/** Load a fixture from tests/fixtures as a Blob. */
const fixture = (name: string): Blob =>
  new Blob([
    readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))),
  ]);

describe("summarizeFits", () => {
  it("rejects a blob of random bytes", async () => {
    const random = new Uint8Array(100);
    crypto.getRandomValues(random);
    await expect(summarizeFits(new Blob([random]))).rejects.toThrow();
  });

  it("names the HDUs of a two-HDU file", async () => {
    const summary = await summarizeFits(fixture("with-extension.fits"));
    expect(summary.hdus).toHaveLength(2);

    const [primary, image] = summary.hdus;
    expect(primary.index).toBe(0);
    expect(primary.name).toBe("Primary");

    expect(image.index).toBe(1);
    expect(image.name).toBe("HDU 1");
    expect(image.kind).toBe("IMAGE");
    expect(image.axes).toEqual([3, 2]);
  });

  it("includes BSCALE as a plain-text card and skips END", async () => {
    const summary = await summarizeFits(fixture("int16-scaled.fits"));
    const cards = summary.hdus[0].cards;

    const bscale = cards.find((card) => card.key === "BSCALE");
    expect(bscale).toBeDefined();
    expect(["2", "2.0"]).toContain(bscale.value);

    expect(cards.some((card) => card.key === "END")).toBe(false);
  });
});
