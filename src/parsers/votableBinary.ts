/**
 * DOM-free IVOA VOTable BINARY/BINARY2 decoding: pure TypeScript base64 and
 * big-endian primitive readers. Numeric/boolean scalars return JS values;
 * arrays, complex values and bit strings return formatted text.
 */
export type RawCell = number | bigint | boolean | string | null;
export interface BinaryField { name: string; datatype: string; arraysize: string; }
export interface ArrayShape {
  /** True when a 4-byte element count prefix precedes the payload. */
  variable: boolean;
  /** Product of fixed dimensions; 1 for scalars and for unbounded "*" arrays. */
  count: number;
  /** True for a non-variable single primitive (including arraysize="1"). */
  scalar: boolean;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decode whitespace-separated base64; rejects invalid characters/padding. */
export function decodeBase64(input: string): Uint8Array {
  const clean = input.replace(/\s+/g, "");
  if (clean === "") return new Uint8Array(0);
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error("Invalid base64 data in VOTable STREAM (bad characters, length or padding).");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64.indexOf(clean[i]), c1 = BASE64.indexOf(clean[i + 1]);
    const c2 = clean[i + 2] === "=" ? 0 : BASE64.indexOf(clean[i + 2]);
    const c3 = clean[i + 3] === "=" ? 0 : BASE64.indexOf(clean[i + 3]);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error("Invalid base64 data in VOTable STREAM (characters after padding).");
    }
    if (outPos < out.length) out[outPos++] = (c0 << 2) | (c1 >> 4);
    if (outPos < out.length) out[outPos++] = ((c1 & 15) << 4) | (c2 >> 2);
    if (outPos < out.length) out[outPos++] = ((c2 & 3) << 6) | c3;
  }
  return out;
}

function positiveInt(text: string, what: string): number {
  if (!/^[0-9]+$/.test(text)) throw new Error(`Invalid ${what} "${text}".`);
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${what} "${text}".`);
  return value;
}

/** Parse an IVOA arraysize without expanding variable payloads. */
export function parseArrayShape(datatype: string, raw: string | undefined): ArrayShape {
  const text = (raw ?? "").trim();
  const isString = datatype === "char" || datatype === "unicodeChar";
  if (text === "") return { variable: false, count: 1, scalar: !isString };
  if (isString) {
    if (text.endsWith("*")) {
      const bound = text.slice(0, -1);
      if (bound.includes("x")) throw new Error(`Unsupported string arraysize "${text}".`);
      return { variable: true, count: bound === "" ? 1 : positiveInt(bound, "arraysize"), scalar: false };
    }
    if (text.includes("x")) throw new Error(`Unsupported string arraysize "${text}".`);
    return { variable: false, count: positiveInt(text, "arraysize"), scalar: false };
  }
  if (text.endsWith("*")) {
    const bound = text.slice(0, -1);
    if (bound.includes("x")) throw new Error(`Unsupported multidimensional variable arraysize "${text}".`);
    return { variable: true, count: bound === "" ? 1 : positiveInt(bound, "arraysize"), scalar: false };
  }
  let count = 1;
  for (const dim of text.split("x")) count *= positiveInt(dim, "arraysize");
  if (!Number.isSafeInteger(count)) throw new Error(`Invalid arraysize "${text}": dimensions are too large.`);
  return { variable: false, count, scalar: count === 1 };
}

interface Cursor { bytes: Uint8Array; view: DataView; pos: number; }

function need(c: Cursor, count: number, what: string): void {
  const remaining = c.bytes.length - c.pos;
  if (!Number.isSafeInteger(count) || count < 0 || count > remaining) {
    throw new Error(`${what} is truncated: needed ${count} byte${count === 1 ? "" : "s"}, only ${remaining} remain`);
  }
}

function readLong(c: Cursor): bigint {
  need(c, 8, "long value");
  const hi = c.view.getInt32(c.pos, false), lo = c.view.getUint32(c.pos + 4, false);
  c.pos += 8;
  return BigInt(hi) * 0x100000000n + BigInt(lo);
}

function formatNumber(value: number, singlePrecision: boolean): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "Inf";
  if (value === -Infinity) return "-Inf";
  return singlePrecision ? String(Number(value.toPrecision(7))) : String(value);
}

function decodeAscii(c: Cursor, count: number): string {
  need(c, count, "char string");
  const end = c.pos + count;
  let out = "";
  for (let i = c.pos; i < end; i++) {
    if (c.bytes[i] === 0) break;
    out += String.fromCharCode(c.bytes[i]);
  }
  c.pos = end;
  return out;
}

function decodeUnicode(c: Cursor, count: number): string {
  need(c, count * 2, "unicodeChar string");
  const end = c.pos + count * 2;
  let out = "";
  for (let i = c.pos; i < end; i += 2) {
    const unit = (c.bytes[i] << 8) | c.bytes[i + 1];
    if (unit === 0) break;
    out += String.fromCharCode(unit);
  }
  c.pos = end;
  return out;
}

function readBits(c: Cursor, count: number): string {
  const byteCount = Math.ceil(count / 8);
  need(c, byteCount, "bit array");
  let out = "";
  for (let i = 0; i < count; i++) out += (c.bytes[c.pos + (i >> 3)] >> (7 - (i & 7))) & 1 ? "1" : "0";
  c.pos += byteCount;
  return out;
}

function readCount(c: Cursor): number {
  need(c, 4, "variable-length count");
  const value = c.view.getInt32(c.pos, false);
  c.pos += 4;
  if (value < 0) throw new Error(`negative variable-length count ${value}`);
  return value;
}

function readScalar(c: Cursor, datatype: string): number | bigint | boolean | null {
  switch (datatype) {
    case "boolean": {
      need(c, 1, "boolean value");
      const byte = c.bytes[c.pos++], ch = String.fromCharCode(byte);
      if (ch === "T" || ch === "t" || ch === "1") return true;
      if (ch === "F" || ch === "f" || ch === "0") return false;
      if (ch === "\0" || ch === "?" || ch === " ") return null;
      throw new Error(`invalid boolean byte 0x${byte.toString(16).padStart(2, "0")}`);
    }
    case "unsignedByte": need(c, 1, "unsignedByte value"); return c.bytes[c.pos++];
    case "short": { need(c, 2, "short value"); const v = c.view.getInt16(c.pos, false); c.pos += 2; return v; }
    case "int": { need(c, 4, "int value"); const v = c.view.getInt32(c.pos, false); c.pos += 4; return v; }
    case "long": return readLong(c);
    case "float": { need(c, 4, "float value"); const v = c.view.getFloat32(c.pos, false); c.pos += 4; return v; }
    case "double": { need(c, 8, "double value"); const v = c.view.getFloat64(c.pos, false); c.pos += 8; return v; }
    default: throw new Error(`unsupported VOTable datatype "${datatype}"`);
  }
}

function formatAtom(value: number | bigint | boolean | null, datatype: string): string {
  if (value === null) return "null";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "boolean") return value ? "true" : "false";
  return formatNumber(value, datatype === "float" || datatype === "floatComplex");
}

function readComplex(c: Cursor, datatype: string, shape: ArrayShape): string {
  const single = datatype === "floatComplex";
  const base = single ? "float" : "double";
  const readOne = (): string => {
    const re = readScalar(c, base) as number, im = readScalar(c, base) as number;
    return `(${formatNumber(re, single)}, ${formatNumber(im, single)})`;
  };
  if (shape.scalar) return readOne();
  const count = shape.variable ? readCount(c) : shape.count;
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(readOne());
  return `[${parts.join(", ")}]`;
}

function readCell(c: Cursor, field: BinaryField, shape: ArrayShape): RawCell {
  const { datatype } = field;
  if (datatype === "char" || datatype === "unicodeChar") {
    const count = shape.variable ? readCount(c) : shape.count;
    return datatype === "char" ? decodeAscii(c, count) : decodeUnicode(c, count);
  }
  if (datatype === "bit") return readBits(c, shape.variable ? readCount(c) : shape.count);
  if (datatype === "floatComplex" || datatype === "doubleComplex") return readComplex(c, datatype, shape);
  if (!["boolean", "unsignedByte", "short", "int", "long", "float", "double"].includes(datatype)) {
    throw new Error(`unsupported VOTable datatype "${datatype}"`);
  }
  if (shape.scalar) return readScalar(c, datatype);
  const count = shape.variable ? readCount(c) : shape.count;
  const parts: string[] = [];
  for (let i = 0; i < count; i++) parts.push(formatAtom(readScalar(c, datatype), datatype));
  return `[${parts.join(", ")}]`;
}

/**
 * Decode a BINARY or BINARY2 byte stream. In BINARY2, every cell's payload
 * is still consumed before the null flag is applied (null cells keep their
 * fixed-width or length-prefixed bytes in the stream).
 */
export function decodeBinaryTable(bytes: Uint8Array, fields: readonly BinaryField[], binary2: boolean): RawCell[][] {
  if (fields.length === 0) {
    if (bytes.length === 0) return [];
    throw new Error("Cannot decode a binary table with no FIELD columns.");
  }
  const shapes = fields.map((field) => parseArrayShape(field.datatype, field.arraysize));
  const c: Cursor = { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), pos: 0 };
  const maskBytes = Math.ceil(fields.length / 8), rows: RawCell[][] = [];
  while (c.pos < bytes.length) {
    const rowIndex = rows.length;
    let maskStart = -1;
    if (binary2) {
      need(c, maskBytes, `BINARY2 row ${rowIndex + 1} null flag`);
      maskStart = c.pos;
      c.pos += maskBytes;
    }
    const row: RawCell[] = [];
    for (let i = 0; i < fields.length; i++) {
      let value: RawCell;
      try {
        // Always read the payload first, even when BINARY2 marks it null.
        value = readCell(c, fields[i], shapes[i]);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(`Row ${rowIndex + 1}, column "${fields[i].name}": ${detail}.`);
      }
      if (binary2) {
        const byte = bytes[maskStart + (i >> 3)];
        if (((byte >> (7 - (i & 7))) & 1) === 1) value = null;
      }
      row.push(value);
    }
    rows.push(row);
  }
  return rows;
}
