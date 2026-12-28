import type { Card } from "../parsers/fitsHeader";
import type { Preview } from "../parsers/fitsPreview";
import {
  getColormapLut,
  mapToRgba,
  type ColormapName,
} from "../utils/colormaps";
import {
  formatPixelValue, samplePreviewPixel, type PixelSample,
} from "../utils/cursorReadout";
import { exportImagePng } from "../utils/exportImage";
import {
  computeLimits,
  type IntervalMode,
  type Limits,
  type StretchMode,
} from "../utils/stretch";
import { parseWcs, type WcsParseResult } from "../utils/wcs";
import {
  COLORMAP_OPTIONS, INTERVAL_OPTIONS, STRETCH_OPTIONS, createLabeled, createSelect,
} from "./imageControls";
import { PanZoomController } from "./panZoom";
import { ReadoutBar } from "./readoutBar";
import { WebGL2ImageRenderer } from "./webglRenderer";

/** Optional replacement for the FITS/WCS readout line (null sample = no hover). */
export type ReadoutFormatter = (sample: PixelSample | null) => string;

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
  private readoutFormatter: ReadoutFormatter | null = null;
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
      this.updateReadout(sample);
    });
    viewport.addEventListener("pointerleave", () => this.resetReadout());
    viewport.addEventListener("dblclick", () => this.resetReadout());
    this.root.append(toolbar, viewport, this.readout.element, this.caption);
    if (this.gl) this.gl.setColormap(getColormapLut(this.colormap));
  }

  /** Shows `preview`, uploading its samples only when it is a new image. */
  show(
    preview: Preview,
    cards: readonly Card[] | undefined,
    refit = false,
    label = "",
    readoutFormatter: ReadoutFormatter | null = null,
  ): void {
    this.label = label;
    this.readoutFormatter = readoutFormatter;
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
    this.updateReadout(null);
  }

  private updateReadout(sample: PixelSample | null): void {
    if (this.readoutFormatter) this.readout.element.textContent = this.readoutFormatter(sample);
    else this.readout.update(sample, this.wcsResult);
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

  /** Releases GPU resources and detaches this viewer's DOM tree. */
  dispose(): void {
    this.gl?.dispose();
    this.gl = null;
    this.ctx = null;
    this.panZoom?.dispose();
    this.panZoom = null;
    this.preview = null;
    this.root.remove();
  }
}

export interface ImageViewer {
  /** Shows an image in `container`, keeping controls and canvas alive. */
  render(
    container: HTMLElement,
    preview: Preview,
    cards?: readonly Card[],
    label?: string,
    readoutFormatter?: ReadoutFormatter | null,
  ): void;
  dispose(): void;
}

/**
 * Creates one persistent image viewer owned by a single tab/HDU view.
 * Detaching its tree when switching HDUs keeps the canvas and WebGL context.
 */
export function createImageViewer(): ImageViewer {
  const viewer = new PreviewViewer();
  return {
    render(container, preview, cards, label, readoutFormatter = null) {
      const attached = viewer.root.parentElement === container;
      if (!attached) {
        container.textContent = "";
        container.appendChild(viewer.root);
      }
      viewer.show(preview, cards, !attached, label, readoutFormatter);
    },
    dispose: () => viewer.dispose(),
  };
}
