/// <reference lib="webworker" />
/**
 * Parse worker (Phase 0): identifies the file format only, via the file
 * router. No format parsing happens here.
 */
import { routeFile } from "../core/fileRouter";

export interface WorkerRequest {
  id: number;
  file: File;
}

export interface WorkerResult {
  format: string;
  reason: string;
  fileName: string;
  fileSize: number;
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
    const response: WorkerResponse = {
      id,
      ok: true,
      result: { format, reason, fileName: file.name, fileSize: file.size },
    };
    ctx.postMessage(response);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const response: WorkerResponse = { id, ok: false, error };
    ctx.postMessage(response);
  }
};