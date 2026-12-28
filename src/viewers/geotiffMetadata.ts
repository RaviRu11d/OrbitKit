/**
 * Right-pane metadata for GeoTIFF files: file/IFD summary rows plus
 * collapsible Spatial Reference, Affine Transform and TIFF Tags sections.
 * Built with createElement/textContent only (strict CSP).
 */
import type { FormatInfo } from "../core/workerManager";
import type { GeoTiffIfd, GeoTiffSummary } from "../parsers/geotiffParser";
import { crsLabel, type GeoTiffGeoKeys } from "../parsers/geotiffGeo";
import { addMetaRow, el, formatSize } from "./tabularMetadata";

const MODEL_LABELS = {
  geographic: "Geographic (Lon/Lat)",
  projected: "Projected (E/N)",
  geocentric: "Geocentric (X/Y)",
  none: "Not specified",
} as const;

function fmt(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return String(value);
  return String(Number(value.toPrecision(digits)));
}

function addSection(container: HTMLElement, title: string, open: boolean): HTMLElement {
  const details = el("details", "ecsv-details geotiff-section");
  details.open = open;
  const heading = el("summary", "ecsv-details-title", title);
  const body = el("div", "ecsv-meta-list geotiff-section-body");
  details.append(heading, body);
  container.appendChild(details);
  return body;
}

function addRawKeys(body: HTMLElement, keys: GeoTiffGeoKeys): void {
  const entries = Object.entries(keys.raw);
  if (entries.length === 0) {
    addMetaRow(body, "GeoKeys", "None found");
    return;
  }
  for (const [name, value] of entries) {
    const text = typeof value === "string" ? value.replace(/\0+$/g, "").trim() : String(value);
    addMetaRow(body, name, text.length > 120 ? `${text.slice(0, 117)}...` : text);
  }
}

function renderSpatialSection(body: HTMLElement, ifd: GeoTiffIfd): void {
  const keys = ifd.geoKeys;
  addMetaRow(body, "CRS", crsLabel(keys) ?? "None (not georeferenced)");
  addMetaRow(body, "Model Type", MODEL_LABELS[ifd.modelType]);
  if (keys.epsg !== null) addMetaRow(body, "EPSG", String(keys.epsg));
  if (keys.citation !== null) addMetaRow(body, "Citation", keys.citation);
  if (keys.angularUnits !== null) addMetaRow(body, "Angular Units", keys.angularUnits);
  if (keys.linearUnits !== null) addMetaRow(body, "Linear Units", keys.linearUnits);
  addMetaRow(body, "Pixel Interpretation", keys.pixelIsPoint ? "PixelIsPoint" : "PixelIsArea");
  if (ifd.georeferenceInherited) addMetaRow(body, "Georeference", "Inherited from full-resolution IFD");
  addRawKeys(body, keys);
}

function renderAffineSection(body: HTMLElement, ifd: GeoTiffIfd): void {
  const t = ifd.transform;
  if (t === null) {
    addMetaRow(body, "Transform", "None (no ModelTiepoint/ModelTransformation tags)");
    return;
  }
  addMetaRow(body, "X =", `${fmt(t.a)} * col + ${fmt(t.b)} * row + ${fmt(t.c)}`);
  addMetaRow(body, "Y =", `${fmt(t.d)} * col + ${fmt(t.e)} * row + ${fmt(t.f)}`);
  addMetaRow(body, "Pixel Origin", "top-left pixel centre, 0-based");
  const bounds = ifd.bounds;
  if (bounds !== null) {
    addMetaRow(body, "Min X / Y", `${fmt(bounds[0], 8)}, ${fmt(bounds[1], 8)}`);
    addMetaRow(body, "Max X / Y", `${fmt(bounds[2], 8)}, ${fmt(bounds[3], 8)}`);
  }
}

/** Render the selected IFD's GeoTIFF metadata into the cards pane. */
export function renderGeoTiffMetadata(
  container: HTMLElement,
  info: FormatInfo,
  summary: GeoTiffSummary,
  selectedIfdIndex = 0,
): void {
  container.replaceChildren();
  const ifd = summary.ifds[selectedIfdIndex] ?? summary.ifds[0];
  if (ifd === undefined) return;
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", summary.isGeoTiff ? "GeoTIFF" : "TIFF");
  addMetaRow(
    container, "Dimensions",
    `${ifd.width} × ${ifd.height} px${ifd.role === "overview" ? " (overview)" : ""}`,
  );
  addMetaRow(container, "IFDs", `${summary.ifds.length} total · showing IFD ${ifd.index}`);
  addMetaRow(container, "Bands", `${ifd.samplesPerPixel} in this IFD · ${summary.bands} total`);
  addMetaRow(container, "Data Type", ifd.dataType);
  addMetaRow(
    container, "Compression",
    `${ifd.compression}${ifd.tiled ? ` · tiled ${ifd.blockWidth} × ${ifd.blockHeight}` : ""}`,
  );
  addMetaRow(container, "CRS", crsLabel(ifd.geoKeys) ?? "None");
  addMetaRow(container, "NoData", ifd.gdalNoDataText ?? "None");
  addMetaRow(container, "Reason", info.reason);

  renderSpatialSection(addSection(container, "Spatial Reference / GeoKeys", true), ifd);
  renderAffineSection(addSection(container, "Affine Transform", true), ifd);
  const tagsBody = addSection(container, "TIFF Tags", false);
  for (const tag of ifd.tags) addMetaRow(tagsBody, tag.name, tag.value);
}
