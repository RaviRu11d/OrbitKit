import type { Preview } from "../parsers/fitsPreview";
import { linearToGray } from "../utils/stretch";

/**
 * Draws one preview into `container`, replacing whatever was there.
 *
 * FITS row 0 is the BOTTOM of the image, so y is flipped here: output row r
 * is filled from data row (height - 1 - r).
 */
export function renderPreview(
  container: HTMLElement,
  preview: Preview,
): void {
  container.textContent = "";

  const canvas = document.createElement("canvas");
  canvas.className = "image-canvas";
  canvas.width = preview.width;
  canvas.height = preview.height;

  const ctx = canvas.getContext("2d");
  if (ctx) {
    const gray = linearToGray(preview.data, preview.min, preview.max);
    const image = ctx.createImageData(preview.width, preview.height);
    const stride = preview.width * 4;
    for (let row = 0; row < preview.height; row++) {
      const src = (preview.height - 1 - row) * stride;
      image.data.set(gray.subarray(src, src + stride), row * stride);
    }
    ctx.putImageData(image, 0, 0);
  }

  const caption = document.createElement("p");
  caption.className = "image-caption";
  caption.textContent =
    `${preview.srcWidth} x ${preview.srcHeight}, step ${preview.step}, ` +
    `min ${preview.min}, max ${preview.max}`;

  const wrapper = document.createElement("div");
  wrapper.className = "image-preview-container";
  wrapper.append(canvas, caption);
  container.append(wrapper);
}