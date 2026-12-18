/**
 * Worker lifecycle manager (Phase 0): creates the parse worker, sends one
 * request per loadFile call, and supersedes (terminates + recreates) the
 * worker whenever a new file is loaded.
 */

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
  error?: string;
}

export class WorkerManager {
  #worker: Worker | null = null;
  #requestId = 0;
  #pendingReject: ((err: Error) => void) | null = null;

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
        // Ignore stale responses from superseded workers.
        if (event.data.id !== id) return;
        const data = event.data;
        this.#stopWorker();
        if (data.ok && data.result) {
          resolve(data.result);
        } else {
          reject(new Error(data.error ?? "worker failed without a message"));
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        if (id !== this.#requestId) return;
        const detail = event.message || "unknown error";
        this.#stopWorker(new Error(`parse worker crashed: ${detail}`));
      };

      worker.postMessage({ id, file });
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
  }
}