/** Collapsible, resizable workspace sidebars: pure state helpers (Vitest-friendly) plus DOM wiring. */

export type PaneSide = "left" | "right";

export interface PaneLayoutState { leftWidth: number; rightWidth: number; leftCollapsed: boolean; rightCollapsed: boolean; }
export interface PaneLayoutCommands { toggle(side: PaneSide): void; resetAll(): void; }
export interface PaneLayoutController extends PaneLayoutCommands { setCollapsed(side: PaneSide, collapsed: boolean): void; state(): PaneLayoutState; dispose(): void; }
export interface PaneStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; }
export interface PaneShortcutContext { dashboard: boolean; modalOpen: boolean; editable: boolean; }
export interface PaneKeyEventLike { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; target?: unknown; }

export const PANE_LAYOUT_STORAGE_KEY = "orbitkit.paneLayout.v1";
export const DEFAULT_LEFT_WIDTH = 260, DEFAULT_RIGHT_WIDTH = 320;
export const MIN_LEFT_WIDTH = 180, MAX_LEFT_WIDTH = 420;
export const MIN_RIGHT_WIDTH = 220, MAX_RIGHT_WIDTH = 460;
export const MIN_VIEWER_WIDTH = 320, SPLITTER_WIDTH = 6, COMPACT_MAX_WIDTH = 900;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function defaultPaneLayout(): PaneLayoutState {
  return { leftWidth: DEFAULT_LEFT_WIDTH, rightWidth: DEFAULT_RIGHT_WIDTH, leftCollapsed: false, rightCollapsed: false };
}

export function sanitizePaneLayout(raw: unknown): PaneLayoutState {
  const base = defaultPaneLayout();
  if (raw === null || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const left = isFiniteNumber(r.leftWidth) ? clamp(r.leftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH) : base.leftWidth;
  const right = isFiniteNumber(r.rightWidth) ? clamp(r.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH) : base.rightWidth;
  return { leftWidth: left, rightWidth: right, leftCollapsed: r.leftCollapsed === true, rightCollapsed: r.rightCollapsed === true };
}

export function parseStoredPaneLayout(raw: string | null): PaneLayoutState {
  if (raw === null || raw === "") return defaultPaneLayout();
  try { return sanitizePaneLayout(JSON.parse(raw) as unknown); } catch { return defaultPaneLayout(); }
}

export function serializePaneLayout(state: PaneLayoutState): string {
  return JSON.stringify(sanitizePaneLayout(state));
}

function resolveStorage(storage?: PaneStorage | null): PaneStorage | null {
  if (storage !== undefined) return storage;
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function loadPaneLayout(storage?: PaneStorage | null): PaneLayoutState {
  const target = resolveStorage(storage);
  if (target === null) return defaultPaneLayout();
  try { return parseStoredPaneLayout(target.getItem(PANE_LAYOUT_STORAGE_KEY)); } catch { return defaultPaneLayout(); }
}

export function savePaneLayout(state: PaneLayoutState, storage?: PaneStorage | null): void {
  const target = resolveStorage(storage);
  if (target === null) return;
  try { target.setItem(PANE_LAYOUT_STORAGE_KEY, serializePaneLayout(state)); } catch { /* best-effort */ }
}

export function clampPaneWidths(state: PaneLayoutState, containerWidth?: number): PaneLayoutState {
  let left = clamp(state.leftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH);
  let right = clamp(state.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH);
  if (isFiniteNumber(containerWidth) && containerWidth > 0) {
    const splitters = (state.leftCollapsed ? 0 : SPLITTER_WIDTH) + (state.rightCollapsed ? 0 : SPLITTER_WIDTH);
    let excess = (state.leftCollapsed ? 0 : left) + (state.rightCollapsed ? 0 : right) - (containerWidth - MIN_VIEWER_WIDTH - splitters);
    if (excess > 0 && !state.rightCollapsed) {
      const trim = Math.min(excess, right - MIN_RIGHT_WIDTH);
      right -= trim; excess -= trim;
    }
    if (excess > 0 && !state.leftCollapsed) left -= Math.min(excess, left - MIN_LEFT_WIDTH);
  }
  return { ...state, leftWidth: left, rightWidth: right };
}

export const togglePaneCollapsed = (state: PaneLayoutState, side: PaneSide): PaneLayoutState =>
  side === "left" ? { ...state, leftCollapsed: !state.leftCollapsed } : { ...state, rightCollapsed: !state.rightCollapsed };
export const setPaneCollapsed = (state: PaneLayoutState, side: PaneSide, collapsed: boolean): PaneLayoutState =>
  side === "left" ? { ...state, leftCollapsed: collapsed } : { ...state, rightCollapsed: collapsed };

export function resizePane(state: PaneLayoutState, side: PaneSide, requestedWidth: number, containerWidth?: number): PaneLayoutState {
  const next = sanitizePaneLayout(state);
  if (!isFiniteNumber(requestedWidth)) return clampPaneWidths(next, containerWidth);
  const isLeft = side === "left";
  const min = isLeft ? MIN_LEFT_WIDTH : MIN_RIGHT_WIDTH, max = isLeft ? MAX_LEFT_WIDTH : MAX_RIGHT_WIDTH;
  let width = clamp(requestedWidth, min, max);
  if (isFiniteNumber(containerWidth) && containerWidth > 0) {
    const splitters = (next.leftCollapsed ? 0 : SPLITTER_WIDTH) + (next.rightCollapsed ? 0 : SPLITTER_WIDTH);
    const other = isLeft
      ? (next.rightCollapsed ? 0 : clamp(next.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH))
      : (next.leftCollapsed ? 0 : clamp(next.leftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH));
    width = Math.max(min, Math.min(width, containerWidth - MIN_VIEWER_WIDTH - splitters - other));
  }
  return isLeft ? { ...next, leftWidth: width } : { ...next, rightWidth: width };
}

export function applyPaneDrag(state: PaneLayoutState, side: PaneSide, startWidth: number, deltaX: number, containerWidth?: number): PaneLayoutState {
  if (!isFiniteNumber(startWidth) || !isFiniteNumber(deltaX)) return state;
  return resizePane(state, side, side === "left" ? startWidth + deltaX : startWidth - deltaX, containerWidth);
}

export const resetPaneWidth = (state: PaneLayoutState, side: PaneSide, containerWidth?: number): PaneLayoutState =>
  resizePane(state, side, side === "left" ? DEFAULT_LEFT_WIDTH : DEFAULT_RIGHT_WIDTH, containerWidth);

export function adjustPaneByKeyboard(state: PaneLayoutState, side: PaneSide, key: string, shiftKey: boolean, containerWidth?: number): PaneLayoutState | null {
  if (key === "Home") return resetPaneWidth(state, side, containerWidth);
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const step = shiftKey ? 48 : 16;
  const direction = side === "left" ? (key === "ArrowRight" ? 1 : -1) : (key === "ArrowLeft" ? 1 : -1);
  const current = side === "left" ? state.leftWidth : state.rightWidth;
  return resizePane(state, side, current + direction * step, containerWidth);
}

export function isEditableTarget(target: unknown): boolean {
  if (target === null || typeof target !== "object") return false;
  const node = target as { tagName?: unknown; isContentEditable?: unknown; getAttribute?: (name: string) => string | null; closest?: (selector: string) => unknown };
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || node.isContentEditable === true) return true;
  if (typeof node.closest === "function" && node.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') != null) return true;
  const attr = typeof node.getAttribute === "function" ? node.getAttribute("contenteditable") : null;
  return attr !== null && attr.toLowerCase() !== "false";
}

export const paneShortcut = (key: string, ctx: PaneShortcutContext): PaneSide | null =>
  ctx.dashboard || ctx.modalOpen || ctx.editable ? null : key === "[" ? "left" : key === "]" ? "right" : null;
export const paneShortcutForEvent = (event: PaneKeyEventLike, ctx: Omit<PaneShortcutContext, "editable">): PaneSide | null =>
  event.ctrlKey === true || event.metaKey === true || event.altKey === true
    ? null : paneShortcut(event.key, { ...ctx, editable: isEditableTarget(event.target) });

export const isDashboardActive = (doc: Document = document): boolean => doc.body.classList.contains("is-dashboard");

export function hasOpenModal(doc: Document = document): boolean {
  for (const node of doc.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]')) {
    if (node.hidden || node.closest("[hidden]") !== null) continue;
    if (node.tagName === "DIALOG" && !node.hasAttribute("open")) continue;
    return true;
  }
  return false;
}

function isCompactViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") return window.matchMedia(`(max-width: ${COMPACT_MAX_WIDTH}px)`).matches;
  return window.innerWidth <= COMPACT_MAX_WIDTH;
}

function updateSeparator(element: HTMLElement | null, value: number, min: number, max: number): void {
  if (element === null) return;
  element.setAttribute("aria-valuenow", String(Math.round(value)));
  element.setAttribute("aria-valuemin", String(min)); element.setAttribute("aria-valuemax", String(max));
}

export function initPaneLayout(doc: Document = document): PaneLayoutController {
  const byId = (id: string): HTMLElement | null => doc.getElementById(id);
  const app = byId("app"), leftSplitter = byId("left-pane-splitter"), rightSplitter = byId("right-pane-splitter");
  const collapseLeft = byId("collapse-files-button"), collapseRight = byId("collapse-metadata-button");
  const restoreLeft = byId("restore-files-button"), restoreRight = byId("restore-metadata-button");
  const view = doc.defaultView ?? window;
  const abort = new AbortController();
  const { signal } = abort;
  let current = loadPaneLayout();
  let resizeFrame: number | null = null, isDispatchingResize = false, lastContainerWidth = 0;
  let drag: { side: PaneSide; pointerId: number; startX: number; startWidth: number; splitter: HTMLElement } | null = null;
  const containerWidth = (): number => (app !== null && app.clientWidth > 0) ? app.clientWidth : view.innerWidth;
  const apply = (): void => {
    const width = containerWidth();
    lastContainerWidth = width;
    const effective = clampPaneWidths(current, width);
    if (app !== null) {
      app.classList.toggle("is-left-collapsed", current.leftCollapsed);
      app.classList.toggle("is-right-collapsed", current.rightCollapsed);
      app.style.setProperty("--pane-left-width", `${effective.leftWidth}px`);
      app.style.setProperty("--pane-right-width", `${effective.rightWidth}px`);
    }
    collapseLeft?.setAttribute("aria-expanded", String(!current.leftCollapsed));
    collapseRight?.setAttribute("aria-expanded", String(!current.rightCollapsed));
    restoreLeft?.setAttribute("aria-expanded", String(!current.leftCollapsed));
    restoreRight?.setAttribute("aria-expanded", String(!current.rightCollapsed));
    if (restoreLeft !== null) restoreLeft.hidden = !current.leftCollapsed;
    if (restoreRight !== null) restoreRight.hidden = !current.rightCollapsed;
    updateSeparator(leftSplitter, effective.leftWidth, MIN_LEFT_WIDTH, MAX_LEFT_WIDTH);
    updateSeparator(rightSplitter, effective.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH);
  };
  const announceResize = (): void => {
    if (resizeFrame !== null) return;
    const flush = (): void => {
      resizeFrame = null;
      isDispatchingResize = true;
      try { view.dispatchEvent(new Event("resize")); } finally { isDispatchingResize = false; }
    };
    if (typeof view.requestAnimationFrame === "function") resizeFrame = view.requestAnimationFrame(flush);
    else flush();
  };
  const commit = (): void => { apply(); savePaneLayout(current); announceResize(); };
  const toggle = (side: PaneSide): void => {
    if (isDashboardActive(doc)) return;
    current = togglePaneCollapsed(current, side); commit();
  };
  const setCollapsed = (side: PaneSide, collapsed: boolean): void => {
    if (isDashboardActive(doc)) return;
    current = setPaneCollapsed(current, side, collapsed); commit();
  };
  const resetAll = (): void => {
    if (isDashboardActive(doc)) return;
    current = defaultPaneLayout(); commit();
  };
  const resetSide = (side: PaneSide): void => {
    if (isDashboardActive(doc)) return;
    current = resetPaneWidth(current, side, containerWidth()); commit();
  };
  const endDrag = (event: PointerEvent): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    const { splitter, pointerId } = drag;
    drag = null;
    splitter.classList.remove("is-dragging");
    doc.body.classList.remove("is-resizing-pane");
    try { if (splitter.hasPointerCapture(pointerId)) splitter.releasePointerCapture(pointerId); } catch { /* synthetic pointers */ }
    commit();
  };
  const startDrag = (side: PaneSide, splitter: HTMLElement, event: PointerEvent): void => {
    if (event.button !== 0 || drag !== null || isDashboardActive(doc) || isCompactViewport()) return;
    event.preventDefault();
    const effective = clampPaneWidths(current, containerWidth());
    drag = { side, pointerId: event.pointerId, startX: event.clientX, startWidth: side === "left" ? effective.leftWidth : effective.rightWidth, splitter };
    try { splitter.setPointerCapture(event.pointerId); } catch { /* capture unsupported */ }
    splitter.classList.add("is-dragging");
    doc.body.classList.add("is-resizing-pane");
  };
  const moveDrag = (event: PointerEvent): void => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    const next = applyPaneDrag(current, drag.side, drag.startWidth, event.clientX - drag.startX, containerWidth());
    const before = drag.side === "left" ? current.leftWidth : current.rightWidth;
    const after = drag.side === "left" ? next.leftWidth : next.rightWidth;
    if (after === before) return;
    current = next; apply(); announceResize();
  };
  const bindSplitter = (element: HTMLElement | null, side: PaneSide): void => {
    if (element === null) return;
    element.addEventListener("pointerdown", (event) => startDrag(side, element, event), { signal });
    element.addEventListener("pointermove", moveDrag, { signal });
    element.addEventListener("pointerup", endDrag, { signal });
    element.addEventListener("pointercancel", endDrag, { signal });
    element.addEventListener("lostpointercapture", endDrag, { signal });
    element.addEventListener("dblclick", () => resetSide(side), { signal });
    element.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || isDashboardActive(doc) || isCompactViewport()) return;
      const next = adjustPaneByKeyboard(current, side, event.key, event.shiftKey, containerWidth());
      if (next === null) return;
      event.preventDefault(); current = next; commit();
    }, { signal });
  };
  const onWindowResize = (): void => {
    if (isDispatchingResize || containerWidth() === lastContainerWidth) return;
    apply();
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat) return;
    const side = paneShortcutForEvent(event, { dashboard: isDashboardActive(doc), modalOpen: hasOpenModal(doc) });
    if (side === null) return;
    event.preventDefault(); toggle(side);
  };
  collapseLeft?.addEventListener("click", () => setCollapsed("left", true), { signal });
  collapseRight?.addEventListener("click", () => setCollapsed("right", true), { signal });
  restoreLeft?.addEventListener("click", () => setCollapsed("left", false), { signal });
  restoreRight?.addEventListener("click", () => setCollapsed("right", false), { signal });
  bindSplitter(leftSplitter, "left");
  bindSplitter(rightSplitter, "right");
  doc.addEventListener("keydown", onKeydown, { signal });
  view.addEventListener("resize", onWindowResize, { signal });
  apply();
  return {
    toggle, resetAll, setCollapsed, state: () => ({ ...current }),
    dispose: () => {
      abort.abort();
      if (resizeFrame !== null) { view.cancelAnimationFrame(resizeFrame); resizeFrame = null; }
      if (drag !== null) { drag.splitter.classList.remove("is-dragging"); doc.body.classList.remove("is-resizing-pane"); drag = null; }
    },
  };
}
