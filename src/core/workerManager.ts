/**
 * Worker lifecycle manager (Phase 0): creates the parse worker, sends one
 * request per loadFile call, and supersedes (terminates + recreates) the
 * worker whenever a new file is loaded. The worker stays alive after a
 * successful load so preview requests can reuse it.
 */

import type { Preview } from "../parsers/fitsPreview";
import type { FitsSummary } from "../parsers/fitsParser";

export interface FormatInfo {
  format: string;
  reason: string;
  fileName: string;
  fileSize: number;
  fits?: FitsSummary;
  fitsError?: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: FormatInfo;
  preview?: Preview;
  error?: string;
}

interface PendingPreview {
  resolve: (preview: Preview) => void;
  reject: (err: Error) => void;
}

export class WorkerManager {
  #worker: Worker | null = null;
  #requestId = 0;
  #pendingReject: ((err: Error) => void) | null = null;
  #pendingPreviews = new Map<number, PendingPreview>();

  loadFile(file: File): Promise<FormatInfo> {
    // A new load always supersedes the previous one.
    this.#stopWorker(new Error("superseded"));

    const id = ++this.#requestId;
    const worker = new Worker(
      new URL("../workers/parse.worker.ts", import.meta.url),
      { type: "module" },
    );
    this.#worker = worker;

    return new Promise<FormatInfo>((resolve, reject) => {
      this.#pendingReject = reject;

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        // Ignore responses from superseded workers.
        if (this.#worker !== worker) return;
        const data = event.data;

        // Preview responses are routed to their pending request.
        const pending = this.#pendingPreviews.get(data.id);
        if (pending) {
          this.#pendingPreviews.delete(data.id);
          if (data.ok && data.preview) {
            pending.resolve(data.preview);
          } else {
            pending.reject(
              new Error(data.error ?? "worker failed without a message"),
            );
          }
          return;
        }

        this.#pendingReject = null;
        if (data.ok && data.result) {
          // The worker stays alive so preview requests can reuse it.
          resolve(data.result);
        } else {
          this.#stopWorker(
            new Error(data.error ?? "worker failed without a message"),
          );
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        if (id !== this.#requestId) return;
        const detail = event.message || "unknown error";
        this.#stopWorker(new Error(`parse worker crashed: ${detail}`));
      };

      worker.postMessage({ id, type: "load", file });
    });
  }

  /**
   * Request a downscaled preview of an already-loaded file's HDU. Rejects
   * with "no file loaded" when nothing is loaded yet, and with "superseded"
   * when a new file is dropped while the request is in flight.
   */
  requestPreview(hduIndex: number, maxDim: number): Promise<Preview> {
    const worker = this.#worker;
    if (!worker) {
      return Promise.reject(new Error("no file loaded"));
    }
    const id = ++this.#requestId;
    return new Promise<Preview>((resolve, reject) => {
      this.#pendingPreviews.set(id, { resolve, reject });
      worker.postMessage({ id, type: "preview", hduIndex, maxDim });
    });
  }

  #stopWorker(err?: Error): void {
    if (this.#worker) {
      this.#worker.terminate();
      this.#worker = null;
    }
    const reject = this.#pendingReject;
    this.#pendingReject = null;
    if (reject && err) reject(err);
    if (err) {
      for (const pending of this.#pendingPreviews.values()) {
        pending.reject(err);
      }
    }
    this.#pendingPreviews.clear();
  }
}