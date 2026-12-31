/**
 * Hybrid Dashboard + tool launch views for OrbitKit: bundled example
 * datasets, universal file drop / open entry points, live tool cards,
 * an optional roadmap strip, and local-only status. DOM is created with
 * createElement + textContent only.
 */
import {
  TOOLS,
  UPCOMING_FORMATS,
  getToolById,
  type HashRoute,
  type ToolSpec,
} from "../core/toolRegistry";
import {
  createSampleChip,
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

const ONLINE_TEXT = "Local-only · Offline ready";
const OFFLINE_TEXT = "Local-only · Working offline";

function buildToolCard(
  tool: ToolSpec,
  loader: SampleLoader,
  onNavigate: (hash: string) => void,
): HTMLElement {
  const card = make("article", "tool-card");
  card.addEventListener("click", () => onNavigate(tool.route));

  const top = make("div", "tool-card-top");
  top.append(
    make("h3", "tool-card-title", tool.title),
    make("span", "tool-card-route", tool.route),
  );
  const tagline = make("p", "tool-card-tagline", tool.tagline);

  const badges = make("ul", "tool-card-badges");
  badges.setAttribute("aria-label", `${tool.title} formats and features`);
  for (const badge of tool.badges) badges.appendChild(make("li", "tool-badge", badge));

  const quick = make("div", "tool-card-quick");
  quick.append(make("span", "tool-card-quick-label", "Quick try"));
  const chips = make("div", "tool-card-chips");
  for (const sample of tool.samples) chips.appendChild(createSampleChip(sample, loader));
  quick.appendChild(chips);

  const openButton = make("button", "tool-open-btn", "Open tool →");
  openButton.type = "button";
  openButton.setAttribute("aria-label", `Open ${tool.title}`);
  openButton.addEventListener("click", (event) => {
    event.stopPropagation();
    onNavigate(tool.route);
  });

  card.append(top, tagline, badges, quick, openButton);
  return card;
}

function createDashboard(
  options: HomeViewOptions,
  controller: AbortController,
  cleanups: Array<() => void>,
): { element: HTMLElement; dropzone: HTMLElement } {
  const root = make("section", "home-view home-dashboard");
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

  const dropzone = make("div", "home-dropzone home-dropbar");
  const dropCopy = make("div", "home-dropbar-copy");
  dropCopy.append(
    make(
      "p",
      "home-drop-title",
      "Drop any FITS, ECSV, CSV, TSV, Parquet, VOTable, GeoTIFF, or HDF5 / NetCDF file here",
    ),
    make("p", "home-drop-hint", "Parsed locally in this browser tab. Nothing is uploaded."),
  );
  const openButton = make("button", "home-open-btn", "Open file…");
  openButton.type = "button";
  openButton.addEventListener("click", (event) => {
    event.stopPropagation();
    options.onPickFile(null);
  });
  dropzone.addEventListener("click", () => options.onPickFile(null));
  dropzone.append(dropCopy, openButton);

  const toolsSection = make("section", "home-section");
  toolsSection.setAttribute("aria-labelledby", "home-tools-title");
  const toolsHead = make("div", "home-section-head");
  const toolsTitle = make("h2", "home-section-title", "Tools");
  toolsTitle.id = "home-tools-title";
  const sampleStatus = make("span", "home-sample-status");
  sampleStatus.setAttribute("role", "status");
  sampleStatus.setAttribute("aria-live", "polite");
  toolsHead.append(toolsTitle, sampleStatus);
  const sampleError = make("p", "home-sample-error");
  sampleError.setAttribute("role", "alert");
  sampleError.hidden = true;

  const loader = createSampleLoader(options.onOpenFile, sampleStatus, sampleError);
  cleanups.push(() => loader.dispose());

  const grid = make("div", "home-tools");
  for (const tool of TOOLS) {
    grid.appendChild(buildToolCard(tool, loader, options.onNavigate));
  }
  toolsSection.append(toolsHead, grid, sampleError);

  root.append(hero, dropzone, toolsSection);
  if (UPCOMING_FORMATS.length > 0) {
    const upcoming = make("section", "home-upcoming");
    upcoming.setAttribute("aria-labelledby", "home-upcoming-title");
    const upcomingTitle = make("h2", "home-section-title", "Planned next");
    upcomingTitle.id = "home-upcoming-title";
    const upcomingList = make("ul", "upcoming-pills");
    for (const format of UPCOMING_FORMATS) {
      upcomingList.appendChild(make("li", "upcoming-pill", format));
    }
    upcoming.append(upcomingTitle, upcomingList);
    root.appendChild(upcoming);
  }
  return { element: root, dropzone };
}

/** Mount the Dashboard or a tool launch view in container. */
export function createHomeView(options: HomeViewOptions): HomeView {
  const controller = new AbortController();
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
    const dashboard = createDashboard(options, controller, cleanups);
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
      controller.abort();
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
