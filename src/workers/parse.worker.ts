/// <reference lib="webworker" />
/**
 * Parse worker: identifies the file format via the file router, and for
 * FITS files also summarizes the HDU list and header cards. Summary errors
 * are reported alongside the format result instead of failing the request.
 */
import { routeFile } from "../core/fileRouter";
import { summarizeFits, type FitsSummary } from "../parsers/fitsParser";

export interface WorkerRequest {
  id: number;
  file: File;
}

export interface WorkerResult {
  format: string;
  reason: string;
  fileName: string;
  fileSize: number;
  fits?: FitsSummary;
  fitsError?: string;
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: WorkerResult;
  error?: string;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (event: MessageEvent<WorkerRequest>): Promise<void> => {
  const { id, file } = event.data;
  try {
    const { format, reason } = await routeFile(file);
    const result: WorkerResult = {
      format,
      reason,
      fileName: file.name,
      fileSize: file.size,
    };
    // Gzipped FITS is not supported yet: skip the summary when the route
    // came out of a gzip decompression sniff.
    if (format === "FITS" && !reason.startsWith("gzip:")) {
      try {
        result.fits = await summarizeFits(file);
      } catch (err) {
        result.fitsError = err instanceof Error ? err.message : String(err);
      }
    }
    const response: WorkerResponse = { id, ok: true, result };
    ctx.postMessage(response);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const response: WorkerResponse = { id, ok: false, error };
    ctx.postMessage(response);
  }
};