/**
 * Plot Builder toolbar DOM controls. Builds the X/Y/Mode/Y err/Bins pickers,
 * Log X/Log Y toggles, Reset and export buttons, and status note.
 */
import type { TableColumnMeta } from "../core/tableTypes";
import type { AxisScale } from "../utils/plotScale";
import type { PlotMode } from "./plotRenderer";

export const PLOT_BIN_OPTIONS = [10, 20, 40, 80] as const;
export interface PlotToolbarState {
  xIndex: number; yIndex: number; mode: PlotMode; errIndex: number | null;
  xScale: AxisScale; yScale: AxisScale; binCount: number;
  loading: boolean; errLoading: boolean; exporting: boolean;
  canExport: boolean; canReset: boolean; status: string; statusIsError: boolean;
}
export interface PlotToolbarOptions {
  columns: ReadonlyArray<TableColumnMeta>;
  onX(index: number): void;
  onY(index: number): void;
  onMode(mode: PlotMode): void;
  onErr(index: number | null): void;
  onXScale(scale: AxisScale): void;
  onYScale(scale: AxisScale): void;
  onBins(count: number): void;
  onReset(): void;
  onExportPng(): void;
  onExportSvg(): void;
}
export interface PlotToolbar {
  element: HTMLElement;
  update(state: PlotToolbarState): void;
  dispose(): void;
}

function columnLabel(column: TableColumnMeta): string {
  return column.unit !== "" ? `${column.name} (${column.unit})` : column.name;
}

function makeSelect(
  labelText: string,
  options: ReadonlyArray<readonly [string, string]>,
  onChange: (value: string) => void,
  signal: AbortSignal,
): { label: HTMLLabelElement; select: HTMLSelectElement } {
  const label = document.createElement("label");
  label.className = "plot-control";
  const span = document.createElement("span");
  span.textContent = labelText;
  const select = document.createElement("select");
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = value; option.textContent = text; select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(select.value), { signal });
  label.append(span, select);
  return { label, select };
}

function makeButton(
  text: string, className: string, onClick: () => void, signal: AbortSignal,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", onClick, { signal });
  return button;
}

export function createPlotToolbar(
  options: PlotToolbarOptions, initial: PlotToolbarState,
): PlotToolbar {
  const listeners = new AbortController(), signal = listeners.signal;
  const root = document.createElement("div");
  root.className = "plot-toolbar";
  const columnOptions = options.columns.map(
    (column) => [String(column.index), columnLabel(column)] as const,
  );
  const xPick = makeSelect("X", columnOptions, (value) => options.onX(Number(value)), signal);
  const yPick = makeSelect("Y", columnOptions, (value) => options.onY(Number(value)), signal);
  const modePick = makeSelect(
    "Mode",
    [["scatter", "Scatter"], ["line", "Line"], ["histogram", "Histogram"]],
    (value) => options.onMode(value === "line" ? "line" : value === "histogram" ? "histogram" : "scatter"),
    signal,
  );
  const errPick = makeSelect(
    "Y err", [["", "None"] as const, ...columnOptions],
    (value) => options.onErr(value === "" ? null : Number(value)), signal,
  );
  let lastState = initial;
  const xLogBtn = makeButton("Log X", "plot-btn plot-toggle", () => {
    options.onXScale(lastState.xScale === "log" ? "linear" : "log");
  }, signal);
  const yLogBtn = makeButton("Log Y", "plot-btn plot-toggle", () => {
    options.onYScale(lastState.yScale === "log" ? "linear" : "log");
  }, signal);
  const binsPick = makeSelect(
    "Bins", PLOT_BIN_OPTIONS.map((count) => [String(count), String(count)] as const),
    (value) => options.onBins(Number(value)), signal,
  );
  const resetBtn = makeButton("Reset", "plot-btn", options.onReset, signal);
  const pngBtn = makeButton("Export PNG", "plot-btn", options.onExportPng, signal);
  const svgBtn = makeButton("Export SVG", "plot-btn", options.onExportSvg, signal);
  const status = document.createElement("span");
  status.className = "plot-status";
  root.append(
    xPick.label, yPick.label, modePick.label, errPick.label, xLogBtn, yLogBtn,
    binsPick.label, resetBtn, pngBtn, svgBtn, status,
  );

  function update(state: PlotToolbarState): void {
    lastState = state;
    xPick.select.value = String(state.xIndex);
    yPick.select.value = String(state.yIndex);
    modePick.select.value = state.mode;
    errPick.select.value = state.errIndex === null ? "" : String(state.errIndex);
    binsPick.select.value = String(state.binCount);
    const histogram = state.mode === "histogram";
    yPick.label.hidden = histogram;
    errPick.label.hidden = histogram;
    binsPick.label.hidden = !histogram;
    xLogBtn.hidden = histogram;
    yPick.select.disabled = histogram;
    errPick.select.disabled = histogram;
    binsPick.select.disabled = !histogram || state.loading;
    xPick.select.disabled = state.loading;
    modePick.select.disabled = state.loading;
    xLogBtn.disabled = histogram || state.loading;
    yLogBtn.disabled = state.loading;
    xLogBtn.classList.toggle("is-active", state.xScale === "log");
    xLogBtn.setAttribute("aria-pressed", String(state.xScale === "log"));
    yLogBtn.classList.toggle("is-active", state.yScale === "log");
    yLogBtn.setAttribute("aria-pressed", String(state.yScale === "log"));
    resetBtn.disabled = !state.canReset;
    pngBtn.disabled = !state.canExport;
    svgBtn.disabled = !state.canExport;
    status.textContent = state.status;
    status.classList.toggle("is-error", state.statusIsError);
  }

  update(initial);
  return {
    element: root,
    update,
    dispose(): void {
      listeners.abort();
      root.remove();
    },
  };
}
