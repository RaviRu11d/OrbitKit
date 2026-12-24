/**
 * ECSV (.ecsv) parser: YAML header (js-yaml safe schema) + delimited body
 * using the shared RFC-4180 record tokenizer. Pure and DOM-free.
 */
import { JSON_SCHEMA, load, omapTag } from "js-yaml";
import type { CellValue, TableColumnMeta, TablePage, TableSchema } from "../core/tableTypes";
import { parseDelimitedRecord } from "./csvParser";

export interface EcsvMetaEntry { key: string; value: string; }
export interface EcsvColumnSpec { name: string; datatype: string; unit: string; description: string; }
export interface EcsvSummary {
  ecsvVersion: string; delimiter: " " | ","; rowCount: number; columnCount: number;
  schema: string; tableMeta: EcsvMetaEntry[]; columnSpecs: EcsvColumnSpec[];
}
export interface EcsvTable {
  readonly schema: TableSchema; readonly metadata: EcsvSummary; readonly headers: readonly string[];
  readonly text: string; readonly rowOffsets: readonly number[];
}
interface ColumnPlan extends EcsvColumnSpec { kind: TableColumnMeta["kind"]; int64: boolean; }

const ECSV_MAGIC = /^#\s*%ECSV\s+(\d+\.\d+)/;
const ECSV_YAML_SCHEMA = JSON_SCHEMA.withTags(omapTag);
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const NUMERIC_DATATYPE = /^(?:u?int(?:8|16|32|64)|float(?:16|32|64))$/;
const INT64_DATATYPE = /^u?int64$/;

const stripBom = (text: string): string =>
  text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readLine(text: string, start: number): { line: string; next: number } {
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
  let next = end;
  if (text[next] === "\r" && text[next + 1] === "\n") next += 2;
  else if (next < text.length) next += 1;
  return { line: text.slice(start, end), next };
}

function parseDelimiter(raw: unknown): " " | "," {
  if (raw === undefined) return " ";
  if (raw === " " || raw === ",") return raw;
  throw new Error(
    `Unsupported ECSV delimiter ${JSON.stringify(raw)}: ` +
      'only a single space (" ") or comma (",") is supported.',
  );
}

function parseSpecs(raw: unknown): ColumnPlan[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('ECSV header is missing a non-empty "datatype" list.');
  }
  return raw.map((entry: unknown, index: number): ColumnPlan => {
    if (!plainObject(entry)) {
      throw new Error(`ECSV datatype entry ${index + 1} must be a mapping.`);
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const datatype = typeof entry.datatype === "string" ? entry.datatype.trim() : "";
    if (name === "") throw new Error(`ECSV datatype entry ${index + 1} is missing a column name.`);
    if (datatype === "") throw new Error(`ECSV column "${name}" is missing a datatype.`);
    const subtype = typeof entry.subtype === "string" ? entry.subtype.trim() : "";
    const scalar = subtype === "";
    const numeric = scalar && NUMERIC_DATATYPE.test(datatype);
    const kind: TableColumnMeta["kind"] = numeric ? "number"
      : scalar && datatype === "bool" ? "boolean" : "string";
    return {
      name, datatype,
      unit: typeof entry.unit === "string" ? entry.unit : "",
      description: typeof entry.description === "string" ? entry.description : "",
      kind, int64: scalar && INT64_DATATYPE.test(datatype),
    };
  });
}

const joinKey = (prefix: string, key: string): string => prefix === "" ? key : `${prefix}.${key}`;
function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "null";
  return typeof value === "object" ? (JSON.stringify(value) ?? String(value)) : String(value);
}
const isOmapPairs = (value: unknown): value is Array<Record<string, unknown>> =>
  Array.isArray(value) && value.length > 0 &&
  value.every((item) => plainObject(item) && Object.keys(item).length === 1);

function flattenMeta(value: unknown, prefix: string, out: EcsvMetaEntry[]): void {
  if (isOmapPairs(value)) {
    for (const pair of value) {
      const key = Object.keys(pair)[0];
      flattenMeta(pair[key], joinKey(prefix, key), out);
    }
    return;
  }
  if (plainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0 && prefix !== "") { out.push({ key: prefix, value: "{}" }); return; }
    for (const [key, item] of entries) flattenMeta(item, joinKey(prefix, key), out);
    return;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) { if (prefix !== "") out.push({ key: prefix, value: "[]" }); return; }
    value.forEach((item, index) => flattenMeta(item, `${prefix}[${index}]`, out));
    return;
  }
  if (prefix !== "") out.push({ key: prefix, value: scalarText(value) });
}
function parseTableMeta(meta: unknown): EcsvMetaEntry[] {
  if (meta === undefined || meta === null) return [];
  if (!plainObject(meta) && !Array.isArray(meta)) return [{ key: "meta", value: scalarText(meta) }];
  const out: EcsvMetaEntry[] = [];
  flattenMeta(meta, "", out);
  return out;
}

function isUnsafeIntegerCell(raw: string): boolean {
  const text = raw.trim();
  if (text === "" || !NUMBER.test(text)) return false;
  const value = Number(text);
  return Number.isFinite(value) && Number.isInteger(value) && !Number.isSafeInteger(value);
}
function isBlankLine(text: string, start: number): boolean {
  let end = start;
  while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
  return text.slice(start, end).trim() === "";
}
function numericCell(raw: string): number | null {
  const text = raw.trim();
  if (text === "" || /^[+-]?nan$/i.test(text) || !NUMBER.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}
function boolCell(raw: string): boolean | null {
  const text = raw.trim().toLowerCase();
  if (text === "true" || text === "1") return true;
  if (text === "false" || text === "0") return false;
  return null;
}
function cellValue(column: TableColumnMeta, raw: string): CellValue {
  if (column.kind === "number") return numericCell(raw);
  if (column.kind === "boolean") return boolCell(raw);
  return raw === "" ? null : raw;
}

/** Parse ECSV text into a paged table handle plus display metadata. */
export function parseEcsv(input: string): EcsvTable {
  const text = stripBom(input);
  const first = readLine(text, 0);
  const magic = ECSV_MAGIC.exec(first.line);
  if (magic === null) {
    throw new Error(
      'Not an ECSV file: the first line must start with "# %ECSV <version>" ' +
        '(for example "# %ECSV 1.0").',
    );
  }
  const yamlLines: string[] = [];
  let pos = first.next;
  while (pos < text.length) {
    const record = readLine(text, pos);
    if (!record.line.startsWith("#")) break;
    yamlLines.push(record.line.startsWith("# ") ? record.line.slice(2) : record.line.slice(1));
    pos = record.next;
  }
  let doc: Record<string, unknown>;
  try {
    const loaded: unknown = load(yamlLines.join("\n"), { schema: ECSV_YAML_SCHEMA });
    if (!plainObject(loaded)) throw new Error("the header must be a YAML mapping");
    doc = loaded;
  } catch (err) {
    throw new Error(`Invalid ECSV header YAML: ${err instanceof Error ? err.message : String(err)}`);
  }
  const delimiter = parseDelimiter(doc.delimiter);
  const specs = parseSpecs(doc.datatype);
  const expected = specs.map((spec) => spec.name);
  if (pos >= text.length) {
    throw new Error(`ECSV data section is missing its header row; expected [${expected.join(", ")}].`);
  }
  const headerRecord = parseDelimitedRecord(text, pos, delimiter);
  const found = headerRecord.cells;
  if (found.length !== expected.length || found.some((cell, i) => cell !== expected[i])) {
    throw new Error(
      "ECSV column header row does not match datatype: " +
        `expected [${expected.join(", ")}] (${expected.length} columns) ` +
        `but found [${found.join(", ")}] (${found.length} columns).`,
    );
  }
  const rowOffsets: number[] = [];
  const unsafe = new Array<boolean>(specs.length).fill(false);
  pos = headerRecord.next;
  while (pos < text.length) {
    const start = pos;
    const record = parseDelimitedRecord(text, pos, delimiter);
    pos = record.next;
    if (isBlankLine(text, start)) continue;
    rowOffsets.push(start);
    for (let c = 0; c < specs.length; c++) {
      if (specs[c].int64 && !unsafe[c] && isUnsafeIntegerCell(record.cells[c] ?? "")) unsafe[c] = true;
    }
  }
  const columns: TableColumnMeta[] = specs.map((spec, index) => {
    const kind: TableColumnMeta["kind"] = spec.int64 && unsafe[index] ? "string" : spec.kind;
    return { index, name: spec.name, unit: spec.unit, kind, plottable: kind === "number" };
  });
  const rowCount = rowOffsets.length;
  const rawSchema = doc.schema;
  const schemaText = rawSchema === undefined || rawSchema === null ? ""
    : typeof rawSchema === "string" ? rawSchema : String(rawSchema);
  return {
    schema: { rowCount, columns },
    metadata: {
      ecsvVersion: magic[1], delimiter, rowCount, columnCount: specs.length, schema: schemaText,
      tableMeta: parseTableMeta(doc.meta),
      columnSpecs: specs.map(({ name, datatype, unit, description }) => ({ name, datatype, unit, description })),
    },
    headers: expected, text, rowOffsets,
  };
}

/** Read a Blob/File and parse it into an ECSV table handle. */
export async function parseEcsvBlob(file: Blob): Promise<EcsvTable> {
  return parseEcsv(await file.text());
}

/** Read a page using the same clamping rules as readCsvRows/readFitsTableRows. */
export function readEcsvRows(table: EcsvTable, startRow: number, count: number): TablePage {
  const total = table.schema.rowCount;
  const start = Math.min(Math.max(startRow, 0), total);
  const actual = Math.max(0, Math.min(count, total - start));
  if (actual === 0) return { startRow: start, rowCount: 0, totalRows: total, rows: [] };
  const rows: CellValue[][] = [];
  for (let i = 0; i < actual; i++) {
    const record = parseDelimitedRecord(table.text, table.rowOffsets[start + i], table.metadata.delimiter);
    rows.push(table.schema.columns.map((column) => cellValue(column, record.cells[column.index] ?? "")));
  }
  return { startRow: start, rowCount: actual, totalRows: total, rows };
}

/** Extract one plottable ECSV column; missing cells become NaN. */
export function readEcsvNumericColumn(table: EcsvTable, colIndex: number): Float64Array {
  const column = table.schema.columns[colIndex];
  if (column === undefined) throw new Error(`Table column ${colIndex} does not exist`);
  if (!column.plottable) throw new Error(`Table column ${colIndex} (${column.name}) is not numeric`);
  const out = new Float64Array(table.schema.rowCount);
  for (let i = 0; i < out.length; i++) {
    const record = parseDelimitedRecord(table.text, table.rowOffsets[i], table.metadata.delimiter);
    out[i] = numericCell(record.cells[colIndex] ?? "") ?? NaN;
  }
  return out;
}
