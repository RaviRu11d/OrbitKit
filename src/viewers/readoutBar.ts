import { formatReadoutText, type PixelSample } from "../utils/cursorReadout";
import type { WcsParseResult } from "../utils/wcs";

const INITIAL_TEXT = formatReadoutText(null, { status: "none" });

/** Single-line cursor readout strip below the image viewport. */
export class ReadoutBar {
  readonly element: HTMLDivElement;
  private lastText = INITIAL_TEXT;

  constructor() {
    this.element = document.createElement("div");
    this.element.className = "image-readout";
    this.element.textContent = INITIAL_TEXT;
  }

  /** Updates the readout, skipping the DOM write when the text is unchanged. */
  update(sample: PixelSample | null, wcsResult: WcsParseResult): void {
    const text = formatReadoutText(sample, wcsResult);
    if (text === this.lastText) return;
    this.lastText = text;
    this.element.textContent = text;
  }
}
