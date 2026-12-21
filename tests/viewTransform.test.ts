import { describe, expect, it } from "vitest";
import {
  fitTransform,
  panBy,
  viewportToImagePixel,
  zoomAtPoint,
  zoomBounds,
  type ViewTransform,
} from "../src/utils/viewTransform";

/** Fractional image coordinate under viewport point (vx, vy). */
function imagePointAt(t: ViewTransform, vx: number, vy: number) {
  return {
    x: (vx - t.offsetX) / t.scale,
    y: (vy - t.offsetY) / t.scale,
  };
}

describe("fitTransform", () => {
  it("centers a landscape image in a square viewport", () => {
    expect(fitTransform(400, 400, 200, 100)).toEqual({
      scale: 2,
      offsetX: 0,
      offsetY: 100,
    });
  });

  it("scales a tiny 5x4 image up to fill an 800x600 viewport", () => {
    expect(fitTransform(800, 600, 5, 4)).toEqual({
      scale: 150,
      offsetX: 25,
      offsetY: 0,
    });
  });

  it("returns the safe fallback when any input is non-positive", () => {
    const fallback = { scale: 1, offsetX: 0, offsetY: 0 };
    expect(fitTransform(0, 600, 100, 50)).toEqual(fallback);
    expect(fitTransform(800, 0, 100, 50)).toEqual(fallback);
    expect(fitTransform(800, 600, 0, 50)).toEqual(fallback);
    expect(fitTransform(800, 600, 100, -1)).toEqual(fallback);
  });
});

describe("zoomBounds", () => {
  it("allows zooming out slightly and deep into a tiny image", () => {
    expect(zoomBounds(150)).toEqual({ minScale: 75, maxScale: 2400 });
  });

  it("keeps at least 64x zoom for large previews", () => {
    const bounds = zoomBounds(0.5);
    expect(bounds.minScale).toBeCloseTo(0.25, 12);
    expect(bounds.maxScale).toBe(64);
  });

  it("never lets minScale fall below 1e-3", () => {
    expect(zoomBounds(0).minScale).toBe(1e-3);
  });
});

describe("zoomAtPoint", () => {
  it("keeps the image point under an arbitrary cursor on 2x zoom", () => {
    const t: ViewTransform = { scale: 2, offsetX: 10, offsetY: 20 };
    const cx = 137;
    const cy = 61;
    const before = imagePointAt(t, cx, cy);
    const next = zoomAtPoint(t, 2, cx, cy, 1, 2400);
    expect(next.scale).toBe(4);
    expect(before.x).toBeCloseTo(63.5, 9);
    expect(before.y).toBeCloseTo(20.5, 9);
    const after = imagePointAt(next, cx, cy);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("clamps at maxScale without moving the cursor point", () => {
    const t: ViewTransform = { scale: 50, offsetX: -40, offsetY: 15 };
    const before = imagePointAt(t, 200, 120);
    const next = zoomAtPoint(t, 4, 200, 120, 1, 64);
    expect(next.scale).toBe(64);
    const after = imagePointAt(next, 200, 120);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("clamps at minScale without moving the cursor point", () => {
    const t: ViewTransform = { scale: 2, offsetX: 30, offsetY: 40 };
    const before = imagePointAt(t, 90, 70);
    const next = zoomAtPoint(t, 0.01, 90, 70, 1, 64);
    expect(next.scale).toBe(1);
    const after = imagePointAt(next, 90, 70);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("does not drift the offset when already clamped", () => {
    const atMax: ViewTransform = { scale: 64, offsetX: -120, offsetY: 44 };
    const zoomedIn = zoomAtPoint(atMax, 2, 150, 90, 1, 64);
    expect(zoomedIn.scale).toBe(64);
    expect(zoomedIn.offsetX).toBeCloseTo(atMax.offsetX, 9);
    expect(zoomedIn.offsetY).toBeCloseTo(atMax.offsetY, 9);

    const atMin: ViewTransform = { scale: 1, offsetX: 5, offsetY: 7 };
    const zoomedOut = zoomAtPoint(atMin, 0.5, 150, 90, 1, 64);
    expect(zoomedOut.scale).toBe(1);
    expect(zoomedOut.offsetX).toBeCloseTo(atMin.offsetX, 9);
    expect(zoomedOut.offsetY).toBeCloseTo(atMin.offsetY, 9);
  });
});

describe("panBy", () => {
  it("shifts offsets while keeping scale unchanged", () => {
    const t: ViewTransform = { scale: 3, offsetX: 12, offsetY: -8 };
    expect(panBy(t, -20, 35)).toEqual({ scale: 3, offsetX: -8, offsetY: 27 });
    expect(t).toEqual({ scale: 3, offsetX: 12, offsetY: -8 });
  });
});

describe("viewportToImagePixel", () => {
  const t: ViewTransform = { scale: 2, offsetX: 0, offsetY: 0 };
  const imgW = 100;
  const imgH = 50;

  it("maps the top-left corner to (0, imgH - 1)", () => {
    expect(viewportToImagePixel(t, 0, 0, imgW, imgH)).toEqual({ x: 0, y: imgH - 1 });
  });

  it("maps the bottom-right pixel corner to (imgW - 1, 0)", () => {
    expect(
      viewportToImagePixel(t, (imgW - 1) * 2, (imgH - 1) * 2, imgW, imgH),
    ).toEqual({ x: imgW - 1, y: 0 });
  });

  it("returns null for points outside the image", () => {
    expect(viewportToImagePixel(t, -1, 0, imgW, imgH)).toBeNull();
    expect(viewportToImagePixel(t, 0, -1, imgW, imgH)).toBeNull();
    expect(viewportToImagePixel(t, imgW * 2, 0, imgW, imgH)).toBeNull();
    expect(viewportToImagePixel(t, 0, imgH * 2, imgW, imgH)).toBeNull();
  });

  it("returns null when scale is not positive", () => {
    const zero: ViewTransform = { scale: 0, offsetX: 0, offsetY: 0 };
    expect(viewportToImagePixel(zero, 5, 5, imgW, imgH)).toBeNull();
  });

  it("stays accurate after zoom and pan", () => {
    const zoomed: ViewTransform = { scale: 3, offsetX: -30, offsetY: 12 };
    const w = 20;
    const h = 10;
    const pick = (px: number, py: number) => {
      const vx = zoomed.offsetX + (px + 0.5) * zoomed.scale;
      const vy = zoomed.offsetY + (h - 1 - py + 0.5) * zoomed.scale;
      return viewportToImagePixel(zoomed, vx, vy, w, h);
    };
    expect(pick(0, h - 1)).toEqual({ x: 0, y: h - 1 });
    expect(pick(7, 4)).toEqual({ x: 7, y: 4 });
    expect(pick(w - 1, 0)).toEqual({ x: w - 1, y: 0 });
  });
});
