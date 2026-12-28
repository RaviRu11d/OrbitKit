import type { FormatInfo, WorkerManager } from "../core/workerManager";
import type { CsvMetadata } from "../parsers/csvParser";
import type { Card } from "../parsers/fitsHeader";
import type { CardSummary, HduSummary } from "../parsers/fitsParser";
import type { GeoTiffSummary } from "../parsers/geotiffParser";
import type { HierarchySummary } from "../parsers/hdf5Types";
import type { Preview } from "../parsers/fitsPreview";
import type { VotableSummary } from "../parsers/votableParser";
import {
  renderCompressedImagePanel, renderHeaderOnlyNotice, renderNotDrawableImageNotice,
} from "./compressedImageView";
import { createCubeControls, type CubeControls } from "./cubeControls";
import { createGeoTiffView, type GeoTiffView } from "./geotiffView";
import { createHdf5View, type Hdf5View } from "./hdf5View";
import { renderCards } from "./metadataPanel";
import { createImageViewer } from "./imageViewer";
import { renderSpectrum } from "./spectrumViewer";
import { renderCsvSummary } from "./tabularMetadata";
import { createVotableView, mountTableView, type TableRequests } from "./votableView";
import { renderHduList, renderHduSummary } from "./treeSidebar";
/** Largest preview side requested from the worker, in pixels. */
const PREVIEW_MAX_DIM = 1024;

export interface HduViewOptions {
  viewer: HTMLElement;
  list: HTMLElement;
  cards: HTMLElement;
  requestPreview(hduIndex: number, maxDim: number, slice?: number): Promise<Preview>;
  workerManager: TableRequests & Pick<WorkerManager, "requestSpectrum" | "requestGeoTiffRaster">;
  onSelect?(index: number): void;
  onError(message: string): void;
}

export interface HduView {
  setHdus(hdus: HduSummary[]): void;
  select(index: number): void;
  showCsv(info: FormatInfo, metadata: CsvMetadata): void;
  showVotable(info: FormatInfo, summary: VotableSummary): void;
  showGeoTiff(info: FormatInfo, summary: GeoTiffSummary): void;
  showHierarchy(info: FormatInfo, summary: HierarchySummary): void;
  clear(): void;
}
/** Rebuilds parsed header cards from the worker's plain-text summaries. */
function headerCards(summaries: readonly CardSummary[]): Card[] {
  return summaries.map((summary) => ({ keyword: summary.key, value: summary.value, comment: summary.comment, raw: "" }));
}

function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error); }
/** IMAGE HDUs drawn as a flat image: exactly two axes and a known BITPIX. */
function isDrawableImage(hdu: HduSummary): boolean { return hdu.kind === "IMAGE" && hdu.axes.length === 2 && hdu.bitpix !== null; }
function isCube(hdu: HduSummary): boolean {
  return hdu.kind === "IMAGE" && hdu.axes.length === 3 && hdu.axes[0] > 0 &&
    hdu.axes[1] > 0 && hdu.axes[2] > 0;
}
function isSpectrum(hdu: HduSummary): boolean {
  return hdu.kind === "IMAGE" && hdu.axes.length === 1 && hdu.axes[0] > 0;
}
/** BINTABLE/TABLE HDUs are rendered by the paged table viewer. */
function isTableHdu(hdu: HduSummary): boolean { return hdu.kind === "BINTABLE" || hdu.kind === "TABLE"; }

export function createHduView(options: HduViewOptions): HduView {
  let hdus: HduSummary[] = [];
  // Bumped on every selection and on clear(); stale async responses are ignored.
  let token = 0;
  // Disconnects the spectrum viewer's ResizeObserver/MutationObserver.
  let destroySpectrum: (() => void) | null = null;
  // Owned image viewer: tabs never share a canvas or swap each other's DOM.
  let imageViewer: ReturnType<typeof createImageViewer> | null = null;
  let geoTiffView: GeoTiffView | null = null;
  let hdf5View: Hdf5View | null = null;
  // VOTable multi-table controller; disposes the active table viewer.
  let destroyVotable: (() => void) | null = null;
  const renderPreview = (container: HTMLElement, preview: Preview, cards: readonly Card[], label: string): void => {
    (imageViewer ??= createImageViewer()).render(container, preview, cards, label);
  };

  function teardownSpectrum(): void { destroySpectrum?.(); destroySpectrum = null; }
  function showMessage(container: HTMLElement, className: string, text: string): void {
    container.textContent = "";
    const p = document.createElement("p");
    p.className = className;
    p.textContent = text;
    container.appendChild(p);
  }
  function clear(): void {
    token++; geoTiffView?.clear(); geoTiffView = null;
    destroyVotable?.(); destroyVotable = null;
    teardownSpectrum(); imageViewer?.dispose(); imageViewer = null;
    hdf5View?.clear(); hdf5View = null;
    hdus = [];
    options.viewer.textContent = ""; options.list.textContent = ""; options.cards.textContent = "";
  }
  function showLoading(text = "Loading image..."): void { showMessage(options.viewer, "loading", text); }
  function showText(text: string): void { showMessage(options.viewer, "hdu-summary", text); }

  /** Mount the existing Table/Plot viewer for an HDU-0-style table source. */
  function showTable(hduIndex: number, label: string, current: number): void {
    mountTableView(options, hduIndex, label, () => current === token);
  }

  /** 3D IMAGE: slice bar above a persistent image host; only the plane changes. */
  function showCube(hdu: HduSummary, current: number): void {
    showLoading("Loading cube...");
    const cards = headerCards(hdu.cards);
    const label = `${hdu.name} (HDU ${hdu.index})`;
    options.requestPreview(hdu.index, PREVIEW_MAX_DIM, 0).then(
      (first) => {
        if (current !== token) return;
        const root = document.createElement("div");
        root.className = "cube-view";
        const host = document.createElement("div");
        host.className = "cube-image-host";
        let generation = 0;
        let displayed = 0;
        let controls: CubeControls;
        const onSliceChange = (next: number): void => {
          const request = ++generation;
          options.requestPreview(hdu.index, PREVIEW_MAX_DIM, next).then(
            (preview) => {
              if (current !== token || request !== generation) return;
              displayed = next;
              // Same host => PreviewViewer stays attached and keeps all controls.
              renderPreview(host, preview, cards, label);
            },
            (error: unknown) => {
              if (current !== token || request !== generation) return;
              const message = messageOf(error);
              if (message === "superseded") return;
              controls.setSlice(displayed);
              options.onError(message);
            },
          );
        };
        controls = createCubeControls({
          depth: hdu.axes[2],
          slice: 0,
          cards,
          onSliceChange,
        });
        root.append(controls.element, host);
        options.viewer.textContent = "";
        options.viewer.appendChild(root);
        renderPreview(host, first, cards, label);
      },
      (error: unknown) => {
        if (current !== token) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        showText(`Could not load cube: ${message}`);
        options.onError(message);
      },
    );
  }

  /** 1D IMAGE: fetch the spectrum and mount the interactive plot viewer. */
  function showSpectrum(hdu: HduSummary, current: number): void {
    showLoading("Loading spectrum...");
    options.workerManager.requestSpectrum(hdu.index).then(
      (spectrum) => {
        if (current !== token) return;
        const view = renderSpectrum(
          options.viewer,
          spectrum,
          `${hdu.name} (HDU ${hdu.index})`,
        );
        destroySpectrum = view.destroy;
      },
      (error: unknown) => {
        if (current !== token) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        showText(`Could not load spectrum: ${message}`);
        options.onError(message);
      },
    );
  }

  function select(index: number): void {
    const hdu = hdus[index];
    if (hdu === undefined) return;
    token++;
    const current = token;
    options.onSelect?.(index);
    teardownSpectrum();
    renderHduList(options.list, hdus, index, select);
    renderCards(options.cards, hdu);

    // Tile-compressed images are never loaded as tables or raw pixels.
    if (hdu.kind === "COMPRESSED_IMAGE") {
      renderCompressedImagePanel(options.viewer, hdu);
      return;
    }
    if (isDrawableImage(hdu)) {
      showLoading();
      options.requestPreview(hdu.index, PREVIEW_MAX_DIM).then(
        (preview) => {
          if (current !== token) return;
          renderPreview(
            options.viewer,
            preview,
            headerCards(hdu.cards),
            `${hdu.name} (HDU ${hdu.index})`,
          );
        },
        (error: unknown) => {
          if (current !== token) return;
          const message = messageOf(error);
          if (message !== "superseded") options.onError(message);
        },
      );
      return;
    }

    if (isCube(hdu)) {
      showCube(hdu, current);
      return;
    }
    if (isSpectrum(hdu)) {
      showSpectrum(hdu, current);
      return;
    }
    if (isTableHdu(hdu)) {
      showTable(hdu.index, `${hdu.name} (HDU ${hdu.index})`, current);
      return;
    }
    if (hdu.kind === "IMAGE") {
      if (hdu.axes.length === 0) renderHeaderOnlyNotice(options.viewer);
      else renderNotDrawableImageNotice(options.viewer, hdu);
      return;
    }
    // Empty HDUs keep their current summary.
    renderHduSummary(options.viewer, hdu);
  }

  function setHdus(next: HduSummary[]): void {
    clear();
    hdus = next;
    if (hdus.length > 0) select(0);
  }

  function showCsv(info: FormatInfo, metadata: CsvMetadata): void {
    clear();
    const format = info.format === "PARQUET" ? "PARQUET" :
      info.format === "ECSV" ? "ECSV" : metadata.delimiter === "\t" ? "TSV" : "CSV";
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hdu-row selected";
    const name = document.createElement("span");
    name.className = "hdu-name";
    name.textContent = info.fileName;
    const kind = document.createElement("span");
    kind.className = "hdu-kind";
    kind.textContent = format;
    const size = document.createElement("span");
    size.className = "hdu-size";
    size.textContent =
      `${metadata.rowCount} rows x ${metadata.columnCount} columns`;
    const meta = document.createElement("span");
    meta.className = "hdu-meta";
    meta.append(kind, size);
    row.append(name, meta);
    options.list.appendChild(row);
    renderCsvSummary(options.cards, info, metadata);
    const current = ++token;
    showTable(0, info.fileName, current);
  }

  function showVotable(info: FormatInfo, summary: VotableSummary): void {
    clear();
    destroyVotable = createVotableView(options, info, summary);
  }

  function showGeoTiff(info: FormatInfo, summary: GeoTiffSummary): void {
    clear();
    geoTiffView = createGeoTiffView({
      ...options,
      requestPreview: (ifd, band, maxDim) => options.workerManager.requestGeoTiffRaster(ifd, band, maxDim),
    });
    geoTiffView.show(info, summary);
  }

  function showHierarchy(info: FormatInfo, summary: HierarchySummary): void {
    clear();
    hdf5View = createHdf5View(options);
    hdf5View.show(info, summary);
  }

  return { setHdus, select, showCsv, showVotable, showGeoTiff, showHierarchy, clear };
}
