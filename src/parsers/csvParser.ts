/**
 * RFC-4180 CSV/TSV parser producing the shared table contract. The decoded
 * text is kept once and rows are indexed by offset; pages and columns are
 * decoded on demand without building a full string[][] copy.
 */
import type { CellValue, TableColumnMeta, TablePage, TableSchema } from "../core/tableTypes";

export type CsvDelimiter = "," | "\t" | " ";
export interface CsvMetadata {
  delimiter: CsvDelimiter;
  rowCount: number;
  columnCount: number;
  commentLines: number;
  hasHeader: boolean;
}
export interface CsvTable {
  readonly schema: TableSchema;
  readonly metadata: CsvMetadata;
  readonly headers: readonly string[];
  readonly text: string;
  readonly rowOffsets: readonly number[];
}

const MISSING = new Set(["", "nan", "null", "na"]);
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const INTEGER = /^[+-]?\d+$/;

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
function skipLine(text: string, pos: number): number {
  const len = text.length;
  while (pos < len && text[pos] !== "\n" && text[pos] !== "\r") pos++;
  if (pos < len) pos += text[pos] === "\r" && text[pos + 1] === "\n" ? 2 : 1;
  return pos;
}
function skipPreamble(text: string): { pos: number; commentLines: number } {
  let pos = 0;
  let commentLines = 0;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === "#") {
      commentLines++;
      pos = skipLine(text, pos);
    } else if (ch === "\r" || ch === "\n") {
      pos = skipLine(text, pos);
    } else break;
  }
  return { pos, commentLines };
}
function isMissing(raw: string): boolean {
  return MISSING.has(raw.trim().toLowerCase());
}
function parseNumber(raw: string): number | null {
  const text = raw.trim();
  if (!NUMBER.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}
function isPlottableNumber(raw: string): boolean {
  const text = raw.trim();
  const value = parseNumber(text);
  if (value === null) return false;
  return !INTEGER.test(text) || Number.isSafeInteger(value);
}

export interface ParsedRecord {
  cells: string[];
  next: number;
}

function isBoundary(text: string, pos: number, delimiter: CsvDelimiter): boolean {
  const ch = text[pos];
  return ch === delimiter || ch === "\n" || ch === "\r";
}
/** Decode one record, handling quotes, escaped quotes and embedded newlines. */
export function parseDelimitedRecord(text: string, start: number, delimiter: CsvDelimiter): ParsedRecord {
  const cells: string[] = [];
  const len = text.length;
  let pos = start;
  for (;;) {
    let field = "";
    if (pos < len && text[pos] === '"') {
      pos++;
      while (pos < len) {
        const ch = text[pos];
        if (ch === '"') {
          if (text[pos + 1] === '"') {
            field += '"';
            pos += 2;
            continue;
          }
          pos++;
          break;
        }
        field += ch;
        pos++;
      }
      // Be lenient about stray characters after a closing quote.
      while (pos < len && !isBoundary(text, pos, delimiter)) field += text[pos++];
    } else {
      const from = pos;
      while (pos < len && !isBoundary(text, pos, delimiter)) pos++;
      field = text.slice(from, pos);
    }
    cells.push(field);
    if (pos >= len) return { cells, next: pos };
    if (text[pos] === delimiter) {
      pos++;
      if (pos >= len) {
        cells.push("");
        return { cells, next: pos };
      }
      continue;
    }
    pos += text[pos] === "\r" && text[pos + 1] === "\n" ? 2 : 1;
    return { cells, next: pos };
  }
}

/** Choose the delimiter from the file name first, then from content. */
export function detectCsvDelimiter(sampleText: string, fileName?: string): CsvDelimiter {
  const lower = (fileName ?? "").toLowerCase();
  if (lower.endsWith(".tsv") || lower.endsWith(".tab")) return "\t";
  if (lower.endsWith(".csv")) return ",";
  const sample = stripBom(sampleText);
  const { pos } = skipPreamble(sample);
  let tabs = 0;
  let commas = 0;
  let inQuotes = false;
  for (let i = pos; i < sample.length; i++) {
    const ch = sample[i];
    if (inQuotes) {
      if (ch === '"') {
        if (sample[i + 1] === '"') i++;
        else inQuotes = false;
      }
    } else if (ch === '"') inQuotes = true;
    else if (ch === "\n" || ch === "\r") break;
    else if (ch === "\t") tabs++;
    else if (ch === ",") commas++;
  }
  return tabs > commas ? "\t" : ",";
}

/** Parse text into a compact table handle; the first record is the header. */
export function parseCsvHeaderAndIndex(
  input: string,
  fileName?: string,
  explicitDelimiter?: CsvDelimiter,
): CsvTable {
  const text = stripBom(input);
  const delimiter = explicitDelimiter ?? detectCsvDelimiter(text, fileName);
  const preamble = skipPreamble(text);
  let pos = preamble.pos;
  let headers: string[] = [];
  let hasHeader = false;
  if (pos < text.length) {
    const headerRecord = parseDelimitedRecord(text, pos, delimiter);
    headers = headerRecord.cells.map((name, index) => name.trim() || `COL_${index + 1}`);
    hasHeader = true;
    pos = headerRecord.next;
  }

  const width = headers.length;
  const sawValue = new Array<boolean>(width).fill(false);
  const numeric = new Array<boolean>(width).fill(true);
  const rowOffsets: number[] = [];
  let pendingBlanks: number[] = [];
  while (pos < text.length) {
    const start = pos;
    const record = parseDelimitedRecord(text, pos, delimiter);
    pos = record.next;
    if (record.cells.length === 1 && record.cells[0].trim() === "") {
      pendingBlanks.push(start);
      continue;
    }
    // Interior blank records are rows; blank records at EOF are dropped.
    rowOffsets.push(...pendingBlanks, start);
    pendingBlanks = [];
    for (let c = 0; c < width; c++) {
      const raw = record.cells[c] ?? "";
      if (isMissing(raw)) continue;
      sawValue[c] = true;
      if (numeric[c] && !isPlottableNumber(raw)) numeric[c] = false;
    }
  }

  const columns: TableColumnMeta[] = headers.map((name, index) => {
    const isNumeric = sawValue[index] && numeric[index];
    return { index, name, unit: "", kind: isNumeric ? "number" : "string", plottable: isNumeric };
  });
  const rowCount = rowOffsets.length;
  return {
    schema: { rowCount, columns },
    metadata: {
      delimiter,
      rowCount,
      columnCount: width,
      commentLines: preamble.commentLines,
      hasHeader,
    },
    headers,
    text,
    rowOffsets,
  };
}

/** Read a Blob/File and parse it into a CSV table handle. */
export async function parseCsvBlob(
  file: Blob,
  fileName?: string,
  explicitDelimiter?: CsvDelimiter,
): Promise<CsvTable> {
  const named = file as Blob & { name?: string };
  return parseCsvHeaderAndIndex(await file.text(), fileName ?? named.name, explicitDelimiter);
}

function cellValue(column: TableColumnMeta, raw: string): CellValue {
  if (isMissing(raw)) return null;
  return column.kind === "number" ? parseNumber(raw) ?? null : raw;
}

/** Read a page using the same clamping rules as readFitsTableRows. */
export function readCsvRows(table: CsvTable, startRow: number, count: number): TablePage {
  const total = table.schema.rowCount;
  const start = Math.min(Math.max(startRow, 0), total);
  const actual = Math.max(0, Math.min(count, total - start));
  if (actual === 0) return { startRow: start, rowCount: 0, totalRows: total, rows: [] };
  const rows: CellValue[][] = [];
  for (let i = 0; i < actual; i++) {
    const record = parseDelimitedRecord(table.text, table.rowOffsets[start + i], table.metadata.delimiter);
    rows.push(
      table.schema.columns.map((column) =>
        cellValue(column, record.cells[column.index] ?? ""),
      ),
    );
  }
  return { startRow: start, rowCount: actual, totalRows: total, rows };
}

/** Extract one plottable column; missing cells become NaN. */
export function readCsvNumericColumn(table: CsvTable, colIndex: number): Float64Array {
  const column = table.schema.columns[colIndex];
  if (column === undefined) throw new Error(`Table column ${colIndex} does not exist`);
  if (!column.plottable) {
    throw new Error(`Table column ${colIndex} (${column.name}) is not numeric`);
  }
  const out = new Float64Array(table.schema.rowCount);
  for (let i = 0; i < out.length; i++) {
    const record = parseDelimitedRecord(table.text, table.rowOffsets[i], table.metadata.delimiter);
    const raw = record.cells[colIndex] ?? "";
    out[i] = isMissing(raw) ? NaN : parseNumber(raw) ?? NaN;
  }
  return out;
}
