/**
 * Per-tab session ownership: each open tab owns its WorkerManager, its own
 * hduView (including its own image viewer/WebGL canvas), and three mounted
 * host elements (viewer, file tree, metadata cards). Switching tabs only
 * toggles host `hidden` so viewers stay attached and keep layout/observer
 * state; closing a tab disposes the worker, viewer resources, and DOM.
 */
import type { Preview } from "../parsers/fitsPreview";
import { WorkerManager, type FormatInfo } from "./workerManager";
import { createHduView, type HduView } from "../viewers/hduView";

export interface TabHostPanes {
  viewer: HTMLElement;
  list: HTMLElement;
  cards: HTMLElement;
}

export interface ScrollSnapshot {
  element: HTMLElement;
  top: number;
  left: number;
}

export interface TabSession {
  readonly id: string;
  readonly manager: WorkerManager;
  readonly hduView: HduView;
  readonly viewerHost: HTMLElement;
  readonly listHost: HTMLElement;
  readonly cardsHost: HTMLElement;
  info: FormatInfo | null;
  error: string | null;
  disposed: boolean;
  rendered: boolean;
  selectedHdu: number;
  scroll: ScrollSnapshot[];
  reportError(message: string): void;
}

export interface TabSessionHooks {
  onError(session: TabSession, message: string): void;
}

function makeHost(className: string): HTMLElement {
  const host = document.createElement("div");
  host.className = `tab-host ${className}`;
  host.hidden = true;
  return host;
}

export function createTabSession(
  id: string,
  panes: TabHostPanes,
  hooks: TabSessionHooks,
): TabSession {
  const viewerHost = makeHost("tab-viewer-host");
  const listHost = makeHost("tab-list-host");
  const cardsHost = makeHost("tab-cards-host");
  panes.viewer.appendChild(viewerHost);
  panes.list.appendChild(listHost);
  panes.cards.appendChild(cardsHost);

  const manager = new WorkerManager();
  let cachedPreview: { key: string; preview: Preview } | null = null;
  const ref: { session: TabSession | null } = { session: null };
  const requestPreview = (
    hduIndex: number,
    maxDim: number,
    slice?: number,
  ): Promise<Preview> => {
    const key = `${hduIndex}:${slice ?? 0}`;
    if (cachedPreview?.key === key) return Promise.resolve(cachedPreview.preview);
    return manager.requestPreview(hduIndex, maxDim, slice).then((preview) => {
      if (slice === undefined || slice === 0) cachedPreview = { key, preview };
      return preview;
    });
  };
  const hduView = createHduView({
    viewer: viewerHost,
    list: listHost,
    cards: cardsHost,
    requestPreview,
    workerManager: manager,
    onSelect: (index) => {
      if (ref.session !== null) ref.session.selectedHdu = index;
    },
    onError: (message) => {
      const owner = ref.session;
      if (owner !== null && !owner.disposed) hooks.onError(owner, message);
    },
  });

  const session: TabSession = {
    id,
    manager,
    hduView,
    viewerHost,
    listHost,
    cardsHost,
    info: null,
    error: null,
    disposed: false,
    rendered: false,
    selectedHdu: 0,
    scroll: [],
    reportError: (message) => {
      if (ref.session === null) return;
      ref.session.error = message;
      hooks.onError(ref.session, message);
    },
  };
  ref.session = session;
  return session;
}

function hostsOf(session: TabSession): HTMLElement[] {
  return [session.viewerHost, session.listHost, session.cardsHost];
}

/** Snapshot scroll offsets before hiding (display:none resets scroll boxes). */
function captureScroll(session: TabSession): void {
  const saved: ScrollSnapshot[] = [];
  for (const host of hostsOf(session)) {
    if (host.hidden) continue;
    const parent = host.parentElement;
    const candidates = [
      host,
      ...(parent === null ? [] : [parent]),
      ...host.querySelectorAll<HTMLElement>("*"),
    ];
    for (const element of candidates) {
      if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
        saved.push({ element, top: element.scrollTop, left: element.scrollLeft });
      }
    }
  }
  session.scroll = saved;
}

function restoreScroll(session: TabSession): void {
  for (const { element, top, left } of session.scroll) {
    if (!element.isConnected) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
  session.scroll = [];
}

export function showTabSession(session: TabSession): void {
  if (session.disposed) return;
  for (const host of hostsOf(session)) host.hidden = false;
  if (session.info !== null && !session.rendered) {
    renderTabResult(session, session.info);
  }
  restoreScroll(session);
}

export function hideTabSession(session: TabSession): void {
  if (session.disposed) return;
  if (hostsOf(session).every((host) => host.hidden)) return;
  captureScroll(session);
  for (const host of hostsOf(session)) host.hidden = true;
}

/** Writes a plain loading/notice message into this tab's viewer host. */
export function showTabMessage(
  session: TabSession,
  text: string,
  className = "",
): void {
  session.viewerHost.textContent = "";
  const paragraph = document.createElement("p");
  if (className !== "") paragraph.className = className;
  paragraph.textContent = text;
  session.viewerHost.appendChild(paragraph);
}

/** Renders a parsed result into this tab's own hosts (never shared panes). */
export function renderTabResult(session: TabSession, info: FormatInfo): void {
  session.rendered = true;
  session.selectedHdu = 0;
  if (info.hierarchy) {
    session.hduView.showHierarchy(info, info.hierarchy);
    return;
  }
  if (info.hierarchyError) {
    session.hduView.clear();
    showTabMessage(session, "File identified, but HDF5/NetCDF parsing failed.");
    session.reportError(info.hierarchyError);
    return;
  }
  if (info.fitsError) {
    session.hduView.clear();
    showTabMessage(session, "File identified, but FITS parsing failed.");
    session.reportError(info.fitsError);
    return;
  }
  if (info.geotiff) {
    session.hduView.showGeoTiff(info, info.geotiff);
    return;
  }
  if (info.geotiffError) {
    session.hduView.clear();
    showTabMessage(session, "File identified, but GeoTIFF parsing failed.");
    session.reportError(info.geotiffError);
    return;
  }
  if (info.fits) {
    if (info.fits.hdus.length > 0) session.hduView.setHdus(info.fits.hdus);
    else {
      session.hduView.clear();
      showTabMessage(session, "No HDUs found in this file.");
    }
    return;
  }
  if (info.csv) {
    session.hduView.showCsv(info, info.csv);
    return;
  }
  if (info.votable) {
    session.hduView.showVotable(info, info.votable);
    return;
  }
  session.hduView.clear();
  if (info.reason.startsWith("gzip:")) {
    showTabMessage(session, "Gzipped FITS is not supported yet.");
    return;
  }
  showTabMessage(session, "File identified. Parsing arrives in a later phase.");
}

/** Stops the worker, clears viewers/observers, and removes this tab's hosts. */
export function disposeTabSession(session: TabSession): void {
  if (session.disposed) return;
  session.disposed = true;
  session.rendered = false;
  session.scroll = [];
  session.hduView.clear();
  for (const host of hostsOf(session)) host.remove();
  session.manager.dispose();
}

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatFileSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = unit === 0 ? String(Math.round(value)) : value.toFixed(1);
  return `${text} ${SIZE_UNITS[unit]}`;
}

export function tabFormatLabel(info: FormatInfo): string {
  if (info.hierarchy) return info.hierarchy.format === "HDF5" ? "HDF5" : "NETCDF";
  if (info.format === "HDF5") return "HDF5";
  if (info.format === "NETCDF3") return "NETCDF";
  if (info.geotiff) return "GEOTIFF";
  if (info.format === "PARQUET") return "PARQUET";
  if (info.format === "ECSV") return "ECSV";
  if (info.votable) return "VOTABLE";
  if (info.csv) return info.csv.delimiter === "\t" ? "TSV" : "CSV";
  return info.format;
}

export function tabSummary(info: FormatInfo): string {
  const size = formatFileSize(info.fileSize);
  if (info.hierarchy) {
    const groups = info.hierarchy.groupCount;
    const datasets = info.hierarchy.datasetCount;
    return `${size} · ${groups} group${groups === 1 ? "" : "s"} · ${datasets} dataset${datasets === 1 ? "" : "s"}`;
  }
  if (info.fits) {
    const count = info.fits.hdus.length;
    return `${size} · ${count} HDU${count === 1 ? "" : "s"}`;
  }
  if (info.geotiff) {
    const ifds = info.geotiff.ifds.length;
    const bands = info.geotiff.bands;
    return `${size} · ${ifds} IFD${ifds === 1 ? "" : "s"} · ${bands} band${bands === 1 ? "" : "s"}`;
  }
  if (info.csv) {
    return `${size} · ${info.csv.rowCount.toLocaleString()} rows × ${info.csv.columnCount} cols`;
  }
  if (info.votable) {
    const count = info.votable.tables.length;
    return `${size} · ${count} table${count === 1 ? "" : "s"}`;
  }
  return size;
}
