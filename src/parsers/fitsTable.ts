/**
 * FITS table (BINTABLE / ASCII TABLE) schema and row reading. FITS storage
 * details (TFORM, byte offsets, TSCAL/TZERO, TNULL) stay inside this module;
 * callers only see TableSchema/TablePage. Rows are read lazily through
 * Blob.slice so large tables are never decoded whole.
 */

import {
  type CellValue,
  type ColumnKind,
  type TableColumnMeta,
  type TablePage,
  type TableSchema,
} from "../core/tableTypes";
import { type Card, type CardValue, headerToMap } from "./fitsHeader";
import { type HduInfo } from "./fitsHdus";

/** A table column plus the FITS storage details needed to decode it. */
export interface FitsTableColumn extends TableColumnMeta {
  tform: string; // TFORMn, trimmed and uppercased
  byteOffset: number; // field offset within a row
  byteWidth: number; // bytes per field
  repeat: number; // TFORM repeat; 1 for ASCII TABLE
  typeCode: string; // single-letter TFORM type code
  tscal: number; // TSCALn, default 1
  tzero: number; // TZEROn, default 0
  tnull?: number | string; // TNULLn (integer for BINTABLE, text for TABLE)
}

/** Parsed layout of a table HDU. */
export interface FitsTableSchema {
  kind: "BINTABLE" | "TABLE";
  rowCount: number;
  rowBytes: number;
  columns: FitsTableColumn[];
}

/** FITS limit on table columns; also stops corrupt TFIELDS values spinning. */
const MAX_COLUMNS = 9999;

/** Rows are read in chunks of at most this many bytes. */
const CHUNK_BYTES = 4 * 1024 * 1024;

/** Bytes per element for BINTABLE codes whose width scales with repeat. */
const TYPE_BYTES: Record<string, number> = {
  L: 1, B: 1, I: 2, J: 4, K: 8, A: 1, E: 4, D: 8, C: 8, M: 16,
};

/** Type codes that decode to one numeric value. */
const NUMERIC_CODES = "BIJKED";

/** Read an integer keyword, falling back to whenMissing. */
function intOf(map: Record<string, CardValue>, name: string, whenMissing: number): number {
  const value = map[name];
  return typeof value === "number" && Number.isFinite(value) ? value : whenMissing;
}

/** Read a string keyword trimmed, or "" when absent. */
function strOf(map: Record<string, CardValue>, name: string): string {
  const value = map[name];
  return typeof value === "string" ? value.trim() : "";
}

/** Read TNULLn as a number or string, or undefined when absent/unusable. */
function nullOf(map: Record<string, CardValue>, name: string): number | string | undefined {
  const value = map[name];
  return typeof value === "number" || typeof value === "string" ? value : undefined;
}

/** Common column fields shared by both table kinds. */
function columnBase(map: Record<string, CardValue>, i: number, tform: string) {
  return {
    index: i - 1,
    name: strOf(map, `TTYPE${i}`) || `COL_${i}`,
    unit: strOf(map, `TUNIT${i}`),
    tform,
    tscal: intOf(map, `TSCAL${i}`, 1),
    tzero: intOf(map, `TZERO${i}`, 0),
    tnull: nullOf(map, `TNULL${i}`),
  };
}

/** Byte width of one BINTABLE field, including P/Q/X special cases. */
function bintableWidth(code: string, repeat: number): number {
  if (code === "X") return Math.ceil(repeat / 8);
  if (code === "P" || code === "Q") return repeat === 0 ? 0 : code === "P" ? 8 : 16;
  return (TYPE_BYTES[code] ?? 0) * repeat;
}

/** Kind and plottable flag for a BINTABLE column. */
function bintableKind(code: string, repeat: number): { kind: ColumnKind; plottable: boolean } {
  if (code === "A") return { kind: "string", plottable: false };
  if (repeat === 0) return { kind: "unsupported", plottable: false };
  if (code === "L") return { kind: repeat === 1 ? "boolean" : "vector", plottable: false };
  if (!NUMERIC_CODES.includes(code)) return { kind: "unsupported", plottable: false };
  return repeat === 1 ? { kind: "number", plottable: true } : { kind: "vector", plottable: false };
}

/** Parse an ASCII TABLE Fortran TFORM: Aw, Iw, Fw.d, Ew.d or Dw.d. */
function asciiFormat(tform: string, i: number): { code: string; width: number } {
  const match = /^([AIFED])(\d+)(?:\.\d+)?$/.exec(tform);
  if (match === null) throw new Error(`Unsupported ASCII table TFORM${i}: ${tform}`);
  return { code: match[1], width: Number(match[2]) };
}

/** Parse the schema of a BINTABLE or ASCII TABLE HDU. */
export function parseFitsTableSchema(hdu: HduInfo, cards: readonly Card[]): FitsTableSchema {
  if (hdu.kind !== "BINTABLE" && hdu.kind !== "TABLE") {
    throw new Error(`Not a table HDU: ${hdu.kind}`);
  }
  const map = headerToMap([...cards]);
  const tfields = Math.min(Math.max(intOf(map, "TFIELDS", 0), 0), MAX_COLUMNS);
  const columns: FitsTableColumn[] = [];
  let byteOffset = 0;

  for (let i = 1; i <= tfields; i++) {
    const tform = strOf(map, `TFORM${i}`).toUpperCase();
    if (tform === "") throw new Error(`Table column ${i} is missing TFORM${i}`);
    const base = columnBase(map, i, tform);
    if (hdu.kind === "BINTABLE") {
      const match = /^(\d*)([A-Z])/.exec(tform);
      const repeat = match === null || match[1] === "" ? 1 : Number(match[1]);
      const typeCode = match === null ? tform : match[2];
      const byteWidth = bintableWidth(typeCode, repeat);
      columns.push({
        ...base,
        ...bintableKind(typeCode, repeat),
        byteOffset,
        byteWidth,
        repeat,
        typeCode,
      });
      byteOffset += byteWidth;
    } else {
      const format = asciiFormat(tform, i);
      const tbcol = intOf(map, `TBCOL${i}`, 0);
      if (tbcol < 1) throw new Error(`Table column ${i} is missing TBCOL${i}`);
      columns.push({
        ...base,
        kind: format.code === "A" ? "string" : "number",
        plottable: format.code !== "A",
        byteOffset: tbcol - 1,
        byteWidth: format.width,
        repeat: 1,
        typeCode: format.code,
      });
    }
  }

  return {
    kind: hdu.kind,
    rowCount: Math.max(0, intOf(map, "NAXIS2", 0)),
    rowBytes: Math.max(0, intOf(map, "NAXIS1", 0)),
    columns,
  };
}

/** Strip the FITS storage details, leaving the format-agnostic contract. */
export function toPublicTableSchema(schema: FitsTableSchema): TableSchema {
  const toMeta = ({ index, name, unit, kind, plottable }: FitsTableColumn): TableColumnMeta => ({
    index, name, unit, kind, plottable,
  });
  return { rowCount: schema.rowCount, columns: schema.columns.map(toMeta) };
}

/** Read `count` whole rows starting at startRow as a big-endian DataView. */
async function readRows(
  file: Blob,
  hdu: HduInfo,
  schema: FitsTableSchema,
  startRow: number,
  count: number,
): Promise<DataView> {
  const start = hdu.dataStart + startRow * schema.rowBytes;
  const end = start + count * schema.rowBytes;
  if (end > file.size) throw new Error("FITS table data is truncated");
  return new DataView(await file.slice(start, end).arrayBuffer());
}

/** Decode length bytes at `at` as a 7-bit ASCII string. */
function asciiAt(view: DataView, at: number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i++) text += String.fromCharCode(view.getUint8(at + i) & 0x7f);
  return text;
}

/** Apply TSCAL/TZERO, returning null when the result is not finite. */
function scale(raw: number, col: FitsTableColumn): number | null {
  const value = raw * col.tscal + col.tzero;
  return Number.isFinite(value) ? value : null;
}

/** Read a big-endian integer field as a JS number. */
function integerAt(view: DataView, at: number, code: string): number {
  if (code === "B") return view.getUint8(at);
  if (code === "I") return view.getInt16(at, false);
  if (code === "J") return view.getInt32(at, false);
  return Number(view.getBigInt64(at, false));
}

/** Decode one BINTABLE cell at `at`. */
function bintableCell(view: DataView, at: number, col: FitsTableColumn): CellValue {
  if (col.kind === "vector") return `[${col.repeat} ${col.typeCode}]`;
  if (col.kind === "unsupported") return `[${col.tform}]`;
  const code = col.typeCode;
  if (code === "A") return asciiAt(view, at, col.byteWidth).replace(/[ \u0000]+$/, "");
  if (code === "L") {
    const byte = view.getUint8(at);
    return byte === 0x54 ? true : byte === 0x46 ? false : null;
  }
  if (code === "E" || code === "D") {
    const raw = code === "E" ? view.getFloat32(at, false) : view.getFloat64(at, false);
    return Number.isFinite(raw) ? scale(raw, col) : null;
  }
  const raw = integerAt(view, at, code);
  return col.tnull !== undefined && raw === col.tnull ? null : scale(raw, col);
}

/** Decode one ASCII TABLE cell at `at`. */
function asciiTableCell(view: DataView, at: number, col: FitsTableColumn): CellValue {
  const text = asciiAt(view, at, col.byteWidth).trim();
  if (text === "" || (col.tnull !== undefined && text === String(col.tnull).trim())) return null;
  if (col.kind === "string") return text;
  const value = Number(text.replace(/[dD]/, "E"));
  return Number.isFinite(value) ? scale(value, col) : null;
}

/** Read a page of decoded cells; only the requested row bytes are sliced. */
export async function readFitsTableRows(
  file: Blob,
  hdu: HduInfo,
  schema: FitsTableSchema,
  startRow: number,
  count: number,
): Promise<TablePage> {
  const start = Math.min(Math.max(startRow, 0), schema.rowCount);
  const actualCount = Math.max(0, Math.min(count, schema.rowCount - start));
  if (actualCount === 0 || schema.rowBytes === 0) {
    return { startRow: start, rowCount: 0, totalRows: schema.rowCount, rows: [] };
  }
  const view = await readRows(file, hdu, schema, start, actualCount);
  const rows = Array.from({ length: actualCount }, (_, row) => {
    const base = row * schema.rowBytes;
    return schema.columns.map((col) => {
      const at = base + col.byteOffset;
      return schema.kind === "BINTABLE" ? bintableCell(view, at, col) : asciiTableCell(view, at, col);
    });
  });
  return { startRow: start, rowCount: actualCount, totalRows: schema.rowCount, rows };
}

/** Read one plottable column as a Float64Array, NaN for missing values. */
export async function readFitsNumericColumn(
  file: Blob,
  hdu: HduInfo,
  schema: FitsTableSchema,
  colIndex: number,
): Promise<Float64Array> {
  const col = schema.columns[colIndex];
  if (col === undefined) throw new Error(`Table column ${colIndex} does not exist`);
  if (!col.plottable) throw new Error(`Table column ${colIndex} (${col.name}) is not numeric`);
  const out = new Float64Array(schema.rowCount);
  if (schema.rowBytes === 0) return out.fill(NaN);
  const chunkRows = Math.max(1, Math.floor(CHUNK_BYTES / schema.rowBytes));
  const bintable = schema.kind === "BINTABLE";
  for (let start = 0; start < schema.rowCount; start += chunkRows) {
    const count = Math.min(chunkRows, schema.rowCount - start);
    const view = await readRows(file, hdu, schema, start, count);
    for (let row = 0; row < count; row++) {
      const at = row * schema.rowBytes + col.byteOffset;
      const cell = bintable ? bintableCell(view, at, col) : asciiTableCell(view, at, col);
      out[start + row] = typeof cell === "number" && Number.isFinite(cell) ? cell : NaN;
    }
  }
  return out;
}
