/**
 * Thin shell wiring for Task 2.5b: palette commands, diagnostics trigger,
 * shareable view-state, toast feedback, and modal coordination.
 */
import { TOOLS, parseHashRoute, type SampleSpec, type ToolSpec } from "./toolRegistry";
import type { TabRecord } from "./tabModel";
import type { FormatInfo } from "./workerManager";
import { createCommandPalette, type CommandItem } from "../viewers/commandPalette";
import { closeDiagnosticsModal, openDiagnosticsModal } from "../viewers/diagnosticsModal";
import { createDiagnosticSnapshot, type DiagnosticSnapshot } from "../utils/diagnosticsReport";
import {
  decodeViewStateHash, encodeViewStateHash,
  type OrbitKitViewState, type ViewRoute, type ViewTheme,
} from "../utils/viewState";
import type { PaneLayoutCommands } from "./paneLayout";

export interface ShellExtrasOptions {
  errorBanner: HTMLElement; errorDismiss: HTMLButtonElement;
  paletteButton: HTMLElement | null; themeToggle: HTMLButtonElement;
  openFile(file: File): void | Promise<void>; openPicker(tool: ToolSpec | null): void;
  navigate(hash: string): void; getTabs(): readonly TabRecord[];
  getActiveTabId(): string | null; activateTab(id: string): void; closeTab(id: string): void;
  paneLayout?: PaneLayoutCommands;
}

export interface ShellExtras {
  noteFile(file: File): void; noteInfo(info: FormatInfo): void; noteError(message: string): void;
}
const SAMPLE_LABELS: Record<string, string> = {
  starfield: "Try Star field (FITS)", "kepler-lightcurve": "Try Light curve (FITS)",
  "asteroid-taxonomy": "Try Asteroid taxonomy (ECSV)", "gaia-catalog": "Try Gaia catalog (CSV)",
  "gaia-nearby": "Try Gaia nearby stars (Parquet)",
  "vizier-clusters": "Try VizieR clusters (VOTable)",
  "crater-dem": "Try Crater DEM (GeoTIFF)",
  "solar-cube": "Try Solar active region (HDF5)",
  "climate-series": "Try Climate series (NetCDF)",
};

function getCurrentTheme(): ViewTheme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function initConnectivityStatus(): void {
  const status = document.getElementById("connectivity-status");
  const label = document.getElementById("connectivity-text");
  if (status === null || label === null) return;
  const render = (): void => {
    const online = navigator.onLine;
    status.classList.toggle("is-offline", !online);
    label.textContent = online ? "LOCAL-ONLY · OFFLINE READY" : "LOCAL-ONLY · WORKING OFFLINE";
    status.title = online
      ? "Online. Files and commands stay on this device."
      : "Offline. Local files and cached views still work.";
  };
  window.addEventListener("online", render);
  window.addEventListener("offline", render);
  render();
}

export function createShellExtras(options: ShellExtrasOptions): ShellExtras {
  let lastFileName = ""; let lastFileSize = 0;
  let lastFormat = "UNKNOWN"; let lastReason = "No file has been routed yet.";
  let lastError = "No error recorded.";
  let toastTimer: number | undefined;

  const toast = document.createElement("div");
  toast.className = "shell-toast";
  toast.setAttribute("role", "status"); toast.setAttribute("aria-live", "polite");
  toast.hidden = true;
  document.body.appendChild(toast);

  function showToast(message: string): void {
    toast.textContent = message;
    toast.hidden = false;
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; toastTimer = undefined; }, 2600);
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Permission or insecure context: fall through to the selection fallback.
    }
    try {
      const proxy = document.createElement("textarea");
      proxy.className = "clipboard-proxy";
      proxy.value = text;
      proxy.setAttribute("readonly", "");
      document.body.appendChild(proxy);
      proxy.select();
      const ok = document.execCommand("copy");
      proxy.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function applyTheme(theme: ViewTheme): void {
    if (getCurrentTheme() !== theme) options.themeToggle.click();
  }

  function currentRoute(): ViewRoute {
    const parsed = parseHashRoute(window.location.hash);
    if (parsed.kind === "dashboard") return "#/";
    const route = `#/${parsed.toolId}` as ViewRoute;
    return decodeViewStateHash(route).route;
  }

  function currentViewState(): OrbitKitViewState {
    return { version: 1, route: currentRoute(), theme: getCurrentTheme() };
  }

  function applyHashTheme(): void {
    try {
      const decoded = decodeViewStateHash(window.location.hash);
      if (decoded.theme !== undefined) applyTheme(decoded.theme);
    } catch {
      // Malformed hashes must never break startup or navigation.
    }
  }

  function buildSnapshot(): DiagnosticSnapshot {
    return createDiagnosticSnapshot({
      fileName: lastFileName, fileSize: lastFileSize, format: lastFormat,
      routerReason: lastReason, errorMessage: lastError,
      activeRoute: window.location.hash || "#/",
      online: navigator.onLine, userAgent: navigator.userAgent,
    });
  }

  function openDiagnostics(focusViewState = false): void {
    palette.close();
    closeDiagnosticsModal();
    openDiagnosticsModal({
      snapshot: buildSnapshot(),
      getViewState: currentViewState,
      onApplyViewState: (state) => {
        applyTheme(state.theme);
        options.navigate(state.route);
        showToast("View state applied");
      },
      copyText, notify: showToast, focusViewState,
    });
  }

  async function openSample(sample: SampleSpec): Promise<void> {
    try {
      const response = await fetch(sample.url);
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      const blob = await response.blob();
      const file = new File([blob], sample.fileName, {
        type: blob.type || sample.mimeType || "application/octet-stream",
      });
      await options.openFile(file);
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      showToast(`Could not load ${sample.label}: ${detail}`);
    }
  }

  async function copyShareLink(): Promise<void> {
    const link = `${window.location.origin}${window.location.pathname}` +
      encodeViewStateHash(currentViewState());
    const ok = await copyText(link);
    showToast(ok ? "Shareable view-state link copied" : "Could not copy shareable link");
  }

  function runLayoutCommand(run: () => void): void {
    if (!document.body.classList.contains("is-dashboard")) run();
  }

  function buildCommands(): CommandItem[] {
    const commands: CommandItem[] = [
      { id: "nav-dashboard", label: "Go to Dashboard", category: "Navigation", keywords: "home start", run: () => options.navigate("#/") },
      { id: "nav-fits", label: "Open FITS Inspector", category: "Navigation", keywords: "fits image spectrum cube wcs", run: () => options.navigate("#/fits") },
      { id: "nav-ecsv", label: "Open ECSV Explorer", category: "Navigation", keywords: "ecsv table astropy", run: () => options.navigate("#/tables") },
      { id: "nav-csv", label: "Open CSV / TSV Explorer", category: "Navigation", keywords: "csv tsv tab table delimited", run: () => options.navigate("#/tables") },
      { id: "nav-parquet", label: "Open Parquet Explorer", category: "Navigation", keywords: "parquet pq snappy columnar", run: () => options.navigate("#/parquet") },
      { id: "nav-votable", label: "Open VOTable Inspector", category: "Navigation", keywords: "votable vot xml vizier catalog", run: () => options.navigate("#/votable") },
      { id: "nav-geotiff", label: "Open GeoTIFF Viewer", category: "Navigation", keywords: "geotiff tif tiff dem terrain raster epsg crs", run: () => options.navigate("#/geotiff") },
      { id: "nav-hdf5", label: "Open HDF5 Explorer", category: "Navigation", keywords: "hdf5 h5 cube hierarchy groups", run: () => options.navigate("#/hdf5") },
      { id: "nav-netcdf", label: "Open NetCDF Explorer", category: "Navigation", keywords: "netcdf nc cdf classic nc4 climate", run: () => options.navigate("#/netcdf") },
      { id: "open-local", label: "Open local file…", category: "Open / Samples", keywords: "browse picker upload drop", run: () => options.openPicker(null) },
    ];
    for (const tool of TOOLS) {
      for (const sample of tool.samples) {
        commands.push({
          id: `sample-${sample.id}`, label: SAMPLE_LABELS[sample.id] ?? `Try ${sample.label}`,
          category: "Open / Samples", keywords: `sample example ${sample.fileName} ${tool.title}`,
          run: () => { void openSample(sample); },
        });
      }
    }
    const tabs = options.getTabs();
    for (const tab of tabs) {
      commands.push({
        id: `tab-switch-${tab.id}`, label: `Switch to ${tab.label}`, category: "Tabs",
        keywords: `tab switch ${tab.fileName} ${tab.formatLabel} ${tab.summary}`,
        run: () => options.activateTab(tab.id),
      });
    }
    if (tabs.length > 0) {
      const activeId = options.getActiveTabId();
      if (activeId !== null) {
        commands.push({ id: "tab-close-active", label: "Close active tab", category: "Tabs", keywords: "close remove tab", run: () => options.closeTab(activeId) });
      }
      const ids = tabs.map((tab) => tab.id);
      commands.push({ id: "tab-close-all", label: "Close all tabs", category: "Tabs", keywords: "close remove all tabs", run: () => { for (const id of ids) options.closeTab(id); } });
    }
    const nextTheme = getCurrentTheme() === "dark" ? "Light" : "Dark";
    commands.push(
      { id: "toggle-files-sidebar", label: "Toggle Files Sidebar", category: "Appearance & Tools", keywords: "sidebar pane files layout collapse resize", run: () => runLayoutCommand(() => options.paneLayout?.toggle("left")) },
      { id: "toggle-metadata-sidebar", label: "Toggle Metadata Sidebar", category: "Appearance & Tools", keywords: "sidebar pane metadata layout collapse resize", run: () => runLayoutCommand(() => options.paneLayout?.toggle("right")) },
      { id: "reset-workspace-layout", label: "Reset Workspace Layout", category: "Appearance & Tools", keywords: "sidebar pane layout reset widths workspace restore", run: () => runLayoutCommand(() => options.paneLayout?.resetAll()) },
      { id: "toggle-theme", label: `Toggle ${nextTheme} theme`, category: "Appearance & Tools", keywords: "theme dark light appearance color", run: () => options.themeToggle.click() },
      { id: "open-diagnostics", label: "Open Diagnostics (\"Why won't it open?\")", category: "Appearance & Tools", keywords: "diagnostics troubleshooting error bug report", run: () => openDiagnostics() },
      { id: "copy-link", label: "Copy shareable view-state link", category: "Appearance & Tools", keywords: "share url link view state", run: () => { void copyShareLink(); } },
      { id: "viewstate-json", label: "Export / Import view-state JSON", category: "Appearance & Tools", keywords: "share state json export import restore", run: () => openDiagnostics(true) },
    );
    return commands;
  }

  const palette = createCommandPalette({
    getCommands: buildCommands,
    beforeOpen: () => closeDiagnosticsModal(),
  });

  const whyButton = document.createElement("button");
  whyButton.type = "button";
  whyButton.className = "error-diagnostics-btn";
  whyButton.textContent = "Why?";
  whyButton.title = "Why won't it open? Diagnostics";
  whyButton.setAttribute("aria-label", "Why won't it open? Open diagnostics");
  options.errorBanner.insertBefore(whyButton, options.errorDismiss);
  whyButton.addEventListener("click", () => openDiagnostics());
  options.paletteButton?.addEventListener("click", () => palette.toggle());

  applyHashTheme();
  window.addEventListener("hashchange", applyHashTheme);
  initConnectivityStatus();

  return {
    noteFile(file: File): void {
      lastFileName = file.name; lastFileSize = file.size; lastFormat = "UNKNOWN";
      lastReason = "No router reason recorded yet."; lastError = "No error recorded.";
    },
    noteInfo(info: FormatInfo): void {
      lastFileName = info.fileName; lastFileSize = info.fileSize;
      lastFormat = info.format; lastReason = info.reason;
      const error = info.fitsError ?? info.geotiffError ?? info.hierarchyError;
      if (error !== undefined) lastError = error;
    },
    noteError(message: string): void { lastError = message; },
  };
}
