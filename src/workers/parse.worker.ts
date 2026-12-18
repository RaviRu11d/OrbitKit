/// <reference lib="webworker" />
/**
 * Parse worker: identifies the file format via the file router, and for
 * FITS files also summarizes the HDU list and header cards. Summary errors
 * are reported alongside the format result instead of failing the request.
 *
 * The worker stays alive after a successful load so it can serve preview
 * requests; the last loaded File and the scanHdus result are kept here.
 */
import { routeFile } from "../core/fileRouter";
import { summarizeFits, type FitsSummary } from "../parsers/fitsParser";
import { scanHdus, type HduInfo } from "../parsers/fitsHdus";
import { readPreview, type Preview } from "../parsers/fitsPreview";

export interface LoadRequest {
  id: number;
  type: "load";
  file: File;
}

export interface PreviewRequest {
  id: number;
  type: "preview";
  hduIndex: number;
  maxDim: number;
}

export type WorkerRequest = LoadRequest | PreviewRequest;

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
  preview?: Preview;
  error?: string;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

// State from the most recent load, kept for preview requests.
let lastFile: File | null = null;
let lastHdus: HduInfo[] = [];

ctx.onmessage = async (event: MessageEvent<WorkerRequest>): Promise<void> => {
  const { id } = event.data;
  if (event.data.type === "preview") {
    await handlePreview(id, event.data.hduIndex, event.data.maxDim);
    return;
  }
  await handleLoad(id, event.data.file);
};

async function handleLoad(id: number, file: File): Promise<void> {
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
        lastFile = file;
        lastHdus = await scanHdus(file);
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
}

async function handlePreview(
  id: number,
  hduIndex: number,
  maxDim: number,
): Promise<void> {
  try {
    if (!lastFile) {
      throw new Error("no file loaded");
    }
    const hdu = lastHdus[hduIndex];
    if (!hdu) {
      throw new Error(`HDU ${hduIndex} not found`);
    }
    const preview = await readPreview(lastFile, hdu, maxDim);
    const response: WorkerResponse = { id, ok: true, preview };
    ctx.postMessage(response, [preview.data.buffer]);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const response: WorkerResponse = { id, ok: false, error };
    ctx.postMessage(response);
  }
}