import type { Card } from "../parsers/fitsHeader";
import type { Preview } from "../parsers/fitsPreview";
import {
  getColormapLut,
  mapToRgba,
  type ColormapName,
} from "../utils/colormaps";
import { formatPixelValue, samplePreviewPixel } from "../utils/cursorReadout";
import { exportImagePng } from "../utils/exportImage";
import {
  computeLimits,
  type IntervalMode,
  type Limits,
  type StretchMode,
} from "../utils/stretch";
import { parseWcs, type WcsParseResult } from "../utils/wcs";
import { PanZoomController } from "./panZoom";
import { ReadoutBar } from "./readoutBar";
import { WebGL2ImageRenderer } from "./webglRenderer";

const STRETCH_OPTIONS: ReadonlyArray<readonly [StretchMode, string]> = [
  ["linear", "Linear"], ["sqrt", "Sqrt"], ["log", "Log"], ["asinh", "Asinh"],
];

const INTERVAL_OPTIONS: ReadonlyArray<readonly [IntervalMode, string]> = [
  ["zscale", "ZScale"], ["p99.5", "99.5%"], ["p99", "99%"],
  ["p95", "95%"], ["minmax", "Min-Max"],
];

const COLORMAP_OPTIONS: ReadonlyArray<readonly [ColormapName, string]> = [
  ["grayscale", "Grayscale"], ["viridis", "Viridis"], ["plasma", "Plasma"],
  ["inferno", "Inferno"], ["magma", "Magma"],
];

function createSelect<T extends string>(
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

function createLabeled(text: string, control: HTMLElement): HTMLLabelElement {
  const label = document.createElement("label");
  label.className = "image-control";
  label.textContent = text;
  label.appendChild(control);
  return label;
}

/**
 * Persistent image viewer: one DOM tree, one canvas, and one WebGL2
 * context are reused for every image HDU, so switching HDUs never leaks
 * contexts. Control state survives HDU switches.
 */
class PreviewViewer {
  readonly root: HTMLDivElement;
  private readonly caption: HTMLParagraphElement;
  private readonly exportBtn: HTMLButtonElement;
  private canvas: HTMLCanvasElement;
  private panZoom: PanZoomController | null = null;
  private gl: WebGL2ImageRenderer | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private mode: "WebGL2" | "2D" = "2D";
  private preview: Preview | null = null;
  private limits: Limits = { vmin: 0, vmax: 1 };
  private wcsResult: WcsParseResult = { status: "none" };
  private readonly readout = new ReadoutBar();
  private interval: IntervalMode = "zscale";
  private stretch: StretchMode = "linear";
  private colormap: ColormapName = "grayscale";
  private invert = false;
  private label = "";
  private exporting = false;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "image-preview-container";
    this.caption = document.createElement("p");
    this.caption.className = "image-caption";

    const stretch = createSelect(
      "Stretch",
      STRETCH_OPTIONS,
      this.stretch,
      (next) => {
        this.stretch = next;
        this.draw();
      },
    );
    const interval = createSelect(
      "Interval",
      INTERVAL_OPTIONS,
      this.interval,
      (next) => {
        this.interval = next;
        if (this.preview) {
          this.limits = computeLimits(this.preview.data, next);
        }
        this.draw();
      },
    );
    const colormap = createSelect(
      "Colormap",
      COLORMAP_OPTIONS,
      this.colormap,
      (next) => {
        this.colormap = next;
        this.gl?.setColormap(getColormapLut(next));
        this.draw();
      },
    );

    const invert = document.createElement("input");
    invert.type = "checkbox";
    invert.checked = this.invert;
    invert.addEventListener("change", () => {
      this.invert = invert.checked;
      this.draw();
    });
    const invertLabel = document.createElement("label");
    invertLabel.className = "image-control";
    const invertText = document.createElement("span");
    invertText.textContent = "Invert";
    invertLabel.append(invert, invertText);

    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "image-reset-btn";
    reset.textContent = "Reset";
    const zoomReadout = document.createElement("span");
    zoomReadout.className = "image-zoom-readout";
    zoomReadout.textContent = "100%";

    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button";
    this.exportBtn.className = "image-export-btn";
    this.exportBtn.textContent = "Export PNG";
    this.exportBtn.disabled = true;
    this.exportBtn.addEventListener("click", () => void this.exportPng());

    const toolbar = document.createElement("div");
    toolbar.className = "image-toolbar";
    toolbar.append(
      createLabeled("Stretch", stretch), createLabeled("Interval", interval),
      createLabeled("Colormap", colormap), invertLabel, reset,
      this.exportBtn, zoomReadout,
    );

    this.canvas = this.createCanvas();
    const viewport = document.createElement("div");
    viewport.className = "image-viewport";
    viewport.appendChild(this.canvas);
    this.panZoom = new PanZoomController(viewport, this.canvas, (t, fitScale) => {
      zoomReadout.textContent = `${Math.round((t.scale / fitScale) * 100)}%`;
    });
    reset.addEventListener("click", () => {
      this.panZoom?.reset();
      this.resetReadout();
    });
    viewport.addEventListener("pointermove", (e) => {
      const preview = this.preview;
      const px = preview ? this.panZoom?.clientToImagePixel(e.clientX, e.clientY) : null;
      const sample = preview && px ? samplePreviewPixel(preview, px.x, px.y) : null;
      this.readout.update(sample, this.wcsResult);
    });
    viewport.addEventListener("pointerleave", () => this.resetReadout());
    viewport.addEventListener("dblclick", () => this.resetReadout());
    this.root.append(toolbar, viewport, this.readout.element, this.caption);
    if (this.gl) this.gl.setColormap(getColormapLut(this.colormap));
  }

  /** Shows `preview`, uploading its samples only when it is a new image. */
  show(preview: Preview, cards: readonly Card[] | undefined, refit = false, label = ""): void {
    this.label = label;
    if (preview !== this.preview) {
      this.preview = preview;
      this.wcsResult = parseWcs(cards ?? []);
      this.canvas.width = preview.width;
      this.canvas.height = preview.height;
      this.gl?.setData(preview.width, preview.height, preview.data);
      this.limits = computeLimits(preview.data, this.interval);
      this.exportBtn.disabled = this.exporting;
      this.panZoom?.setImageSize(preview.width, preview.height);
      this.resetReadout();
    }
    if (refit) this.panZoom?.reset();
    this.draw();
  }

  private resetReadout(): void {
    this.readout.update(null, this.wcsResult);
  }

  private createCanvas(): HTMLCanvasElement {
    let canvas = document.createElement("canvas");
    canvas.className = "image-canvas";
    const gl = WebGL2ImageRenderer.create(canvas);
    if (gl) {
      this.gl = gl;
      this.mode = "WebGL2";
      return canvas;
    }
    let ctx = canvas.getContext("2d");
    if (!ctx) {
      // A failed WebGL setup can leave the canvas bound to webgl2, which
      // blocks getContext("2d"); fall back on a fresh element.
      canvas = document.createElement("canvas");
      canvas.className = "image-canvas";
      ctx = canvas.getContext("2d");
      this.panZoom?.setCanvas(canvas);
    }
    this.ctx = ctx;
    this.mode = "2D";
    return canvas;
  }

  private async exportPng(): Promise<void> {
    const { preview, limits, stretch, interval, colormap, invert, label } = this;
    if (!preview || this.exporting) return;
    this.exporting = true;
    this.exportBtn.disabled = true;
    try {
      await exportImagePng({
        preview, vmin: limits.vmin, vmax: limits.vmax,
        stretch, interval, colormap, invert, label,
      });
    } catch (error) {
      console.error("PNG export failed", error);
    } finally {
      this.exporting = false;
      this.exportBtn.disabled = this.preview === null;
    }
  }

  private draw(): void {
    const preview = this.preview;
    if (!preview) return;
    const { vmin, vmax } = this.limits;
    if (this.gl) {
      this.gl.draw(vmin, vmax, this.stretch, this.invert);
    } else if (this.ctx) {
      const rgba = mapToRgba(
        preview.data,
        vmin,
        vmax,
        this.stretch,
        this.colormap,
        this.invert,
      );
      const image = this.ctx.createImageData(preview.width, preview.height);
      const stride = preview.width * 4;
      for (let row = 0; row < preview.height; row++) {
        // FITS row 0 is the bottom: output row r comes from row h - 1 - r.
        const src = (preview.height - 1 - row) * stride;
        image.data.set(rgba.subarray(src, src + stride), row * stride);
      }
      this.ctx.putImageData(image, 0, 0);
    }
    this.caption.textContent =
      `${preview.srcWidth} x ${preview.srcHeight}, step ${preview.step}, ` +
      `${this.interval} [${formatPixelValue(vmin)}, ${formatPixelValue(vmax)}] ` +
      `(${this.mode})`;
  }
}

let viewer: PreviewViewer | null = null;

/**
 * Draws one preview into `container`, reusing the single persistent
 * viewer tree. Detaching the tree (hduView clears the pane for loading
 * and non-image HDUs) keeps the canvas and WebGL context alive.
 */
export function renderPreview(
  container: HTMLElement,
  preview: Preview,
  cards?: readonly Card[],
  label?: string,
): void {
  viewer ??= new PreviewViewer();
  const attached = viewer.root.parentElement === container;
  if (!attached) {
    container.textContent = "";
    container.appendChild(viewer.root);
  }
  viewer.show(preview, cards, !attached, label);
}
