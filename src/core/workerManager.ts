/**
 * Worker lifecycle manager (Phase 0): creates the parse worker, sends one
 * request per loadFile call, and supersedes (terminates + recreates) the
 * worker whenever a new file is loaded. The worker stays alive after a
 * successful load so preview and table requests can reuse it.
 */

import type { Preview } from "../parsers/fitsPreview";
import type { Spectrum1D } from "../parsers/fitsPixels";
import type { FitsSummary } from "../parsers/fitsParser";
import type { GeoTiffSummary } from "../parsers/geotiffParser";
import type { CsvMetadata } from "../parsers/csvParser";
import type { VotableSummary } from "../parsers/votableParser";
import type { HierarchySummary } from "../parsers/hdf5Types";
import type { TablePage, TableSchema } from "./tableTypes";

export type { TablePage, TableSchema };

export interface FormatInfo {
  format: string;
  reason: string;
  fileName: string;
  fileSize: number;
  fits?: FitsSummary;
  fitsError?: string;
  geotiff?: GeoTiffSummary;
  geotiffError?: string;
  csv?: CsvMetadata;
  votable?: VotableSummary;
  hierarchy?: HierarchySummary;
  hierarchyError?: string;
}

/** Table requests served by the worker once a file is loaded. */
type TableRequest =
  | { type: "tableSchema"; hduIndex: number }
  | { type: "tablePage"; hduIndex: number; startRow: number; count: number }
  | { type: "tableColumn"; hduIndex: number; colIndex: number };

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: FormatInfo;
  preview?: Preview;
  geoTiffRaster?: Preview;
  spectrum?: Spectrum1D;
  tableSchema?: TableSchema;
  tablePage?: TablePage;
  tableColumn?: Float64Array;
  error?: string;
}

interface PendingPreview {
  resolve: (preview: Preview) => void;
  reject: (err: Error) => void;
}

interface PendingSpectrum {
  resolve: (spectrum: Spectrum1D) => void;
  reject: (err: Error) => void;
}

interface PendingTable {
  resolve: (data: WorkerResponse) => void;
  reject: (err: Error) => void;
}

export class WorkerManager {
  #worker: Worker | null = null;
  #requestId = 0;
  #pendingReject: ((err: Error) => void) | null = null;
  #pendingPreviews = new Map<number, PendingPreview>();
  #pendingRasters = new Map<number, PendingPreview>();
  #pendingSpectra = new Map<number, PendingSpectrum>();
  #pendingTables = new Map<number, PendingTable>();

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
        const pendingPreview = this.#pendingPreviews.get(data.id);
        if (pendingPreview) {
          this.#pendingPreviews.delete(data.id);
          if (data.ok && data.preview) {
            pendingPreview.resolve(data.preview);
          } else {
            pendingPreview.reject(
              new Error(data.error ?? "worker failed without a message"),
            );
          }
          return;
        }

        // GeoTIFF band responses use their own pending map, never a load result.
        const pendingRaster = this.#pendingRasters.get(data.id);
        if (pendingRaster) {
          this.#pendingRasters.delete(data.id);
          if (data.ok && data.geoTiffRaster) pendingRaster.resolve(data.geoTiffRaster);
          else pendingRaster.reject(new Error(data.error ?? "worker failed without a message"));
          return;
        }

        const pendingSpectrum = this.#pendingSpectra.get(data.id);
        if (pendingSpectrum) {
          this.#pendingSpectra.delete(data.id);
          if (data.ok && data.spectrum) {
            pendingSpectrum.resolve(data.spectrum);
          } else {
            pendingSpectrum.reject(
              new Error(data.error ?? "worker failed without a message"),
            );
          }
          return;
        }

        // Table responses are routed the same way, never as load results.
        const pendingTable = this.#pendingTables.get(data.id);
        if (pendingTable) {
          this.#pendingTables.delete(data.id);
          pendingTable.resolve(data);
          return;
        }

        if (data.ok && data.result) {
          // The worker stays alive so preview requests can reuse it.
          this.#pendingReject = null;
          resolve(data.result);
        } else {
          // Leave #pendingReject in place so #stopWorker rejects the load.
          this.#stopWorker(
            new Error(data.error ?? "worker failed without a message"),
          );
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        event.preventDefault();
        // Ignore crashes from superseded workers.
        if (this.#worker !== worker) return;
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
  requestPreview(hduIndex: number, maxDim: number, slice = 0): Promise<Preview> {
    const worker = this.#worker;
    if (!worker) {
      return Promise.reject(new Error("no file loaded"));
    }
    const id = ++this.#requestId;
    return new Promise<Preview>((resolve, reject) => {
      this.#pendingPreviews.set(id, { resolve, reject });
      worker.postMessage({ id, type: "preview", hduIndex, maxDim, slice });
    });
  }

  /** Decode one GeoTIFF IFD/band as a downsampled Preview (samples transferred). */
  requestGeoTiffRaster(ifdIndex: number, bandIndex: number, maxDim: number): Promise<Preview> {
    const worker = this.#worker;
    if (!worker) return Promise.reject(new Error("no file loaded"));
    const id = ++this.#requestId;
    return new Promise<Preview>((resolve, reject) => {
      this.#pendingRasters.set(id, { resolve, reject });
      worker.postMessage({ id, type: "geoTiffRaster", ifdIndex, bandIndex, maxDim });
    });
  }

  /** Extract a 1D IMAGE HDU as a spectrum (values and axis buffers transferred). */
  requestSpectrum(hduIndex: number): Promise<Spectrum1D> {
    const worker = this.#worker;
    if (!worker) {
      return Promise.reject(new Error("no file loaded"));
    }
    const id = ++this.#requestId;
    return new Promise<Spectrum1D>((resolve, reject) => {
      this.#pendingSpectra.set(id, { resolve, reject });
      worker.postMessage({ id, type: "spectrum", hduIndex });
    });
  }

  /** Schema of a BINTABLE/TABLE HDU, parsed once and cached in the worker. */
  getTableSchema(hduIndex: number): Promise<TableSchema> {
    return this.#requestTable({ type: "tableSchema", hduIndex }, (data) =>
      data.tableSchema,
    );
  }

  /** A window of decoded rows; only those row bytes are read. */
  getTablePage(
    hduIndex: number,
    startRow: number,
    count: number,
  ): Promise<TablePage> {
    return this.#requestTable(
      { type: "tablePage", hduIndex, startRow, count },
      (data) => data.tablePage,
    );
  }

  /** One numeric column as a Float64Array, transferred without a copy. */
  getTableColumn(hduIndex: number, colIndex: number): Promise<Float64Array> {
    return this.#requestTable(
      { type: "tableColumn", hduIndex, colIndex },
      (data) => data.tableColumn,
    );
  }

  /**
   * Send a table request and resolve it from the matching response. Each
   * call gets its own id, so concurrent requests (e.g. X and Y columns) all
   * settle independently; a superseding load rejects them via #stopWorker.
   */
  #requestTable<T>(
    request: TableRequest,
    pick: (data: WorkerResponse) => T | undefined,
  ): Promise<T> {
    const worker = this.#worker;
    if (!worker) {
      return Promise.reject(new Error("no file loaded"));
    }
    const id = ++this.#requestId;
    return new Promise<T>((resolve, reject) => {
      this.#pendingTables.set(id, {
        resolve: (data) => {
          const value = data.ok ? pick(data) : undefined;
          if (value === undefined) {
            reject(new Error(data.error ?? "worker failed without a message"));
          } else {
            resolve(value);
          }
        },
        reject,
      });
      worker.postMessage({ id, ...request });
    });
  }

  /**
   * Terminate this manager's worker and reject every in-flight request so a
   * closed tab cannot leak responses or keep a worker alive. Idempotent.
   */
  dispose(): void {
    this.#stopWorker(new Error("worker disposed"));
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
      for (const pending of this.#pendingRasters.values()) {
        pending.reject(err);
      }
      for (const pending of this.#pendingSpectra.values()) {
        pending.reject(err);
      }
      for (const pending of this.#pendingTables.values()) {
        pending.reject(err);
      }
    }
    this.#pendingPreviews.clear();
    this.#pendingRasters.clear();
    this.#pendingSpectra.clear();
    this.#pendingTables.clear();
  }
}
