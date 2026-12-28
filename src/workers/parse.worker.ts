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
import type { TablePage, TableSchema } from "../core/tableTypes";
import type { CsvMetadata } from "../parsers/csvParser";
import type { EcsvSummary } from "../parsers/ecsvParser";
import { decompressGzipFits } from "../parsers/gzipFits";
import { summarizeFits, type FitsSummary } from "../parsers/fitsParser";
import { scanHdus, type HduInfo } from "../parsers/fitsHdus";
import { readPreview, type Preview } from "../parsers/fitsPreview";
import { readSpectrum1D, type Spectrum1D } from "../parsers/fitsPixels";
import {
  parseFitsTableSchema, readFitsNumericColumn, readFitsTableRows, toPublicTableSchema, type FitsTableSchema,
} from "../parsers/fitsTable";
import type { VotableSummary } from "../parsers/votableParser";
import type { GeoTiffSummary } from "../parsers/geotiffParser";
import type { HierarchySummary } from "../parsers/hdf5Types";
import { loadTabularTable, loadVotableTables, tableAt, type ActiveTable } from "./tabularLoader";
import { handleGeoTiffRequest, loadGeoTiff, resetGeoTiff, type GeoTiffRasterRequest } from "./rasterLoader";
import {
  handleHierarchyRequest, isHierarchyActive, loadHierarchy, resetHierarchy, type HierarchyWorkerRequest,
} from "./hierarchyLoader";

export interface LoadRequest {
  id: number;
  type: "load";
  file: File;
}

export interface PreviewRequest { id: number; type: "preview"; hduIndex: number; maxDim: number; slice?: number; }
export interface SpectrumRequest { id: number; type: "spectrum"; hduIndex: number; }
export interface TableSchemaRequest { id: number; type: "tableSchema"; hduIndex: number; }
export interface TablePageRequest { id: number; type: "tablePage"; hduIndex: number; startRow: number; count: number; }
export interface TableColumnRequest { id: number; type: "tableColumn"; hduIndex: number; colIndex: number; }

export type WorkerRequest =
  | LoadRequest | PreviewRequest | SpectrumRequest | TableSchemaRequest
  | TablePageRequest | TableColumnRequest | GeoTiffRasterRequest;

export interface WorkerResult {
  format: string; reason: string; fileName: string; fileSize: number;
  fits?: FitsSummary; fitsError?: string;
  geotiff?: GeoTiffSummary; geotiffError?: string;
  csv?: CsvMetadata | EcsvSummary; votable?: VotableSummary;
  hierarchy?: HierarchySummary; hierarchyError?: string;
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: WorkerResult;
  preview?: Preview;
  geoTiffRaster?: Preview;
  spectrum?: Spectrum1D;
  tableSchema?: TableSchema;
  tablePage?: TablePage;
  tableColumn?: Float64Array;
  error?: string;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

// State from the most recent load, kept for preview and table requests.
let lastFile: Blob | null = null;
let lastHdus: HduInfo[] = [];

// Parsed table schemas for the current file, keyed by HDU index.
const tableSchemas = new Map<number, FitsTableSchema>();
let lastTables: ActiveTable[] = [];

ctx.onmessage = async (event: MessageEvent<WorkerRequest>): Promise<void> => {
  const request = event.data;
  const { id } = request;
  if (request.type === "load") { await handleLoad(id, request.file); return; }
  if (request.type === "geoTiffRaster") { await handleGeoTiffRequest(ctx, request); return; }
  if (isHierarchyActive()) {
    await handleHierarchyRequest(ctx, request as HierarchyWorkerRequest);
    return;
  }
  switch (request.type) {
    case "preview":
      await handlePreview(id, request.hduIndex, request.maxDim, request.slice ?? 0);
      return;
    case "spectrum":
      await handleSpectrum(id, request.hduIndex);
      return;
    case "tableSchema":
      await handleTableSchema(id, request.hduIndex);
      return;
    case "tablePage":
      await handleTablePage(id, request.hduIndex, request.startRow, request.count);
      return;
    case "tableColumn":
      await handleTableColumn(id, request.hduIndex, request.colIndex);
      return;
  }
};

async function handleLoad(id: number, file: File): Promise<void> {
  // A new file supersedes all cached and in-flight state for the old one.
  lastFile = null;
  lastHdus = [];
  tableSchemas.clear();
  lastTables = [];
  resetGeoTiff();
  resetHierarchy();
  try {
    const { format, reason, compression } = await routeFile(file);
    const result: WorkerResult = {
      format,
      reason,
      fileName: file.name,
      fileSize: file.size,
    };
    if (format === "FITS") {
      try {
        let source: Blob = file;
        if (compression === "gzip") {
          const unpacked = await decompressGzipFits(file);
          source = unpacked.blob;
          result.reason += `; gzip decompressed to ${unpacked.uncompressedBytes} bytes`;
        }
        lastFile = source;
        lastHdus = await scanHdus(source);
        result.fits = await summarizeFits(source);
      } catch (err) {
        result.fitsError = err instanceof Error ? err.message : String(err);
      }
    }
    if (format === "GEOTIFF") {
      try { result.geotiff = await loadGeoTiff(file); }
      catch (err) { result.geotiffError = err instanceof Error ? err.message : String(err); }
    }
    if (format === "HDF5" || format === "NETCDF3") {
      try { result.hierarchy = await loadHierarchy(format, file); }
      catch (err) { result.hierarchyError = err instanceof Error ? err.message : String(err); }
    }
    if (format === "VOTABLE") {
      const votable = await loadVotableTables(file);
      lastTables = votable.tables;
      result.votable = votable.metadata;
    } else {
      const loaded = await loadTabularTable(format, file);
      if (loaded !== null) {
        lastTables = [loaded.table];
        result.csv = loaded.metadata;
      }
    }
    const response: WorkerResponse = { id, ok: true, result };
    ctx.postMessage(response);
  } catch (err) {
    postFailure(id, err);
  }
}

async function handlePreview(id: number, hduIndex: number, maxDim: number, slice: number): Promise<void> {
  try {
    if (!lastFile) {
      throw new Error("no file loaded");
    }
    const hdu = lastHdus[hduIndex];
    if (!hdu) {
      throw new Error(`HDU ${hduIndex} not found`);
    }
    const preview = await readPreview(lastFile, hdu, maxDim, slice);
    const response: WorkerResponse = { id, ok: true, preview };
    ctx.postMessage(response, [preview.data.buffer]);
  } catch (err) {
    postFailure(id, err);
  }
}

async function handleSpectrum(id: number, hduIndex: number): Promise<void> {
  try {
    if (!lastFile) throw new Error("no file loaded");
    const hdu = lastHdus[hduIndex];
    if (!hdu) throw new Error(`HDU ${hduIndex} not found`);
    const spectrum = await readSpectrum1D(lastFile, hdu, hdu.cards);
    ctx.postMessage(
      { id, ok: true, spectrum } satisfies WorkerResponse,
      [spectrum.values.buffer, spectrum.axis.buffer],
    );
  } catch (err) {
    postFailure(id, err);
  }
}

/** Look up the cached table schema for an HDU, parsing it on first use. */
function getOrParseTableSchema(hduIndex: number): {
  file: Blob;
  hdu: HduInfo;
  schema: FitsTableSchema;
} {
  const file = lastFile;
  if (!file) {
    throw new Error("no file loaded");
  }
  const hdu = lastHdus[hduIndex];
  if (!hdu) {
    throw new Error(`HDU ${hduIndex} not found`);
  }
  if (hdu.kind !== "BINTABLE" && hdu.kind !== "TABLE") {
    throw new Error(`HDU ${hduIndex} is not a table`);
  }
  let schema = tableSchemas.get(hduIndex);
  if (schema === undefined) {
    schema = parseFitsTableSchema(hdu, hdu.cards);
    tableSchemas.set(hduIndex, schema);
  }
  return { file, hdu, schema };
}

/** Report a failed request to the manager. */
function postFailure(id: number, err: unknown): void {
  const error = err instanceof Error ? err.message : String(err);
  const response: WorkerResponse = { id, ok: false, error };
  ctx.postMessage(response);
}

/** Return the active table at the HDU index (VOTABLE resource index), or null when the file is FITS. */
function activeTableForHdu(hduIndex: number): ActiveTable | null {
  if (lastTables.length === 0) return null;
  return tableAt(lastTables, hduIndex);
}

async function handleTableSchema(id: number, hduIndex: number): Promise<void> {
  try {
    const table = activeTableForHdu(hduIndex);
    const tableSchema = table
      ? table.schema
      : toPublicTableSchema(getOrParseTableSchema(hduIndex).schema);
    ctx.postMessage({ id, ok: true, tableSchema } satisfies WorkerResponse);
  } catch (err) {
    postFailure(id, err);
  }
}

async function handleTablePage(id: number, hduIndex: number, startRow: number, count: number): Promise<void> {
  try {
    const table = activeTableForHdu(hduIndex);
    let tablePage: TablePage;
    if (table) {
      tablePage = await table.getRows(startRow, count);
    } else {
      const { file, hdu, schema } = getOrParseTableSchema(hduIndex);
      tablePage = await readFitsTableRows(file, hdu, schema, startRow, count);
    }
    ctx.postMessage({ id, ok: true, tablePage } satisfies WorkerResponse);
  } catch (err) {
    postFailure(id, err);
  }
}

async function handleTableColumn(id: number, hduIndex: number, colIndex: number): Promise<void> {
  try {
    const table = activeTableForHdu(hduIndex);
    let tableColumn: Float64Array;
    if (table) {
      tableColumn = await table.getNumericColumn(colIndex);
    } else {
      const { file, hdu, schema } = getOrParseTableSchema(hduIndex);
      tableColumn = await readFitsNumericColumn(file, hdu, schema, colIndex);
    }
    // Transfer the buffer so the column arrives without a copy.
    ctx.postMessage(
      { id, ok: true, tableColumn } satisfies WorkerResponse,
      [tableColumn.buffer],
    );
  } catch (err) {
    postFailure(id, err);
  }
}