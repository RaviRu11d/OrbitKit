/**
 * Grayscale mapping for image previews.
 *
 * Pure function: maps a Float32Array of scaled samples to RGBA bytes,
 * one pixel per sample, using a linear min..max -> 0..255 stretch.
 * The input array is never modified.
 */

/**
 * Maps `data` to RGBA bytes (4 per pixel) with a linear min/max stretch.
 *
 * For each finite value v: g = round(255 * (v - min) / (max - min)),
 * clamped to 0..255; R=G=B=g and A=255. If max <= min, every finite
 * pixel becomes mid-gray (128) with A=255. NaN or infinite values
 * become R=G=B=0 and A=0 (fully transparent).
 */
export function linearToGray(
  data: Float32Array,
  min: number,
  max: number,
): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(data.length * 4);
  const span = max - min;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    const offset = i * 4;
    if (!Number.isFinite(value)) {
      rgba[offset + 3] = 0; // R=G=B stay 0: fully transparent
      continue;
    }
    // Assignment into a Uint8ClampedArray clamps to 0..255.
    const gray = span > 0 ? Math.round((255 * (value - min)) / span) : 128;
    rgba[offset] = gray;
    rgba[offset + 1] = gray;
    rgba[offset + 2] = gray;
    rgba[offset + 3] = 255;
  }
  return rgba;
}