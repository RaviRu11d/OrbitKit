/**
 * Accessible full-column statistics popover with an SVG mini-histogram.
 * Stats are fetched via source.getColumn and cached per column; only computed
 * summaries are retained, never the raw Float64Array.
 */
import type { TableColumnMeta, TableDataSource, TableSchema } from "../core/tableTypes";
import { formatCellValue } from "../utils/tableFormat";
import { computeNumericStats, type NumericStats } from "../utils/tableStats";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ColumnStatsOptions {
  host: HTMLElement; schema: TableSchema; source: TableDataSource; isFilterActive: () => boolean;
}

export interface ColumnStatsController {
  toggle(columnIndex: number, anchor: HTMLButtonElement): void; close(): void; dispose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

const fmt = (value: number | null): string => formatCellValue(value);

function histogramSvg(column: TableColumnMeta, stats: NumericStats): SVGElement {
  const width = 260, height = 104, left = 4, right = 4, top = 6, bottom = 22;
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`, role: "img", class: "col-stats-hist",
    "aria-label": `Histogram of ${column.name}: ${stats.finiteCount} finite values, ${stats.bins.length} bins`,
  });
  const plotW = width - left - right, plotH = height - top - bottom;
  const maxCount = Math.max(1, ...stats.bins.map((bin) => bin.count));
  const slot = plotW / stats.bins.length;
  const gap = stats.bins.length > 1 ? Math.max(1, slot * 0.16) : 0;
  stats.bins.forEach((bin, i) => {
    if (bin.count === 0) return;
    const barH = Math.max(1, (bin.count / maxCount) * plotH);
    const bar = svgEl("rect", {
      x: String(left + i * slot + gap / 2), y: String(top + plotH - barH),
      width: String(Math.max(1, slot - gap)), height: String(barH), rx: "1", class: "col-stats-bar",
    });
    const tip = svgEl("title", {});
    tip.textContent = `${fmt(bin.start)} – ${fmt(bin.end)}: ${bin.count.toLocaleString()} rows`;
    bar.appendChild(tip);
    svg.appendChild(bar);
  });
  svg.appendChild(svgEl("line", {
    x1: String(left), y1: String(top + plotH), x2: String(width - right), y2: String(top + plotH),
    class: "col-stats-axis",
  }));
  const minLabel = svgEl("text", { x: String(left), y: String(height - 4), class: "col-stats-tick" });
  const maxLabel = svgEl("text", { x: String(width - right), y: String(height - 4), "text-anchor": "end", class: "col-stats-tick" });
  minLabel.textContent = fmt(stats.min);
  maxLabel.textContent = fmt(stats.max);
  svg.append(minLabel, maxLabel);
  return svg;
}

/** Create and own one popover mounted inside the table viewer host. */
export function createColumnStatsPopover(options: ColumnStatsOptions): ColumnStatsController {
  const { host, schema, source, isFilterActive } = options;
  const popover = el("div", "col-stats-popover");
  popover.hidden = true; popover.tabIndex = -1;
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-modal", "false");
  popover.setAttribute("aria-labelledby", "col-stats-title");
  host.appendChild(popover);
  const cache = new Map<number, NumericStats>();
  let disposed = false, session: AbortController | null = null;
  let currentIndex: number | null = null, currentAnchor: HTMLButtonElement | null = null;
  let requestSeq = 0, computeTimer = 0, closeSeq = 0;

  function position(): void {
    if (currentAnchor === null || popover.hidden) return;
    const hostRect = host.getBoundingClientRect();
    const anchorRect = currentAnchor.getBoundingClientRect();
    const popWidth = popover.offsetWidth, popHeight = popover.offsetHeight;
    const left = Math.max(6, Math.min(anchorRect.left - hostRect.left, hostRect.width - popWidth - 6));
    let top = anchorRect.bottom - hostRect.top + 4;
    if (top + popHeight > hostRect.height - 6) top = Math.max(6, anchorRect.top - hostRect.top - popHeight - 4);
    popover.style.setProperty("left", `${Math.max(6, left)}px`);
    popover.style.setProperty("top", `${top}px`);
  }

  function shell(column: TableColumnMeta): HTMLElement {
    const wrap = el("div", "col-stats-content");
    const head = el("div", "col-stats-head");
    const titles = el("div", "col-stats-titles");
    const title = el("h3", "col-stats-title", column.name || "(unnamed column)");
    title.id = "col-stats-title";
    const meta = el("div", "col-stats-meta", column.unit === "" ? column.kind : `${column.kind} · ${column.unit}`);
    titles.append(title, meta);
    const closeButton = el("button", "col-stats-close", "×");
    closeButton.type = "button"; closeButton.setAttribute("aria-label", "Close column stats");
    closeButton.addEventListener("click", () => close(true));
    head.append(titles, closeButton);
    wrap.appendChild(head);
    if (isFilterActive()) wrap.appendChild(el("p", "col-stats-scope", "Full column (unfiltered)"));
    return wrap;
  }

  function renderLoading(column: TableColumnMeta): void {
    const wrap = shell(column);
    wrap.appendChild(el("p", "col-stats-message", "Computing statistics…"));
    popover.replaceChildren(wrap);
    position();
    popover.focus({ preventScroll: true });
  }

  function renderStats(column: TableColumnMeta, stats: NumericStats): void {
    const wrap = shell(column);
    if (stats.finiteCount === 0) {
      wrap.appendChild(el("p", "col-stats-message", "No finite numeric values in this column."));
    } else {
      wrap.appendChild(histogramSvg(column, stats));
      if (stats.min === stats.max) {
        wrap.appendChild(el("p", "col-stats-note", `All finite values are equal (${fmt(stats.min)}).`));
      }
    }
    const grid = el("dl", "col-stats-grid");
    const range = stats.p25 === null || stats.p75 === null ? "—" : `${fmt(stats.p25)} – ${fmt(stats.p75)}`;
    const entries: [string, string][] = [
      ["Finite", stats.finiteCount.toLocaleString()], ["Missing", stats.nullCount.toLocaleString()],
      ["Min", fmt(stats.min)], ["Max", fmt(stats.max)], ["Mean", fmt(stats.mean)],
      ["Median", fmt(stats.median)], ["Std Dev", fmt(stats.std)], ["P25–P75", range]];
    for (const [label, value] of entries) {
      const cell = el("div", "col-stats-cell");
      cell.append(el("dt", undefined, label), el("dd", undefined, value));
      grid.appendChild(cell);
    }
    wrap.appendChild(grid);
    popover.replaceChildren(wrap);
    position();
    popover.focus({ preventScroll: true });
  }

  function close(restoreFocus: boolean): void {
    const anchor = currentAnchor, wasOpen = !popover.hidden;
    session?.abort(); session = null;
    requestSeq += 1; closeSeq += 1;
    if (computeTimer !== 0) { window.clearTimeout(computeTimer); computeTimer = 0; }
    currentAnchor = null; currentIndex = null;
    if (anchor !== null) anchor.setAttribute("aria-expanded", "false");
    if (wasOpen) { popover.hidden = true; popover.replaceChildren(); }
    if (restoreFocus && anchor !== null) anchor.focus();
  }

  function onOutside(event: PointerEvent): void {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (popover.contains(target) || currentAnchor?.contains(target) === true) return;
    close(false);
  }

  function open(columnIndex: number, anchor: HTMLButtonElement): void {
    if (disposed) return;
    close(false);
    const column = schema.columns[columnIndex];
    if (column === undefined) return;
    currentIndex = columnIndex; currentAnchor = anchor;
    popover.hidden = false; anchor.setAttribute("aria-expanded", "true");
    session = new AbortController();
    document.addEventListener("pointerdown", onOutside, { capture: true, signal: session.signal });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); close(true); }
    }, { signal: session.signal });
    window.addEventListener("resize", () => {
      if (currentAnchor?.isConnected) position(); else close(false);
    }, { signal: session.signal });

    const cached = cache.get(columnIndex);
    if (cached !== undefined) { renderStats(column, cached); return; }
    const token = ++requestSeq, opened = closeSeq;
    renderLoading(column);
    source.getColumn(columnIndex).then((values) => {
      if (disposed || token !== requestSeq || opened !== closeSeq) return;
      computeTimer = window.setTimeout(() => {
        computeTimer = 0;
        if (disposed || token !== requestSeq || opened !== closeSeq) return;
        const stats = computeNumericStats(values);
        cache.set(columnIndex, stats);
        renderStats(column, stats);
      }, 0);
    }, (error: unknown) => {
      if (disposed || token !== requestSeq || opened !== closeSeq) return;
      const message = error instanceof Error ? error.message : String(error);
      const wrap = shell(column);
      wrap.appendChild(el("p", "col-stats-message is-error", `Could not compute stats: ${message}`));
      popover.replaceChildren(wrap);
      position();
    });
  }

  return {
    toggle(columnIndex, anchor) {
      if (!popover.hidden && currentIndex === columnIndex && currentAnchor === anchor) close(false);
      else open(columnIndex, anchor);
    },
    close: () => close(false),
    dispose() {
      if (disposed) return;
      disposed = true; close(false); cache.clear(); popover.remove();
    },
  };
}
