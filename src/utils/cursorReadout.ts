/**
 * Pure cursor readout math and formatting for the image viewer. No DOM
 * access so the logic stays testable without jsdom.
 */

import type { Preview } from "../parsers/fitsPreview";
import {
  formatDec,
  formatRa,
  pixelToSky,
  type WcsParseResult,
} from "./wcs";

/** One sampled preview pixel and its source FITS coordinates. */
export interface PixelSample {
  /** 0-based preview column. */
  previewX: number;
  /** 0-based preview row (FITS bottom-to-top). */
  previewY: number;
  /** 1-based source FITS pixel X. */
  fitsX: number;
  /** 1-based source FITS pixel Y. */
  fitsY: number;
  /** Raw Float32 value from preview.data (may be NaN or Infinity). */
  value: number;
}

/** Samples the preview pixel at `previewX`, `previewY`, or null if outside. */
export function samplePreviewPixel(
  preview: Preview,
  previewX: number,
  previewY: number,
): PixelSample | null {
  if (!Number.isInteger(previewX) || !Number.isInteger(previewY)) return null;
  if (previewX < 0 || previewX >= preview.width) return null;
  if (previewY < 0 || previewY >= preview.height) return null;
  return {
    previewX,
    previewY,
    fitsX: Math.min(preview.srcWidth, previewX * preview.step + 1),
    fitsY: Math.min(preview.srcHeight, previewY * preview.step + 1),
    value: preview.data[previewY * preview.width + previewX],
  };
}

/** Formats one pixel value: NaN/Inf markers, exact integers, compact floats. */
export function formatPixelValue(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Inf";
  if (value === -Infinity) return "-Inf";
  if (Number.isInteger(value)) return String(value);
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e6) return value.toExponential(4);
  return String(Number(value.toPrecision(6)));
}

/** Builds the single-line readout text for the cursor sample and WCS state. */
export function formatReadoutText(
  sample: PixelSample | null,
  wcsResult: WcsParseResult,
): string {
  const base =
    sample === null
      ? "X —  Y —  Val —"
      : `X ${sample.fitsX}  Y ${sample.fitsY}  Val ${formatPixelValue(sample.value)}`;
  if (wcsResult.status === "none") return base;
  if (wcsResult.status === "unsupported") {
    return `${base}  |  WCS: ${wcsResult.reason}`;
  }
  const { wcs } = wcsResult;
  const empty = `${wcs.lonLabel} —  ${wcs.latLabel} —`;
  const sky =
    sample === null ? null : pixelToSky(wcs, sample.fitsX, sample.fitsY);
  if (sky === null) return `${base}  |  ${empty}`;
  const coords =
    wcs.coordSystem === "equatorial"
      ? `${wcs.lonLabel} ${formatRa(sky.lon)}  ${wcs.latLabel} ${formatDec(sky.lat)}`
      : `${wcs.lonLabel} ${sky.lon.toFixed(4)}°  ${wcs.latLabel} ` +
        `${sky.lat >= 0 ? "+" : ""}${sky.lat.toFixed(4)}°`;
  return `${base}  |  ${coords}`;
}
