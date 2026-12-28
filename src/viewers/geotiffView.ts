/**
 * GeoTIFF viewer: IFD/band sidebar, metadata, and the shared WebGL2 image
 * viewer. Decoding stays in the worker; this module only requests one band
 * preview at a time and renders top-origin pixel/geo readouts.
 */
import type { FormatInfo } from "../core/workerManager";
import { formatGeoCoordinate, previewToGeoTiffPixel } from "../parsers/geotiffGeo";
import type { GeoTiffIfd, GeoTiffSummary } from "../parsers/geotiffParser";
import type { Preview } from "../parsers/fitsPreview";
import { formatPixelValue } from "../utils/cursorReadout";
import { renderGeoTiffMetadata } from "./geotiffMetadata";
import { createImageViewer, type ImageViewer, type ReadoutFormatter } from "./imageViewer";

const PREVIEW_MAX_DIM = 1024;

export interface GeoTiffViewOptions {
  viewer: HTMLElement;
  list: HTMLElement;
  cards: HTMLElement;
  requestPreview(ifdIndex: number, bandIndex: number, maxDim: number): Promise<Preview>;
  onSelect?(entryIndex: number): void;
  onError(message: string): void;
}

export interface GeoTiffView {
  show(info: FormatInfo, summary: GeoTiffSummary): void;
  clear(): void;
}

interface Entry {
  ifdIndex: number;
  bandIndex: number;
  ifd: GeoTiffIfd;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function ifdLabel(ifd: GeoTiffIfd): string {
  if (ifd.role === "full") return `IFD ${ifd.index} (Full)`;
  if (ifd.role === "overview") return `Overview ${ifd.overviewIndex ?? 0}`;
  return `IFD ${ifd.index}`;
}

function flatten(summary: GeoTiffSummary): Entry[] {
  const entries: Entry[] = [];
  for (const ifd of summary.ifds) {
    for (let band = 0; band < ifd.samplesPerPixel; band++) {
      entries.push({ ifdIndex: ifd.index, bandIndex: band, ifd });
    }
  }
  return entries;
}

function span(className: string, text: string): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

function makeRow(
  nameText: string,
  kindText: string,
  sizeText: string,
  onClick: () => void,
): HTMLButtonElement {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "hdu-row";
  const name = span("hdu-name", nameText);
  const meta = span("hdu-meta", "");
  meta.append(span("hdu-kind", kindText));
  if (sizeText !== "") meta.append(span("hdu-size", sizeText));
  row.append(name, meta);
  row.addEventListener("click", onClick);
  return row;
}

function renderList(
  container: HTMLElement,
  entries: readonly Entry[],
  selected: number,
  onSelect: (index: number) => void,
): void {
  container.textContent = "";
  let currentIfd = -1;
  let group: HTMLElement = container;
  entries.forEach((entry, index) => {
    if (entry.ifdIndex !== currentIfd) {
      currentIfd = entry.ifdIndex;
      if (entry.ifd.samplesPerPixel > 1) {
        const heading = document.createElement("div");
        heading.className = "geotiff-ifd-heading";
        heading.textContent = `${ifdLabel(entry.ifd)} · ${entry.ifd.width} × ${entry.ifd.height}`;
        container.appendChild(heading);
        group = document.createElement("div");
        group.className = "geotiff-band-group";
        container.appendChild(group);
      } else {
        group = container;
      }
    }
    const multi = entry.ifd.samplesPerPixel > 1;
    const name = multi ? `Band ${entry.bandIndex + 1}` : ifdLabel(entry.ifd);
    const size = entry.ifd.gdalNoDataText !== null
      ? `NoData ${entry.ifd.gdalNoDataText}`
      : `${entry.ifd.width} × ${entry.ifd.height}`;
    const row = makeRow(name, entry.ifd.dataType, size, () => onSelect(index));
    row.classList.add("geotiff-entry-row");
    if (multi) row.classList.add("geotiff-band-row");
    if (index === selected) row.classList.add("selected");
    group.appendChild(row);
  });
}

/** Full-line readout for GeoTIFF: top-origin pixel coords, value and map coords. */
function makeReadoutFormatter(ifd: GeoTiffIfd, preview: Preview): ReadoutFormatter {
  const emptyGeo = formatGeoCoordinate(ifd.geoKeys, ifd.transform, null, null);
  const emptyBase = "X —  Y —  Val —";
  return (sample) => {
    if (sample === null) return emptyGeo === null ? emptyBase : `${emptyBase}  |  ${emptyGeo}`;
    const { col, row } = previewToGeoTiffPixel(
      preview.width, preview.height, ifd.width, ifd.height,
      sample.previewX, sample.previewY,
    );
    const base = `X ${col + 1}  Y ${row + 1}  Val ${formatPixelValue(sample.value)}`;
    const geo = formatGeoCoordinate(ifd.geoKeys, ifd.transform, col, row);
    return geo === null ? base : `${base}  |  ${geo}`;
  };
}

export function createGeoTiffView(options: GeoTiffViewOptions): GeoTiffView {
  let info: FormatInfo | null = null;
  let summary: GeoTiffSummary | null = null;
  let entries: Entry[] = [];
  let imageViewer: ImageViewer | null = null;
  let imageHost: HTMLElement | null = null;
  let status: HTMLParagraphElement | null = null;
  let token = 0;

  function clear(): void {
    token++;
    imageViewer?.dispose();
    imageViewer = null;
    imageHost = null;
    status = null;
    info = null;
    summary = null;
    entries = [];
    options.viewer.textContent = "";
    options.list.textContent = "";
    options.cards.textContent = "";
  }

  function loadEntry(index: number): void {
    if (info === null || summary === null) return;
    const entry = entries[index];
    if (entry === undefined || imageHost === null || status === null) return;
    const current = ++token;
    options.onSelect?.(index);
    renderList(options.list, entries, index, loadEntry);
    renderGeoTiffMetadata(options.cards, info, summary, entry.ifdIndex);
    const label = entry.ifd.samplesPerPixel > 1
      ? `${ifdLabel(entry.ifd)} · Band ${entry.bandIndex + 1}`
      : ifdLabel(entry.ifd);
    status.textContent = `Loading ${label}...`;
    options.requestPreview(entry.ifdIndex, entry.bandIndex, PREVIEW_MAX_DIM).then(
      (preview) => {
        if (current !== token || imageHost === null || status === null) return;
        status.textContent = "";
        (imageViewer ??= createImageViewer()).render(
          imageHost, preview, [], label, makeReadoutFormatter(entry.ifd, preview),
        );
      },
      (error: unknown) => {
        if (current !== token || imageHost === null || status === null) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        status.textContent = `Could not decode ${label}: ${message}`;
        imageHost.textContent = "";
        options.onError(message);
      },
    );
  }

  function show(nextInfo: FormatInfo, nextSummary: GeoTiffSummary): void {
    clear();
    info = nextInfo;
    summary = nextSummary;
    entries = flatten(nextSummary);
    if (entries.length === 0) {
      status = document.createElement("p");
      status.className = "hdu-summary";
      status.textContent = "No image bands found in this TIFF file.";
      options.viewer.appendChild(status);
      return;
    }
    const root = document.createElement("div");
    root.className = "geotiff-view";
    status = document.createElement("p");
    status.className = "geotiff-status";
    imageHost = document.createElement("div");
    imageHost.className = "geotiff-image-host";
    root.append(status, imageHost);
    options.viewer.appendChild(root);
    loadEntry(0);
  }

  return { show, clear };
}
