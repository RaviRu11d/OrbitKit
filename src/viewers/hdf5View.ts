/**
 * HDF5 / NetCDF viewer: collapsible group/dataset tree, metadata, and
 * automatic routing of the selected dataset into the table, image, or cube
 * viewers. Compound/unsupported/scalar/large-rank datasets show a summary card.
 */
import type { FormatInfo } from "../core/workerManager";
import {
  findHierarchyDataset, hierarchyDatasets,
  type HierarchyDataset, type HierarchyNode, type HierarchySummary,
} from "../parsers/hdf5Types";
import type { Preview } from "../parsers/fitsPreview";
import { createCubeControls, type CubeControls } from "./cubeControls";
import { renderHierarchyMetadata } from "./hdf5Metadata";
import { createImageViewer, type ImageViewer } from "./imageViewer";
import { el as make } from "./tabularMetadata";
import { mountTableView, type TableRequests } from "./votableView";

const PREVIEW_MAX_DIM = 1024, CUBE_INTERVAL_MS = 600;

export interface Hdf5ViewOptions {
  viewer: HTMLElement; list: HTMLElement; cards: HTMLElement;
  requestPreview(hduIndex: number, maxDim: number, slice?: number): Promise<Preview>;
  workerManager: TableRequests; onSelect?(index: number): void; onError(message: string): void;
}
export interface Hdf5View { show(info: FormatInfo, summary: HierarchySummary): void; clear(): void; }

function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function shapeText(shape: readonly number[]): string { return shape.length === 0 ? "scalar" : shape.join(" x "); }
function automaticReason(dataset: HierarchyDataset): string {
  if (dataset.shape.length === 0) return "Scalar dataset: it has a single value and no table, image, or cube view.";
  if (dataset.shape.some((size) => size <= 0)) return "Dataset is empty (zero elements), so there is nothing to display.";
  if (dataset.shape.length > 3) return `Dataset is ${dataset.shape.length}D; only 1D tables, 2D images, and 3D cubes have viewers.`;
  return dataset.kind !== "numeric"
    ? `Only 1D ${dataset.kind} datasets can be shown in the table viewer.`
    : "No viewer is available for this dataset shape.";
}

export function createHdf5View(options: Hdf5ViewOptions): Hdf5View {
  let info: FormatInfo | null = null, summary: HierarchySummary | null = null;
  let selectedIndex: number | null = null;
  const collapsed = new Set<string>();
  let token = 0, generation = 0;
  let disposeTable: (() => void) | null = null;
  let imageViewer: ImageViewer | null = null, controls: CubeControls | null = null;
  let playButton: HTMLButtonElement | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let cubeDepth = 0, displayedSlice = 0;

  function stopTimer(): void {
    if (timer !== null) { clearInterval(timer); timer = null; }
    if (playButton !== null) { playButton.textContent = "Play"; playButton.setAttribute("aria-label", "Play slice animation"); }
  }
  function resetViewer(): void {
    stopTimer(); disposeTable?.(); disposeTable = null;
    imageViewer?.dispose(); imageViewer = null;
    controls = null; playButton = null;
    options.viewer.replaceChildren();
  }
  function showLoading(text: string): void {
    options.viewer.replaceChildren(make("p", "loading", text));
  }
  function showSummary(dataset: HierarchyDataset, extraReason?: string): void {
    options.viewer.replaceChildren();
    const card = document.createElement("div");
    card.className = "hierarchy-summary";
    card.append(
      make("p", "hdu-summary", `Dataset ${dataset.path}`),
      make("p", "hierarchy-summary-meta", `${shapeText(dataset.shape)} · ${dataset.dtype}`),
    );
    if (dataset.scalarValue !== undefined) {
      card.appendChild(make("p", "hierarchy-summary-value", `Scalar value: ${dataset.scalarValue}`));
    }
    const reason = extraReason ?? dataset.reason ?? automaticReason(dataset);
    card.appendChild(make("p", "hierarchy-summary-reason", reason));
    for (const attribute of dataset.attributes) {
      card.appendChild(make("p", "hierarchy-summary-attr", `${attribute.name}: ${attribute.value}`));
    }
    options.viewer.appendChild(card);
  }
  function makeDatasetRow(dataset: HierarchyDataset): HTMLButtonElement {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hdu-row hierarchy-dataset";
    row.title = dataset.path;
    if (dataset.index === selectedIndex) row.classList.add("selected");
    const meta = document.createElement("span");
    meta.className = "hdu-meta";
    meta.append(make("span", "hdu-kind", dataset.dtype), make("span", "hdu-size", shapeText(dataset.shape)));
    row.append(make("span", "hdu-name", dataset.name), meta);
    row.addEventListener("click", () => select(dataset.index));
    return row;
  }
  function buildNode(node: HierarchyNode): HTMLElement {
    if (node.dataset !== undefined) return makeDatasetRow(node.dataset);
    const wrap = document.createElement("div");
    wrap.className = "hierarchy-group-wrap";
    const isCollapsed = collapsed.has(node.path);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "hierarchy-group";
    toggle.title = node.path;
    toggle.setAttribute("aria-expanded", String(!isCollapsed));
    const caret = make("span", "hierarchy-caret", isCollapsed ? "▸" : "▾");
    const children = document.createElement("div");
    children.className = "hierarchy-children";
    children.hidden = isCollapsed;
    for (const child of node.children ?? []) children.appendChild(buildNode(child));
    toggle.append(caret, make("span", "hierarchy-name", node.name));
    toggle.addEventListener("click", () => {
      const nextCollapsed = !collapsed.has(node.path);
      if (nextCollapsed) collapsed.add(node.path); else collapsed.delete(node.path);
      toggle.setAttribute("aria-expanded", String(!nextCollapsed));
      caret.textContent = nextCollapsed ? "▸" : "▾"; children.hidden = nextCollapsed;
    });
    wrap.append(toggle, children);
    return wrap;
  }
  function renderTree(): void {
    options.list.replaceChildren();
    if (summary === null) return;
    for (const child of summary.root.children ?? []) options.list.appendChild(buildNode(child));
  }
  function requestSlice(index: number, slice: number, host: HTMLElement, label: string, current: number): void {
    const request = ++generation;
    options.requestPreview(index, PREVIEW_MAX_DIM, slice).then(
      (preview) => {
        if (current !== token || request !== generation) return;
        displayedSlice = slice;
        controls?.setSlice(slice);
        (imageViewer ??= createImageViewer()).render(host, preview, [], label);
      },
      (error: unknown) => {
        if (current !== token || request !== generation) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        controls?.setSlice(displayedSlice);
        stopTimer();
        options.onError(message);
      },
    );
  }
  function showImage(dataset: HierarchyDataset, current: number): void {
    showLoading("Loading image...");
    options.requestPreview(dataset.index, PREVIEW_MAX_DIM, 0).then(
      (preview) => {
        if (current !== token) return;
        options.viewer.replaceChildren();
        const host = document.createElement("div");
        host.className = "hierarchy-image-host";
        options.viewer.appendChild(host);
        (imageViewer ??= createImageViewer()).render(host, preview, [], dataset.path);
      },
      (error: unknown) => {
        if (current !== token) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        showSummary(dataset, `Could not load image preview: ${message}`);
        options.onError(message);
      },
    );
  }
  function startPlayback(index: number, label: string, host: HTMLElement, current: number): void {
    if (timer !== null) { stopTimer(); return; }
    if (playButton !== null) { playButton.textContent = "Pause"; playButton.setAttribute("aria-label", "Pause slice animation"); }
    timer = setInterval(() => {
      if (current !== token || cubeDepth <= 0) return;
      const next = (displayedSlice + 1) % cubeDepth;
      controls?.setSlice(next); requestSlice(index, next, host, label, current);
    }, CUBE_INTERVAL_MS);
  }
  function showCube(dataset: HierarchyDataset, current: number): void {
    const depth = dataset.shape[0] ?? 0;
    showLoading("Loading cube...");
    options.requestPreview(dataset.index, PREVIEW_MAX_DIM, 0).then(
      (first) => {
        if (current !== token) return;
        const root = document.createElement("div");
        root.className = "cube-view";
        const host = document.createElement("div");
        host.className = "cube-image-host";
        cubeDepth = depth;
        displayedSlice = 0;
        controls = createCubeControls({
          depth, slice: 0, cards: [],
          onSliceChange: (next) => requestSlice(dataset.index, next, host, dataset.path, current),
        });
        playButton = document.createElement("button");
        playButton.type = "button"; playButton.className = "cube-btn cube-play";
        playButton.textContent = "Play"; playButton.setAttribute("aria-label", "Play slice animation");
        playButton.addEventListener("click", () => startPlayback(dataset.index, dataset.path, host, current));
        controls.element.appendChild(playButton);
        root.append(controls.element, host);
        options.viewer.replaceChildren(root);
        (imageViewer ??= createImageViewer()).render(host, first, [], dataset.path);
      },
      (error: unknown) => {
        if (current !== token) return;
        const message = messageOf(error);
        if (message === "superseded") return;
        showSummary(dataset, `Could not load cube preview: ${message}`);
        options.onError(message);
      },
    );
  }
  function select(index: number): void {
    if (info === null || summary === null) return;
    const node = findHierarchyDataset(summary, index);
    if (node?.dataset === undefined) return;
    const dataset = node.dataset;
    selectedIndex = index;
    const current = ++token;
    generation++;
    resetViewer();
    options.onSelect?.(index);
    renderTree();
    renderHierarchyMetadata(options.cards, info, summary, index);
    const empty = dataset.shape.some((size) => size <= 0);
    if (dataset.kind === "unsupported" || dataset.shape.length === 0 || empty ||
      dataset.shape.length > 3) {
      showSummary(dataset);
      return;
    }
    if (dataset.shape.length === 1) {
      mountTableView(options, index, dataset.path, () => current === token, (dispose) => {
        if (current === token) disposeTable = dispose;
        else dispose();
      });
      return;
    }
    if (dataset.kind !== "numeric") { showSummary(dataset); return; }
    if (dataset.shape.length === 2) showImage(dataset, current);
    else if (dataset.shape.length === 3) showCube(dataset, current);
    else showSummary(dataset);
  }
  function clear(): void {
    token++; generation++; resetViewer();
    info = null; summary = null; selectedIndex = null; collapsed.clear();
    options.list.replaceChildren(); options.cards.replaceChildren();
  }
  function show(nextInfo: FormatInfo, nextSummary: HierarchySummary): void {
    clear();
    info = nextInfo;
    summary = nextSummary;
    const first = hierarchyDatasets(nextSummary)[0];
    if (first?.dataset !== undefined) { select(first.dataset.index); return; }
    renderTree();
    renderHierarchyMetadata(options.cards, info, summary, null);
    options.viewer.replaceChildren();
    options.viewer.appendChild(make("p", "hdu-summary", "No datasets found in this file."));
  }
  return { show, clear };
}
