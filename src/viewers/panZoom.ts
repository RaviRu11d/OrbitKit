import {
  fitTransform,
  panBy,
  viewportToImagePixel,
  zoomAtPoint,
  zoomBounds,
  type ViewTransform,
} from "../utils/viewTransform";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Wheel zoom, pointer drag pan and double-click reset for an image canvas
 * inside a clipping viewport. The canvas keeps its natural pixel size and is
 * placed with a CSS translate + scale (transform-origin 0 0).
 */
export class PanZoomController {
  private readonly viewport: HTMLElement;
  private readonly onChange?: (t: ViewTransform, fitScale: number) => void;
  private canvas: HTMLCanvasElement;
  private imgW = 0;
  private imgH = 0;
  private transform: ViewTransform = { scale: 1, offsetX: 0, offsetY: 0 };
  private fitScale = 1;
  private fitted = true;
  private lastW = 0;
  private lastH = 0;
  private dragPointer: number | null = null;
  private dragX = 0;
  private dragY = 0;
  private readonly observer: ResizeObserver;

  constructor(
    viewport: HTMLElement,
    canvas: HTMLCanvasElement,
    onChange?: (t: ViewTransform, fitScale: number) => void,
  ) {
    this.viewport = viewport;
    this.canvas = canvas;
    this.onChange = onChange;
    viewport.addEventListener("wheel", this.handleWheel, { passive: false });
    viewport.addEventListener("pointerdown", this.handlePointerDown);
    viewport.addEventListener("pointermove", this.handlePointerMove);
    viewport.addEventListener("pointerup", this.handlePointerEnd);
    viewport.addEventListener("pointercancel", this.handlePointerEnd);
    viewport.addEventListener("lostpointercapture", this.handlePointerEnd);
    viewport.addEventListener("dblclick", this.handleDoubleClick);
    this.observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (box) this.handleResize(box.width, box.height);
    });
    this.observer.observe(viewport);
  }

  /** Disconnects resize observation before the viewer tree is discarded. */
  dispose(): void {
    this.observer.disconnect();
    this.viewport.classList.remove("is-dragging");
  }

  /** Sets the preview size in pixels and resets to a fitted view. */
  setImageSize(imgW: number, imgH: number): void {
    this.imgW = Math.max(0, imgW);
    this.imgH = Math.max(0, imgH);
    this.reset();
  }

  /** Updates the canvas element when the 2D fallback swaps it. */
  setCanvas(canvas: HTMLCanvasElement): void {
    this.canvas = canvas;
    this.apply();
  }

  /** Fits the image into the viewport, or leaves the fallback if unsized. */
  reset(): void {
    if (!this.hasImage()) return;
    const rect = this.viewport.getBoundingClientRect();
    this.fit(rect.width, rect.height);
    if (rect.width > 0 && rect.height > 0) {
      this.lastW = rect.width;
      this.lastH = rect.height;
    }
  }

  /** Viewport client position -> FITS preview pixel, or null outside it. */
  clientToImagePixel(
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null {
    if (!this.hasImage()) return null;
    const rect = this.viewport.getBoundingClientRect();
    return viewportToImagePixel(
      this.transform,
      clientX - rect.left,
      clientY - rect.top,
      this.imgW,
      this.imgH,
    );
  }

  private hasImage(): boolean {
    return this.imgW > 0 && this.imgH > 0;
  }

  private fit(width: number, height: number): void {
    const t = fitTransform(width, height, this.imgW, this.imgH);
    this.transform = t;
    this.fitScale = t.scale;
    this.fitted = true;
    this.apply();
  }

  private apply(): void {
    this.canvas.style.width = `${this.imgW}px`;
    this.canvas.style.height = `${this.imgH}px`;
    const t = this.transform;
    this.canvas.style.transform =
      `translate(${t.offsetX}px, ${t.offsetY}px) scale(${t.scale})`;
    this.onChange?.(t, this.fitScale);
  }

  private handleResize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    if (!this.hasImage()) {
      this.lastW = width;
      this.lastH = height;
      return;
    }
    // Fit scale changes with the viewport even when the user is zoomed in,
    // so zoom bounds and the % readout stay anchored to the new fit.
    const nextFit = fitTransform(width, height, this.imgW, this.imgH);
    if (this.fitted || this.lastW <= 0 || this.lastH <= 0 || !(this.transform.scale > 0)) {
      this.fit(width, height);
    } else {
      this.fitScale = nextFit.scale;
      const s = this.transform.scale;
      // Keep the image point that was under the old viewport center centered.
      const ix = (this.lastW / 2 - this.transform.offsetX) / s;
      const iy = (this.lastH / 2 - this.transform.offsetY) / s;
      this.transform = {
        scale: s,
        offsetX: width / 2 - ix * s,
        offsetY: height / 2 - iy * s,
      };
      this.apply();
    }
    this.lastW = width;
    this.lastH = height;
  }

  private handleWheel = (e: WheelEvent): void => {
    if (!this.hasImage()) return;
    e.preventDefault();
    const rect = this.viewport.getBoundingClientRect();
    const factor = Math.pow(1.0015, -clamp(e.deltaY, -300, 300));
    const bounds = zoomBounds(this.fitScale);
    this.transform = zoomAtPoint(
      this.transform,
      factor,
      e.clientX - rect.left,
      e.clientY - rect.top,
      bounds.minScale,
      bounds.maxScale,
    );
    this.fitted = false;
    this.apply();
  };

  private handlePointerDown = (e: PointerEvent): void => {
    if (!this.hasImage() || e.button !== 0 || this.dragPointer !== null) return;
    this.dragPointer = e.pointerId;
    this.dragX = e.clientX;
    this.dragY = e.clientY;
    try {
      this.viewport.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-released pointers cannot be captured.
    }
    this.viewport.classList.add("is-dragging");
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (this.dragPointer === null || e.pointerId !== this.dragPointer) return;
    if (!this.hasImage()) return;
    const dx = e.clientX - this.dragX;
    const dy = e.clientY - this.dragY;
    this.dragX = e.clientX;
    this.dragY = e.clientY;
    if (dx === 0 && dy === 0) return;
    this.transform = panBy(this.transform, dx, dy);
    this.fitted = false;
    this.apply();
  };

  private handlePointerEnd = (e: PointerEvent): void => {
    if (this.dragPointer === null || e.pointerId !== this.dragPointer) return;
    this.dragPointer = null;
    if (this.viewport.hasPointerCapture(e.pointerId)) {
      this.viewport.releasePointerCapture(e.pointerId);
    }
    this.viewport.classList.remove("is-dragging");
  };

  private handleDoubleClick = (): void => {
    if (!this.hasImage()) return;
    this.reset();
  };
}
