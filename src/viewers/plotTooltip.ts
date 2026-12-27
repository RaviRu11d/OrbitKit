/**
 * Cursor-following tooltip for the Plot Builder. Lives inside `.plot-viewport`,
 * positioned with CSSOM only, clamped/flipped at edges, pointer-events: none,
 * and textContent-only for strict CSP.
 */
export interface PlotTooltip {
  element: HTMLElement;
  show(text: string, px: number, py: number): void;
  hide(): void;
  dispose(): void;
}

const EDGE_MARGIN = 8;
const CURSOR_OFFSET = 12;

export function createPlotTooltip(viewport: HTMLElement): PlotTooltip {
  const element = document.createElement("div");
  element.className = "plot-tooltip";
  element.setAttribute("role", "tooltip");
  element.hidden = true;
  element.style.pointerEvents = "none";
  viewport.appendChild(element);

  function show(text: string, px: number, py: number): void {
    if (element.textContent !== text) element.textContent = text;
    element.hidden = false;
    const box = viewport.getBoundingClientRect();
    const vw = viewport.clientWidth || box.width;
    const vh = viewport.clientHeight || box.height;
    const tbox = element.getBoundingClientRect();
    const tw = element.offsetWidth || tbox.width;
    const th = element.offsetHeight || tbox.height;
    let left = px + CURSOR_OFFSET;
    if (left + tw > vw - EDGE_MARGIN) left = px - CURSOR_OFFSET - tw;
    left = Math.max(EDGE_MARGIN, Math.min(left, Math.max(EDGE_MARGIN, vw - tw - EDGE_MARGIN)));
    let top = py + CURSOR_OFFSET;
    if (top + th > vh - EDGE_MARGIN) top = py - CURSOR_OFFSET - th;
    top = Math.max(EDGE_MARGIN, Math.min(top, Math.max(EDGE_MARGIN, vh - th - EDGE_MARGIN)));
    element.style.left = `${Math.round(left)}px`;
    element.style.top = `${Math.round(top)}px`;
  }

  function hide(): void {
    if (!element.hidden) element.hidden = true;
  }

  function dispose(): void {
    element.remove();
  }

  return { element, show, hide, dispose };
}
