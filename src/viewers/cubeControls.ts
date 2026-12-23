import { computeCubeAxisValue } from "../parsers/fitsPixels";
import type { Card } from "../parsers/fitsHeader";

export interface CubeControlsOptions {
  depth: number;
  slice: number;
  cards: readonly Card[];
  onSliceChange: (slice: number) => void;
}

export interface CubeControls {
  element: HTMLDivElement;
  /** Update the displayed controls without requesting a preview. */
  setSlice: (slice: number) => void;
}

/** Compact Prev / slider / Next bar with a tabular slice readout. */
export function createCubeControls(options: CubeControlsOptions): CubeControls {
  const { depth, cards, onSliceChange } = options;
  const maxSlice = Math.max(0, depth - 1);
  let current = clamp(options.slice);

  const element = document.createElement("div");
  element.className = "cube-bar";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Cube slice navigation");

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "cube-btn";
  prev.textContent = "Prev";
  prev.setAttribute("aria-label", "Previous slice");

  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "cube-range";
  slider.min = "0";
  slider.max = String(maxSlice);
  slider.step = "1";
  slider.setAttribute("aria-label", "Cube slice");

  const next = document.createElement("button");
  next.type = "button";
  next.className = "cube-btn";
  next.textContent = "Next";
  next.setAttribute("aria-label", "Next slice");

  const readout = document.createElement("span");
  readout.className = "cube-readout";

  const axis = document.createElement("span");
  axis.className = "cube-axis";

  function clamp(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(maxSlice, Math.max(0, Math.trunc(value)));
  }

  function update(slice: number): void {
    current = clamp(slice);
    slider.value = String(current);
    prev.disabled = current <= 0;
    next.disabled = current >= maxSlice;
    readout.textContent = `Slice ${current + 1} / ${depth}`;
    const label = computeCubeAxisValue(cards, current);
    axis.textContent = label ?? "";
    axis.hidden = label === null;
  }

  function choose(slice: number): void {
    const target = clamp(slice);
    if (target === current) return;
    update(target);
    onSliceChange(target);
  }

  prev.addEventListener("click", () => choose(current - 1));
  next.addEventListener("click", () => choose(current + 1));
  slider.addEventListener("input", () => choose(Number(slider.value)));

  element.append(prev, slider, next, readout, axis);
  update(current);
  return { element, setSlice: update };
}
