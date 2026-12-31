/**
 * v0.5 industrial instrument dashboard: a full-height workbench input column
 * beside eight distinct instrument cards grouped by data family. DOM is
 * created with createElement + textContent only.
 */
import {
  TOOLS,
  getToolById,
  type HashRoute,
  type ToolId,
  type ToolSpec,
} from "../core/toolRegistry";
import {
  createSampleLoader,
  createToolLaunchView,
  make,
  type SampleLoader,
} from "./toolLaunchView";

export interface HomeViewOptions {
  container: HTMLElement;
  route: HashRoute;
  onPickFile(tool: ToolSpec | null): void;
  onOpenFile(file: File): void;
  onNavigate(hash: string): void;
}

export interface HomeView {
  element: HTMLElement;
  setDropActive(active: boolean): void;
  dispose(): void;
}

const WORKBENCH_FORMATS = "FITS, ECSV, CSV, TSV, PARQUET, VOTABLE, GEOTIFF, HDF5, NETCDF";

const CARD_NAMES: Record<ToolId, string> = {
  fits: "FITS",
  geotiff: "GeoTIFF",
  ecsv: "ECSV",
  csv: "CSV / TSV",
  parquet: "Parquet",
  votable: "VOTable",
  hdf5: "HDF5",
  netcdf: "NetCDF",
};

const INSTRUMENT_GROUPS: ReadonlyArray<{
  title: string;
  ids: readonly ToolId[];
}> = [
  { title: "IMAGING & RASTERS", ids: ["fits", "geotiff"] },
  { title: "TABULAR CATALOGS", ids: ["ecsv", "csv", "parquet", "votable"] },
  { title: "HIERARCHICAL & ARRAYS", ids: ["hdf5", "netcdf"] },
];

function buildInstrumentCard(
  tool: ToolSpec,
  number: number,
  loader: SampleLoader,
  onNavigate: (hash: string) => void,
): HTMLElement {
  const card = make("article", "instrument-card");
  card.dataset.toolId = tool.id;
  card.tabIndex = 0;
  card.addEventListener("click", () => onNavigate(tool.route));
  card.addEventListener("keydown", (event) => {
    if (event.target !== card || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onNavigate(tool.route);
  });

  const head = make("div", "instrument-card-head");
  const index = make("span", "instrument-number", String(number).padStart(2, "0"));
  const title = make("h3", "instrument-title", CARD_NAMES[tool.id]);
  head.append(index, document.createTextNode(" "), title);

  const extensions = make("p", "instrument-extensions", tool.accept.split(",").join(" "));
  const tagline = make("p", "instrument-tagline", tool.tagline);
  tagline.title = tool.tagline;

  const foot = make("div", "instrument-card-foot");
  const route = make("span", "instrument-route", tool.route);
  const actions = make("div", "instrument-actions");

  const sample = tool.samples.find((item) => item.fileName === tool.sample) ?? tool.samples[0];
  const sampleButton = make("button", "instrument-sample-btn", "[Sample]");
  sampleButton.type = "button";
  sampleButton.title = `Load sample: ${tool.sampleLabel} (${tool.sample})`;
  sampleButton.setAttribute("aria-label", `Load ${tool.sampleLabel} sample for ${tool.title}`);
  sampleButton.addEventListener("click", (event) => {
    event.stopPropagation();
    loader.load(sample);
  });
  loader.register(sampleButton);

  const launchButton = make("button", "instrument-launch-btn", "LAUNCH →");
  launchButton.type = "button";
  launchButton.setAttribute("aria-label", `Launch ${tool.title}`);
  launchButton.addEventListener("click", (event) => {
    event.stopPropagation();
    onNavigate(tool.route);
  });
  actions.append(sampleButton, launchButton);
  foot.append(route, actions);

  card.append(head, extensions, tagline, foot);
  return card;
}

function createWorkbench(
  options: HomeViewOptions,
): { element: HTMLElement; dropzone: HTMLElement } {
  const column = make("aside", "workbench-column");
  column.setAttribute("aria-label", "Workbench input");
  const title = make("h2", "column-title workbench-title");
  const titleIndex = make("span", "column-index", "01 //");
  title.append(titleIndex, document.createTextNode(" WORKBENCH INPUT"));

  const dropzone = make("div", "home-dropzone workbench-dropzone");
  dropzone.setAttribute("role", "button");
  dropzone.tabIndex = 0;
  dropzone.setAttribute("aria-label", "Open a scientific data file");
  const openPicker = (): void => options.onPickFile(null);
  dropzone.addEventListener("click", openPicker);
  dropzone.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openPicker();
  });

  for (const corner of ["tl", "tr", "bl", "br"]) {
    const crosshair = make("span", `workbench-crosshair crosshair-${corner}`, "+");
    crosshair.setAttribute("aria-hidden", "true");
    dropzone.appendChild(crosshair);
  }

  const body = make("div", "workbench-drop-body");
  const dropTitle = make("p", "workbench-drop-title", "DROP ANY SCIENTIFIC FILE");
  const formats = make("p", "workbench-formats", WORKBENCH_FORMATS);
  const privacy = make("p", "workbench-privacy", "Parsed locally in browser · 0 bytes uploaded");
  const openButton = make("button", "workbench-open-btn", "[ Open file... ]");
  openButton.type = "button";
  openButton.addEventListener("click", (event) => {
    event.stopPropagation();
    openPicker();
  });
  body.append(dropTitle, formats, privacy, openButton);
  dropzone.appendChild(body);
  column.append(title, dropzone);
  return { element: column, dropzone };
}

function createFooter(): HTMLElement {
  const footer = make("footer", "dashboard-footer");
  const left = make(
    "p",
    "dashboard-footer-cell dashboard-footer-left",
    "SANDBOX: WebGL2 · ZERO WASM · STRICT CSP · OFFLINE PWA",
  );
  const right = make(
    "p",
    "dashboard-footer-cell dashboard-footer-right",
    "ENGINE: PURE JAVASCRIPT (ZERO WASM) · NO EXTERNAL CALLS · 100% PRIVATE",
  );
  footer.append(left, right);
  return footer;
}

function createDashboard(
  options: HomeViewOptions,
  cleanups: Array<() => void>,
): { element: HTMLElement; dropzone: HTMLElement } {
  const root = make("section", "home-view home-dashboard");
  root.setAttribute("aria-label", "OrbitKit instrument dashboard");

  const workbench = createWorkbench(options);
  const instruments = make("section", "instruments-column");
  instruments.setAttribute("aria-labelledby", "instruments-title");

  const head = make("div", "instruments-head");
  const title = make("h2", "column-title instruments-title", "INSTRUMENTS · 08 FORMATS");
  title.id = "instruments-title";
  const sampleStatus = make("span", "home-sample-status");
  sampleStatus.setAttribute("role", "status");
  sampleStatus.setAttribute("aria-live", "polite");
  const version = make("span", "instruments-version", "v0.5.0 // CORE ENGINE");
  const meta = make("div", "instruments-meta");
  meta.append(sampleStatus, version);
  head.append(title, meta);

  const sampleError = make("p", "home-sample-error");
  sampleError.setAttribute("role", "alert");
  sampleError.hidden = true;
  const loader = createSampleLoader(options.onOpenFile, sampleStatus, sampleError);
  cleanups.push(() => loader.dispose());

  instruments.appendChild(head);
  INSTRUMENT_GROUPS.forEach((group, groupIndex) => {
    const section = make("section", "instrument-group");
    const groupTitle = make("h3", "instrument-group-title", group.title);
    groupTitle.id = `instrument-group-${groupIndex}`;
    section.setAttribute("aria-labelledby", groupTitle.id);
    const grid = make("div", "instruments-grid");
    for (const id of group.ids) {
      const tool = getToolById(id);
      const number = TOOLS.findIndex((candidate) => candidate.id === id) + 1;
      grid.appendChild(buildInstrumentCard(tool, number, loader, options.onNavigate));
    }
    section.append(groupTitle, grid);
    instruments.appendChild(section);
  });
  instruments.append(sampleError);

  root.append(workbench.element, instruments, createFooter());
  return { element: root, dropzone: workbench.dropzone };
}

/** Mount the Dashboard or a tool launch view in container. */
export function createHomeView(options: HomeViewOptions): HomeView {
  const cleanups: Array<() => void> = [];
  let disposed = false;
  let root: HTMLElement;
  let dropzone: HTMLElement;

  if (options.route.kind === "tool") {
    const launch = createToolLaunchView({
      tool: getToolById(options.route.toolId),
      onPickFile: (tool) => options.onPickFile(tool),
      onOpenFile: (file) => options.onOpenFile(file),
      onBack: () => options.onNavigate("#/"),
      registerCleanup: (cleanup) => cleanups.push(cleanup),
    });
    root = launch.element;
    dropzone = launch.dropzone;
  } else {
    const dashboard = createDashboard(options, cleanups);
    root = dashboard.element;
    dropzone = dashboard.dropzone;
  }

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
      for (const cleanup of cleanups) cleanup();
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
