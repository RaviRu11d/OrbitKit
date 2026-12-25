import type { ColormapName } from "../utils/colormaps";
import type { IntervalMode, StretchMode } from "../utils/stretch";

export const STRETCH_OPTIONS: ReadonlyArray<readonly [StretchMode, string]> = [
  ["linear", "Linear"], ["sqrt", "Sqrt"], ["log", "Log"], ["asinh", "Asinh"],
];

export const INTERVAL_OPTIONS: ReadonlyArray<readonly [IntervalMode, string]> = [
  ["zscale", "ZScale"], ["p99.5", "99.5%"], ["p99", "99%"],
  ["p95", "95%"], ["minmax", "Min-Max"],
];

export const COLORMAP_OPTIONS: ReadonlyArray<readonly [ColormapName, string]> = [
  ["grayscale", "Grayscale"], ["viridis", "Viridis"], ["plasma", "Plasma"],
  ["inferno", "Inferno"], ["magma", "Magma"],
];

export function createSelect<T extends string>(
  label: string,
  options: ReadonlyArray<readonly [T, string]>,
  value: T,
  onChange: (next: T) => void,
): HTMLSelectElement {
  const select = document.createElement("select");
  select.setAttribute("aria-label", label);
  for (const [optionValue, text] of options) {
    const option = document.createElement("option");
    option.value = optionValue;
    option.textContent = text;
    select.appendChild(option);
  }
  select.value = value;
  select.addEventListener("change", () => onChange(select.value as T));
  return select;
}

export function createLabeled(text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "image-control";
  label.textContent = text;
  label.appendChild(control);
  return label;
}
