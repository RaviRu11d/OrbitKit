/**
 * Lazy Apache Parquet parser (DOM-free): byte-range AsyncBuffer over Blob/File,
 * footer metadata on open, row-group paging and single-column reads on demand.
 */
import {
  parquetMetadataAsync, parquetRead, parquetSchema,
  type AsyncBuffer, type Compressors, type FileMetaData, type SchemaElement, type SchemaTree,
} from "hyparquet";
import { decompress as decompressZstd } from "fzstd";
import { decompressBrotli } from "hyparquet-compressors/src/brotli.js";
import { gunzip } from "hyparquet-compressors/src/gzip.js";
import { decompressLz4, decompressLz4Raw } from "hyparquet-compressors/src/lz4.js";
import type { CellValue, TableColumnMeta, TablePage, TableSchema } from "../core/tableTypes";
import type { CsvMetadata } from "./csvParser";

export interface ParquetMetaEntry { key: string; value: string; }
export interface ParquetColumnSpec { name: string; type: string; physicalType: string; logicalType: string; nullable: boolean; compression: string; }
export interface ParquetSummary extends CsvMetadata {
  format: "PARQUET"; parquetVersion: number; rowGroupCount: number; createdBy: string; codecs: string[];
  keyValueMeta: ParquetMetaEntry[]; columnSpecs: ParquetColumnSpec[];
}
export interface ParquetTable {
  readonly schema: TableSchema; readonly metadata: ParquetSummary; readonly rawMetadata: FileMetaData; readonly file: AsyncBuffer;
}
const META_VALUE_MAX = 400;
const PAR1 = [0x50, 0x41, 0x52, 0x31];
/** Pure-JS decompressors only; omitting SNAPPY lets hyparquet use its built-in JS decoder. */
const compressors: Compressors = {
  GZIP: (input, outputLength) => gunzip(input, new Uint8Array(outputLength)),
  BROTLI: decompressBrotli,
  ZSTD: (input) => decompressZstd(input),
  LZ4: decompressLz4,
  LZ4_RAW: decompressLz4Raw,
};
const SUPPORTED_CODECS = new Set(["UNCOMPRESSED", "SNAPPY", ...Object.keys(compressors)]);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER), MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
interface BaseKind { kind: TableColumnMeta["kind"]; plottable: boolean; int64: boolean; }
const STR: BaseKind = { kind: "string", plottable: false, int64: false };
const NUM: BaseKind = { kind: "number", plottable: true, int64: false };
const BOOL: BaseKind = { kind: "boolean", plottable: false, int64: false };
const INT64: BaseKind = { kind: "number", plottable: true, int64: true };

/** Byte-range AsyncBuffer over a Blob/File; never reads the full file. */
export function createParquetAsyncBuffer(blob: Blob): AsyncBuffer {
  return { byteLength: blob.size,
    slice: (start, end = blob.size) => blob.slice(start, Math.min(end, blob.size)).arrayBuffer() };
}
const isPar1 = (bytes: Uint8Array): boolean =>
  bytes.length >= 4 && PAR1.every((byte, index) => bytes[index] === byte);
const truncateMetaValue = (value: string): string => value.length <= META_VALUE_MAX ? value : `${value.slice(0, META_VALUE_MAX)}… (${value.length} chars total)`;
/** Reject LZO and any codec without a bundled decompressor. */
export function assertSupportedCodecs(codecs: readonly string[]): void {
  for (const codec of codecs) if (!SUPPORTED_CODECS.has(codec)) throw new Error(
    `Unsupported Parquet compression codec "${codec}". Supported codecs: ` +
      `${[...SUPPORTED_CODECS].join(", ")}.`,
  );
}
function columnCodecs(metadata: FileMetaData, name?: string): string[] {
  const codecs: string[] = [];
  for (const group of metadata.row_groups) for (const column of group.columns) {
    const meta = column.meta_data; if (meta?.codec === undefined) continue;
    if (name !== undefined && meta.path_in_schema[0] !== name) continue;
    if (!codecs.includes(meta.codec)) codecs.push(meta.codec);
  }
  return codecs;
}
function logicalLabel(el: SchemaElement): string {
  const logical = el.logical_type;
  if (logical === undefined) return el.converted_type ?? "";
  if (logical.type === "DECIMAL") return `DECIMAL(${logical.precision},${logical.scale})`;
  if (logical.type === "INTEGER") {
    return `INTEGER(${logical.bitWidth},${logical.isSigned ? "signed" : "unsigned"})`;
  }
  if (logical.type === "TIME" || logical.type === "TIMESTAMP") return `${logical.type}(${logical.unit})`;
  return logical.type;
}
const isDecimal = (el: SchemaElement): boolean => el.converted_type === "DECIMAL" || el.logical_type?.type === "DECIMAL";
function isTemporal(el: SchemaElement): boolean {
  const converted = el.converted_type, type = el.logical_type?.type;
  if (converted === "DATE" || converted === "TIME_MILLIS" || converted === "TIME_MICROS" ||
    converted === "TIMESTAMP_MILLIS" || converted === "TIMESTAMP_MICROS") return true;
  return type === "DATE" || type === "TIME" || type === "TIMESTAMP";
}
function classifyColumn(tree: SchemaTree): BaseKind {
  const el = tree.element; if (tree.children.length > 0 || el.type === undefined) return STR;
  if (el.type === "BOOLEAN") return BOOL;
  if (isDecimal(el) || el.logical_type?.type === "FLOAT16") return NUM;
  if (el.type === "FLOAT" || el.type === "DOUBLE") return NUM;
  if (el.type === "INT32") return isTemporal(el) ? STR : NUM;
  if (el.type === "INT64") return isTemporal(el) ? STR : INT64;
  return STR;
}
function toBigIntStat(value: unknown): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return null;
}
/** O(row-groups) INT64/UINT64 safety check from statistics; missing stats => unsafe. */
function isSafeInt64(tree: SchemaTree, metadata: FileMetaData): boolean {
  if (Number(metadata.num_rows) === 0) return true;
  let sawGroup = false;
  for (const group of metadata.row_groups) {
    if (group.num_rows === 0n) continue;
    const column = group.columns.find((candidate) => {
      const path = candidate.meta_data?.path_in_schema;
      return path !== undefined && path.length === 1 && path[0] === tree.element.name;
    });
    const stats = column?.meta_data?.statistics;
    const min = toBigIntStat(stats?.min_value ?? stats?.min);
    const max = toBigIntStat(stats?.max_value ?? stats?.max);
    if (min === null || max === null || min > max || min < MIN_SAFE || max > MAX_SAFE) return false;
    sawGroup = true;
  }
  return sawGroup;
}
function buildSchema(metadata: FileMetaData, tree: SchemaTree): TableSchema {
  const columns: TableColumnMeta[] = tree.children.map((child, index) => {
    const base = classifyColumn(child); const unsafe = base.int64 && !isSafeInt64(child, metadata);
    return {
      index, name: child.element.name, unit: "", kind: unsafe ? "string" : base.kind, plottable: !unsafe && base.plottable,
    };
  });
  return { rowCount: Number(metadata.num_rows), columns };
}
function buildColumnSpecs(metadata: FileMetaData, children: readonly SchemaTree[]): ParquetColumnSpec[] {
  return children.map((child) => {
    const el = child.element, physicalType = el.type ?? "GROUP", logicalType = logicalLabel(el);
    return {
      name: el.name, physicalType, logicalType,
      type: logicalType !== "" && logicalType !== physicalType ? `${physicalType} (${logicalType})` : physicalType,
      nullable: el.repetition_type !== "REQUIRED", compression: columnCodecs(metadata, el.name).join(", "),
    };
  });
}
function buildSummary(
  metadata: FileMetaData, schema: TableSchema, children: readonly SchemaTree[], codecs: string[],
): ParquetSummary {
  return {
    format: "PARQUET", parquetVersion: metadata.version, delimiter: ",", commentLines: 0,
    hasHeader: true, rowCount: schema.rowCount, columnCount: schema.columns.length,
    rowGroupCount: metadata.row_groups.length, createdBy: metadata.created_by ?? "", codecs,
    keyValueMeta: (metadata.key_value_metadata ?? []).map((entry) => ({
      key: entry.key, value: truncateMetaValue(entry.value ?? ""),
    })),
    columnSpecs: buildColumnSpecs(metadata, children),
  };
}
function wrapParquetError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  if (/^(Truncated|Not a Parquet|Corrupt Parquet|Unsupported Parquet)/.test(message)) return err instanceof Error ? err : new Error(message);
  if (/footer != PAR1/.test(message)) return new Error(
    'Truncated or corrupt Parquet file: the footer does not end with "PAR1" (the file may be incomplete).',
  );
  if (/metadata length/.test(message)) return new Error(`Corrupt Parquet metadata: ${message}`);
  if (/too short/.test(message)) return new Error(`Truncated Parquet file: ${message}`);
  return err instanceof Error ? err : new Error(`Could not parse Parquet file: ${message}`);
}
/** Read footer metadata and build the lazy table handle. */
export async function parseParquetBlob(blob: Blob): Promise<ParquetTable> {
  try {
    if (blob.size < 12) throw new Error(
      `Truncated or invalid Parquet file: ${blob.size} bytes is too small to contain ` +
        'the "PAR1" header, metadata length, and "PAR1" footer.',
    );
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (!isPar1(head)) throw new Error(
      'Not a Parquet file: missing "PAR1" magic bytes at the start of the file.',
    );
    const tail = new Uint8Array(await blob.slice(blob.size - 4, blob.size).arrayBuffer());
    if (!isPar1(tail)) throw new Error(
      'Truncated or corrupt Parquet file: footer does not end with "PAR1" (the file may be incomplete).',
    );
    const file = createParquetAsyncBuffer(blob);
    const rawMetadata = await parquetMetadataAsync(file);
    const tree = parquetSchema(rawMetadata);
    const codecs = columnCodecs(rawMetadata);
    assertSupportedCodecs(codecs);
    const schema = buildSchema(rawMetadata, tree);
    const metadata = buildSummary(rawMetadata, schema, tree.children, codecs);
    return { schema, metadata, rawMetadata, file };
  } catch (err) {
    throw wrapParquetError(err);
  }
}
async function readColumns(table: ParquetTable, columns: string[], rowStart?: number, rowEnd?: number): Promise<unknown[][]> {
  let rows: unknown[][] = [];
  await parquetRead({
    file: table.file, metadata: table.rawMetadata, compressors, columns, rowStart, rowEnd,
    onComplete: (decoded: any[][]) => { rows = decoded; },
  });
  return rows;
}
const hexBytes = (bytes: Uint8Array): string =>
  "0x" + Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
function stringifyCell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  if (value instanceof Uint8Array) return hexBytes(value);
  try {
    return JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === "bigint") return item.toString();
      if (item instanceof Date) return Number.isNaN(item.getTime()) ? String(item) : item.toISOString();
      if (item instanceof Uint8Array) return hexBytes(item);
      return item;
    }) ?? String(value);
  } catch {
    return String(value);
  }
}
function formatCell(column: TableColumnMeta, value: unknown): CellValue {
  if (value === null || value === undefined) return null;
  if (column.kind === "number") {
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return value;
    if (typeof value === "boolean") return value ? 1 : 0;
    const numeric = Number(value);
    return Number.isNaN(numeric) ? null : numeric;
  }
  if (column.kind === "boolean") return typeof value === "boolean" ? value : Boolean(value);
  return stringifyCell(value);
}
/** Read a clamped row window; hyparquet reads only intersecting row groups. */
export async function readParquetRows(table: ParquetTable, startRow: number, count: number): Promise<TablePage> {
  const total = table.schema.rowCount;
  const start = Math.min(Math.max(startRow, 0), total);
  const actual = Math.max(0, Math.min(count, total - start));
  if (actual === 0) return { startRow: start, rowCount: 0, totalRows: total, rows: [] };
  const columns = table.schema.columns.map((column) => column.name);
  const decoded = columns.length === 0
    ? Array.from({ length: actual }, () => [] as unknown[])
    : await readColumns(table, columns, start, start + actual);
  const rows = decoded.map((row) =>
    table.schema.columns.map((column, index) => formatCell(column, row[index])));
  return { startRow: start, rowCount: actual, totalRows: total, rows };
}
/** Read one plottable column via columnar projection (only that chunk). */
export async function readParquetNumericColumn(table: ParquetTable, colIndex: number): Promise<Float64Array> {
  const column = table.schema.columns[colIndex];
  if (column === undefined) throw new Error(`Table column ${colIndex} does not exist`);
  if (!column.plottable) throw new Error(`Table column ${colIndex} (${column.name}) is not numeric`);
  const decoded = table.schema.rowCount === 0 ? [] : await readColumns(table, [column.name]);
  const out = new Float64Array(table.schema.rowCount);
  for (let i = 0; i < out.length; i++) {
    const value = decoded[i]?.[0];
    if (value === null || value === undefined) out[i] = NaN;
    else if (typeof value === "bigint") out[i] = Number(value);
    else if (typeof value === "number") out[i] = value;
    else if (typeof value === "boolean") out[i] = value ? 1 : 0;
    else out[i] = Number(value);
  }
  return out;
}
