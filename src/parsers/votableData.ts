/**
 * DOM-free VOTable cell decoding and schema mapping for TABLEDATA rows.
 * Keeps numeric/long/boolean/array/complex formatting pure for Vitest.
 */
import type { CellValue, TableColumnMeta, TableSchema } from "../core/tableTypes";
import type { ArrayShape, RawCell } from "./votableBinary";
import type { VotableFieldInfo } from "./votableParser";

export interface FieldPlan {
  name: string; datatype: string; arraysize: string;
  info: VotableFieldInfo; shape: ArrayShape; nullValue?: string;
}

const NUMERIC = ["unsignedByte", "short", "int", "long", "float", "double"];
const NUM_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function isStringType(datatype: string): boolean {
  return datatype === "char" || datatype === "unicodeChar";
}
export function isNumericScalar(field: FieldPlan): boolean {
  return NUMERIC.includes(field.datatype) && field.shape.scalar;
}

export function parseNumberText(raw: string): number | null {
  const text = raw.trim();
  if (text === "") return null;
  if (/^[+-]?nan$/i.test(text)) return NaN;
  if (/^\+?(?:inf|infinity)$/i.test(text)) return Infinity;
  if (/^-(?:inf|infinity)$/i.test(text)) return -Infinity;
  if (!NUM_RE.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) || Number.isNaN(value) ? value : null;
}
export function parseBoolText(raw: string): boolean | null {
  const text = raw.trim().toLowerCase();
  if (text === "t" || text === "1" || text === "true") return true;
  if (text === "f" || text === "0" || text === "false") return false;
  return null;
}
export function parseLongText(raw: string): bigint | null {
  let text = raw.trim();
  if (text === "") return null;
  let sign = 1n;
  if (text.startsWith("+")) text = text.slice(1);
  else if (text.startsWith("-")) { sign = -1n; text = text.slice(1); }
  if (/^\d+$/.test(text) || /^0[xX][0-9a-fA-F]+$/.test(text)) return sign * BigInt(text);
  return null;
}
export function formatNumber(value: number, single: boolean): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Inf";
  if (value === -Infinity) return "-Inf";
  return single ? String(Number(value.toPrecision(7))) : String(value);
}
const splitList = (raw: string): string[] => {
  const text = raw.trim();
  return text === "" ? [] : text.split(/[\s,]+/).filter((item) => item !== "");
};
function formatComplex(tokens: string[], single: boolean): string | null {
  if (tokens.length < 2) return null;
  const parts: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const re = parseNumberText(tokens[i]) ?? NaN, im = parseNumberText(tokens[i + 1]) ?? NaN;
    parts.push(`(${formatNumber(re, single)}, ${formatNumber(im, single)})`);
  }
  return parts.join(", ");
}

export function parseTableDataCell(field: FieldPlan, raw: string): RawCell {
  const { datatype, shape } = field;
  if (isStringType(datatype)) return raw;
  if (datatype === "bit") {
    const bits = raw.replace(/[\s,]/g, "");
    return bits === "" ? null : bits;
  }
  if (datatype === "boolean") {
    if (shape.scalar) return parseBoolText(raw);
    const tokens = splitList(raw);
    return tokens.length === 0 ? null
      : `[${tokens.map((token) => String(parseBoolText(token))).join(", ")}]`;
  }
  if (datatype === "floatComplex" || datatype === "doubleComplex") {
    const single = datatype === "floatComplex", tokens = splitList(raw);
    const formatted = formatComplex(tokens, single);
    if (formatted === null) return null;
    return shape.scalar ? formatted : `[${formatted}]`;
  }
  if (datatype === "long") {
    if (shape.scalar) return parseLongText(raw);
    const tokens = splitList(raw);
    if (tokens.length === 0) return null;
    return `[${tokens.map((token) => {
      const value = parseLongText(token);
      return value === null ? "null" : value.toString();
    }).join(", ")}]`;
  }
  if (shape.scalar) return parseNumberText(raw);
  const tokens = splitList(raw), single = datatype === "float";
  if (tokens.length === 0) return null;
  return `[${tokens.map((token) => {
    const value = parseNumberText(token);
    return value === null ? "null" : formatNumber(value, single);
  }).join(", ")}]`;
}

function matchesNull(field: FieldPlan, value: RawCell): boolean {
  if (field.nullValue === undefined || value === null) return false;
  if (isStringType(field.datatype)) return value === field.nullValue;
  if (field.datatype === "long" && field.shape.scalar) {
    const sentinel = parseLongText(field.nullValue);
    return typeof value === "bigint" && sentinel !== null && sentinel === value;
  }
  if (isNumericScalar(field)) {
    const sentinel = parseNumberText(field.nullValue);
    if (typeof value !== "number" || sentinel === null) return false;
    return Number.isNaN(sentinel) ? Number.isNaN(value) : sentinel === value;
  }
  if (field.datatype === "boolean" && field.shape.scalar) {
    const sentinel = parseBoolText(field.nullValue);
    return typeof value === "boolean" && sentinel !== null && sentinel === value;
  }
  return value === field.nullValue;
}

/** Build the shared schema and normalize raw cells, promoting unsafe longs. */
export function finalizeRows(
  fields: FieldPlan[], rawRows: RawCell[][],
): { rows: CellValue[][]; schema: TableSchema } {
  const unsafeLong = fields.map(() => false);
  for (const row of rawRows) {
    for (let c = 0; c < fields.length; c++) {
      const field = fields[c], value = row[c];
      if (field.datatype === "long" && field.shape.scalar && typeof value === "bigint" &&
        !Number.isSafeInteger(Number(value))) unsafeLong[c] = true;
    }
  }
  const columns: TableColumnMeta[] = fields.map((field, index) => {
    const meta: TableColumnMeta = {
      index, name: field.info.name, unit: field.info.unit, kind: "string", plottable: false,
    };
    if (isNumericScalar(field) && !(field.datatype === "long" && unsafeLong[index])) {
      meta.kind = "number"; meta.plottable = true;
    } else if (field.datatype === "boolean" && field.shape.scalar) {
      meta.kind = "boolean";
    }
    return meta;
  });
  const rows: CellValue[][] = rawRows.map((row) => row.map((raw, index) => {
    const field = fields[index];
    if (raw === null || matchesNull(field, raw)) return null;
    if (field.datatype === "long" && field.shape.scalar) {
      const big = typeof raw === "bigint" ? raw : BigInt(Number(raw));
      return unsafeLong[index] ? big.toString() : Number(big);
    }
    if (isNumericScalar(field)) {
      return typeof raw === "number" && !Number.isNaN(raw) ? raw : null;
    }
    if (field.datatype === "boolean" && field.shape.scalar) return typeof raw === "boolean" ? raw : null;
    return String(raw);
  }));
  return { rows, schema: { rowCount: rows.length, columns } };
}
