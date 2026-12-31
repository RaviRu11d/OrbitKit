/**
 * Tool launch view helpers: a tool-scoped drop zone, bundled sample cards,
 * and the shared sample fetch loader used by the Dashboard and tool launch
 * views. DOM is created with createElement + textContent only.
 */
import type { SampleSpec, ToolId, ToolSpec } from "../core/toolRegistry";

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== "") node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export interface SampleLoader {
  load(sample: SampleSpec): void;
  register(button: HTMLButtonElement): void;
  dispose(): void;
}

/** Fetches bundled samples as local File objects; one busy load at a time. */
export function createSampleLoader(
  onOpenFile: (file: File) => void,
  status: HTMLElement,
  error: HTMLElement,
): SampleLoader {
  const controller = new AbortController();
  const buttons: HTMLButtonElement[] = [];
  let busy = false;
  let disposed = false;

  const setBusy = (next: boolean, message = ""): void => {
    busy = next;
    status.textContent = message;
    for (const button of buttons) button.disabled = next;
  };

  const load = (sample: SampleSpec): void => {
    if (busy || disposed) return;
    error.hidden = true;
    error.textContent = "";
    setBusy(true, `Loading ${sample.fileName}…`);
    fetch(sample.url, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
        }
        return response.blob();
      })
      .then((blob) => {
        if (disposed) return;
        const file = new File([blob], sample.fileName, {
          type: blob.type || sample.mimeType || "application/octet-stream",
        });
        onOpenFile(file);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        const detail = cause instanceof Error ? cause.message : String(cause);
        setBusy(false);
        error.textContent = `Could not load ${sample.label}: ${detail}. ` +
          "Check your connection or open a local file instead.";
        error.hidden = false;
      });
  };

  return {
    load,
    register(button: HTMLButtonElement): void {
      buttons.push(button);
      if (busy) button.disabled = true;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      controller.abort();
    },
  };
}

export function createSampleCard(
  sample: SampleSpec,
  loader: SampleLoader,
): HTMLButtonElement {
  const button = make("button", "home-sample");
  button.type = "button";
  button.append(
    make("span", "home-sample-title", sample.label),
    make("span", "home-sample-detail", sample.subtitle),
    make("span", "home-sample-file", sample.fileName),
  );
  button.addEventListener("click", () => loader.load(sample));
  loader.register(button);
  return button;
}

export function createSampleChip(
  sample: SampleSpec,
  loader: SampleLoader,
): HTMLButtonElement {
  const button = make("button", "tool-sample-chip", sample.label);
  button.type = "button";
  button.title = `${sample.subtitle} (${sample.fileName})`;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    loader.load(sample);
  });
  loader.register(button);
  return button;
}

const DROP_TITLES: Record<ToolId, string> = {
  fits: "Drop a FITS file here",
  geotiff: "Drop a GeoTIFF file here",
  ecsv: "Drop an ECSV file here",
  csv: "Drop a CSV or TSV file here",
  parquet: "Drop a Parquet file here",
  votable: "Drop a VOTable file here",
  hdf5: "Drop an HDF5 file here",
  netcdf: "Drop a NetCDF file here",
};

const PICK_LABELS: Record<ToolId, string> = {
  fits: "Open FITS file…",
  geotiff: "Open GeoTIFF file…",
  ecsv: "Open ECSV file…",
  csv: "Open CSV / TSV file…",
  parquet: "Open Parquet file…",
  votable: "Open VOTable file…",
  hdf5: "Open HDF5 file…",
  netcdf: "Open NetCDF file…",
};

export interface ToolLaunchOptions {
  tool: ToolSpec;
  onPickFile(tool: ToolSpec): void;
  onOpenFile(file: File): void;
  onBack(): void;
  registerCleanup(cleanup: () => void): void;
}

export interface ToolLaunchContent {
  element: HTMLElement;
  dropzone: HTMLElement;
}

export function createToolLaunchView(options: ToolLaunchOptions): ToolLaunchContent {
  const { tool } = options;
  const root = make("section", "home-view tool-launch");
  root.setAttribute("aria-labelledby", "tool-launch-title");

  const back = make("button", "tool-back-btn", "← All tools");
  back.type = "button";
  back.addEventListener("click", options.onBack);

  const heading = make("div", "tool-launch-head");
  const title = make("h1", "tool-launch-title", tool.title);
  title.id = "tool-launch-title";
  const tagline = make("p", "tool-launch-tagline", tool.tagline);
  heading.append(back, title, tagline);

  const dropzone = make("div", "home-dropzone");
  const dropTitle = make("p", "home-drop-title", DROP_TITLES[tool.id]);
  const dropHint = make("p", "home-drop-hint",
    "Files stay on this device. Other supported formats auto-route to the right tool.");
  const openButton = make("button", "home-open-btn", PICK_LABELS[tool.id]);
  openButton.type = "button";
  openButton.addEventListener("click", (event) => {
    event.stopPropagation();
    options.onPickFile(tool);
  });
  dropzone.addEventListener("click", () => options.onPickFile(tool));
  dropzone.append(dropTitle, dropHint, openButton);

  const samplesSection = make("section", "home-section");
  samplesSection.setAttribute("aria-label", "Try an example");
  const head = make("div", "home-section-head");
  const samplesTitle = make("h2", "home-section-title", "Try an example");
  const sampleStatus = make("span", "home-sample-status");
  sampleStatus.setAttribute("role", "status");
  sampleStatus.setAttribute("aria-live", "polite");
  head.append(samplesTitle, sampleStatus);
  const list = make("div", "home-samples");
  const error = make("p", "home-sample-error");
  error.setAttribute("role", "alert");
  error.hidden = true;

  const loader = createSampleLoader(options.onOpenFile, sampleStatus, error);
  options.registerCleanup(() => loader.dispose());
  for (const sample of tool.samples) list.appendChild(createSampleCard(sample, loader));
  samplesSection.append(head, list, error);

  root.append(heading, dropzone, samplesSection);
  return { element: root, dropzone };
}
