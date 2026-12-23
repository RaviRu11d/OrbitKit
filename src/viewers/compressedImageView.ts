/**
 * Honest notices for HDUs the viewer cannot draw: tile-compressed FITS
 * images (ZIMAGE = T) and header-only / non-image-layout IMAGE HDUs.
 * DOM is built with createElement + textContent only.
 */
import type { HduSummary } from "../parsers/fitsParser";

function detailRow(label: string, value: string): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "compressed-row";
  const key = document.createElement("span");
  key.className = "compressed-key";
  key.textContent = label;
  const val = document.createElement("span");
  val.className = "compressed-value";
  val.textContent = value;
  row.append(key, val);
  return row;
}

/** Info card for a BINTABLE extension with ZIMAGE = T (not yet decoded). */
export function renderCompressedImagePanel(
  container: HTMLElement,
  hdu: HduSummary,
): void {
  container.textContent = "";
  const panel = document.createElement("section");
  panel.className = "compressed-panel";

  const title = document.createElement("h2");
  title.className = "compressed-title";
  title.textContent = "Tile-compressed FITS image (not yet supported)";

  const compression = hdu.compression;
  const shape =
    compression !== undefined && compression.zshape.length > 0
      ? compression.zshape
      : hdu.axes;
  const details = document.createElement("div");
  details.className = "compressed-details";
  details.append(
    detailRow("Codec (ZCMPTYPE)", compression?.zcmptype ?? "UNKNOWN"),
    detailRow(
      "Uncompressed shape",
      shape.length > 0 ? shape.join(" x ") : "not recorded",
    ),
    detailRow(
      "Bit depth (ZBITPIX)",
      compression?.zbitpix != null ? String(compression.zbitpix) : "not recorded",
    ),
  );
  if (compression !== undefined && compression.ztile.length > 0) {
    details.appendChild(
      detailRow("Tile size (ZTILE)", compression.ztile.join(" x ")),
    );
  }

  const note = document.createElement("p");
  note.className = "compressed-note";
  note.textContent =
    "All FITS header keywords remain inspectable in the Metadata pane on " +
    "the right. Tile decompression is planned for a future update.";

  panel.append(title, details, note);
  container.appendChild(panel);
}

/** Shown for a header-only primary/IMAGE HDU with no axes/pixel data. */
export function renderHeaderOnlyNotice(container: HTMLElement): void {
  container.textContent = "";
  const p = document.createElement("p");
  p.className = "hdu-summary";
  p.textContent =
    "Header-only HDU (no pixel data). Inspect its keywords in Metadata or " +
    "select another HDU.";
  container.appendChild(p);
}

/** Shown for IMAGE layouts this viewer cannot draw. */
export function renderNotDrawableImageNotice(
  container: HTMLElement,
  hdu: HduSummary,
): void {
  container.textContent = "";
  const axes = hdu.axes.length === 0 ? "no axes" : hdu.axes.join(" x ");
  const bits = hdu.bitpix === null ? "" : ` ${hdu.bitpix}`;
  const p = document.createElement("p");
  p.className = "hdu-summary";
  p.textContent =
    `${hdu.kind} ${axes}${bits}. Supported IMAGE data: 1D spectra, ` +
    "2D images, and 3D cubes.";
  container.appendChild(p);
}
