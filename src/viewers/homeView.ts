/**
 * Home view for OrbitKit: bundled example datasets, file drop / open entry
 * points, supported-format summary, and local-only status. DOM is created with
 * createElement + textContent only.
 */

export interface HomeViewOptions {
  container: HTMLElement;
  onPickFile(): void;
  onOpenFile(file: File): void;
}

export interface HomeView {
  element: HTMLElement;
  setDropActive(active: boolean): void;
  dispose(): void;
}

interface SampleDataset {
  label: string;
  detail: string;
  url: string;
  fileName: string;
}

const SAMPLES: readonly SampleDataset[] = [
  { label: "Star field (FITS + WCS)", detail: "64×64 float image with sky coordinates", url: "./samples/starfield_wcs.fits", fileName: "starfield_wcs.fits" },
  { label: "Light curve (FITS table + image)", detail: "Kepler-like BINTABLE, header-only primary, aperture image", url: "./samples/kepler_lightcurve.fits", fileName: "kepler_lightcurve.fits" },
  { label: "Gaia catalog (CSV)", detail: "25 synthetic stars with missing radial velocities", url: "./samples/gaia_catalog.csv", fileName: "gaia_catalog.csv" },
];

const ONLINE_TEXT = "Local-only · Offline ready";
const OFFLINE_TEXT = "Local-only · Working offline";
const FORMATS = [
  "FITS images (2D)", "3D FITS cubes", "1D FITS spectra",
  "FITS tables (BINTABLE / TABLE)", "Gzip-compressed FITS (.fits.gz)",
  "CSV and TSV tables",
];

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K, className: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildFormats(): HTMLUListElement {
  const list = make("ul", "home-formats");
  for (const format of FORMATS) list.appendChild(make("li", "", format));
  return list;
}

/** Mount the Home view in container and return its lifecycle handle. */
export function createHomeView(options: HomeViewOptions): HomeView {
  const controller = new AbortController();
  let disposed = false;
  let busy = false;

  const root = make("section", "home-view");
  root.setAttribute("aria-labelledby", "home-title");

  const hero = make("div", "home-hero");
  const headingRow = make("div", "home-heading-row");
  const title = make("h1", "home-title", "OrbitKit");
  title.id = "home-title";
  const status = make("span", "home-status-pill");
  status.setAttribute("role", "status");
  headingRow.append(title, status);
  const promise = make("p", "home-promise",
    "Inspect scientific and tabular data files locally in your browser. Nothing is uploaded.");
  hero.append(headingRow, promise);

  const dropzone = make("div", "home-dropzone");
  const dropTitle = make("p", "home-drop-title", "Drop a FITS, CSV, or TSV file here");
  const dropHint = make("p", "home-drop-hint",
    "Files stay on this device and are parsed inside this browser tab.");
  const openButton = make("button", "home-open-btn", "Open file…");
  openButton.type = "button";
  openButton.addEventListener("click", () => options.onPickFile());
  dropzone.addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Node && openButton.contains(target)) return;
    options.onPickFile();
  });
  dropzone.append(dropTitle, dropHint, openButton);

  const samplesSection = make("section", "home-section");
  samplesSection.setAttribute("aria-labelledby", "home-samples-title");
  const samplesHead = make("div", "home-section-head");
  const samplesTitle = make("h2", "home-section-title", "Try an example");
  samplesTitle.id = "home-samples-title";
  const sampleStatus = make("span", "home-sample-status");
  sampleStatus.setAttribute("role", "status");
  sampleStatus.setAttribute("aria-live", "polite");
  samplesHead.append(samplesTitle, sampleStatus);
  const sampleList = make("div", "home-samples");
  const sampleError = make("p", "home-sample-error");
  sampleError.setAttribute("role", "alert");
  sampleError.hidden = true;
  const sampleButtons: HTMLButtonElement[] = [];

  const setBusy = (next: boolean, message = ""): void => {
    busy = next;
    samplesSection.setAttribute("aria-busy", String(next));
    sampleStatus.textContent = message;
    for (const button of sampleButtons) button.disabled = next;
  };

  const loadSample = async (sample: SampleDataset): Promise<void> => {
    if (busy || disposed) return;
    sampleError.hidden = true;
    sampleError.textContent = "";
    setBusy(true, `Loading ${sample.fileName}…`);
    try {
      const response = await fetch(sample.url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }
      const blob = await response.blob();
      if (disposed) return;
      const file = new File([blob], sample.fileName, { type: blob.type || "application/octet-stream" });
      options.onOpenFile(file);
    } catch (error) {
      if (disposed) return;
      const detail = error instanceof Error ? error.message : String(error);
      setBusy(false);
      sampleError.textContent = `Could not load ${sample.label}: ${detail}. ` +
        "Check your connection or open a local file instead.";
      sampleError.hidden = false;
    }
  };

  for (const sample of SAMPLES) {
    const button = make("button", "home-sample");
    button.type = "button";
    button.append(
      make("span", "home-sample-title", sample.label),
      make("span", "home-sample-detail", sample.detail),
      make("span", "home-sample-file", sample.fileName),
    );
    button.addEventListener("click", () => void loadSample(sample));
    sampleButtons.push(button);
    sampleList.appendChild(button);
  }
  samplesSection.append(samplesHead, sampleList, sampleError);

  const formatsSection = make("section", "home-section");
  formatsSection.append(make("h2", "home-section-title", "Supported formats"), buildFormats());
  root.append(hero, dropzone, samplesSection, formatsSection);

  const renderConnectivity = (): void => {
    const online = navigator.onLine;
    status.textContent = online ? ONLINE_TEXT : OFFLINE_TEXT;
    status.classList.toggle("is-offline", !online);
    status.title = online
      ? "Online. Your files are still processed only on this device."
      : "Offline. Local files and cached views still work.";
  };
  window.addEventListener("online", renderConnectivity, { signal: controller.signal });
  window.addEventListener("offline", renderConnectivity, { signal: controller.signal });
  renderConnectivity();

  options.container.textContent = "";
  options.container.appendChild(root);

  return {
    element: root,
    setDropActive(active: boolean): void {
      dropzone.classList.toggle("is-dragover", active);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      controller.abort();
      root.remove();
    },
  };
}

/**
 * Install one window-level file drop handler for the app. Any number of files
 * in one drop opens the first; non-file drags are left to the browser.
 */
export function installWindowFileDrop(
  onFile: (file: File) => void,
  getHome: () => HomeView | null,
): void {
  let depth = 0;
  const hasFiles = (event: DragEvent): boolean =>
    event.dataTransfer !== null && Array.from(event.dataTransfer.types).includes("Files");
  const setActive = (active: boolean): void => getHome()?.setDropActive(active);

  window.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    depth += 1;
    setActive(true);
  });
  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer !== null) event.dataTransfer.dropEffect = "copy";
    setActive(true);
  });
  window.addEventListener("dragleave", () => {
    if (depth === 0) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) setActive(false);
  });
  window.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth = 0;
    setActive(false);
    const file = event.dataTransfer?.files[0];
    if (file !== undefined) onFile(file);
  });
}
