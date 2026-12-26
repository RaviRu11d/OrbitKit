/**
 * Pure, DOM-free IVOA VOTable 1.1-1.5 parser. Extracts every TABLE under
 * nested RESOURCE blocks, decodes TABLEDATA/BINARY/BINARY2 into paged table
 * handles, and maps fields to the shared TableSchema contract.
 */
import type { TablePage, TableSchema } from "../core/tableTypes";
import { attr, parseXml, type XmlNode } from "./xmlScanner";
import {
  decodeBase64, decodeBinaryTable, parseArrayShape, type ArrayShape, type RawCell,
} from "./votableBinary";
import {
  finalizeRows, parseTableDataCell, type FieldPlan,
} from "./votableData";

export type VotableEncoding = "TABLEDATA" | "BINARY" | "BINARY2" | "NONE";
export interface VotableFieldInfo {
  name: string; id: string; datatype: string; arraysize: string; unit: string;
  ucd: string; utype: string; xtype: string; description: string;
}
export interface VotableParamInfo {
  name: string; id: string; datatype: string; arraysize: string; unit: string;
  ucd: string; utype: string; xtype: string; value: string; description: string;
}
export interface VotableInfoEntry {
  name: string; value: string; id: string; unit: string; ucd: string; utype: string; xtype: string;
}
export interface VotableCoosysInfo {
  id: string; system: string; equinox: string; epoch: string; text: string;
}
export interface VotableTableSummary {
  index: number; name: string; id: string; resource: string; resourceDescription: string;
  description: string; encoding: VotableEncoding; rowCount: number; columnCount: number;
  fields: VotableFieldInfo[]; params: VotableParamInfo[]; infos: VotableInfoEntry[];
  coosys: VotableCoosysInfo[];
}
/** Structured-clone-friendly metadata sent across the worker boundary. */
export interface VotableSummary { version: string; tables: VotableTableSummary[]; }
export interface ParsedVotableTable {
  summary: VotableTableSummary; schema: TableSchema;
  getRows(startRow: number, count: number): TablePage;
  getNumericColumn(colIndex: number): Float64Array;
}
export interface ParsedVotable { version: string; summary: VotableSummary; tables: ParsedVotableTable[]; }

interface Scope { infos: VotableInfoEntry[]; params: VotableParamInfo[]; coosys: VotableCoosysInfo[]; }

const DATATYPES = new Set([
  "boolean", "bit", "unsignedByte", "short", "int", "long", "char",
  "unicodeChar", "float", "double", "floatComplex", "doubleComplex",
]);
const childrenNamed = (node: XmlNode, name: string): XmlNode[] =>
  node.children.filter((child) => child.name === name);
const textOf = (node: XmlNode): string =>
  node.children.reduce((sum, child) => sum + textOf(child), node.text);
const descriptionOf = (node: XmlNode): string => {
  const desc = node.children.find((child) => child.name === "DESCRIPTION");
  return desc === undefined ? "" : textOf(desc).trim();
};
const optional = (node: XmlNode, name: string): string => (attr(node, name) ?? "").trim();

function readInfos(node: XmlNode): VotableInfoEntry[] {
  return childrenNamed(node, "INFO").map((info) => ({
    name: optional(info, "name"), value: attr(info, "value") ?? info.text.trim(),
    id: optional(info, "ID"), unit: optional(info, "unit"), ucd: optional(info, "ucd"),
    utype: optional(info, "utype"), xtype: optional(info, "xtype"),
  }));
}
function readParams(node: XmlNode): VotableParamInfo[] {
  return childrenNamed(node, "PARAM").map((param) => ({
    name: optional(param, "name") || optional(param, "ID") || "Param",
    id: optional(param, "ID"), datatype: optional(param, "datatype") || "char",
    arraysize: optional(param, "arraysize"), unit: optional(param, "unit"),
    ucd: optional(param, "ucd"), utype: optional(param, "utype"), xtype: optional(param, "xtype"),
    value: attr(param, "value") ?? param.text.trim(), description: descriptionOf(param),
  }));
}
function readCoosys(node: XmlNode): VotableCoosysInfo[] {
  return childrenNamed(node, "COOSYS").map((coosys) => ({
    id: optional(coosys, "ID"), system: optional(coosys, "system"),
    equinox: optional(coosys, "equinox"), epoch: optional(coosys, "epoch"),
    text: coosys.text.trim(),
  }));
}
function readField(node: XmlNode, index: number): FieldPlan {
  const datatype = optional(node, "datatype");
  const arraysize = optional(node, "arraysize");
  const name = optional(node, "name") || optional(node, "ID") || `Column ${index + 1}`;
  if (!DATATYPES.has(datatype)) {
    throw new Error(`FIELD "${name}" has unsupported datatype "${datatype || "(missing)"}".`);
  }
  let shape: ArrayShape;
  try {
    shape = parseArrayShape(datatype, arraysize);
  } catch (err) {
    throw new Error(`FIELD "${name}": ${err instanceof Error ? err.message : String(err)}`);
  }
  const values = childrenNamed(node, "VALUES")[0];
  const nullValue = values === undefined ? undefined : attr(values, "null");
  const info: VotableFieldInfo = {
    name, id: optional(node, "ID"), datatype, arraysize, unit: optional(node, "unit"),
    ucd: optional(node, "ucd"), utype: optional(node, "utype"), xtype: optional(node, "xtype"),
    description: descriptionOf(node),
  };
  return { name, datatype, arraysize, info, shape, ...(nullValue === undefined ? {} : { nullValue }) };
}

function decodeTableData(node: XmlNode, fields: FieldPlan[], tableName: string): RawCell[][] {
  const rows: RawCell[][] = [];
  for (const tr of childrenNamed(node, "TR")) {
    const cells = childrenNamed(tr, "TD");
    if (cells.length !== fields.length) {
      throw new Error(
        `Table "${tableName}", row ${rows.length + 1}: expected ${fields.length} TD cells but found ${cells.length}.`,
      );
    }
    rows.push(cells.map((td, index) => parseTableDataCell(fields[index], td.text)));
  }
  return rows;
}

function decodeData(
  data: XmlNode | undefined, fields: FieldPlan[], tableName: string,
): { encoding: VotableEncoding; rows: RawCell[][] } {
  if (data === undefined) return { encoding: "NONE", rows: [] };
  const container = data.children.find((child) =>
    ["TABLEDATA", "BINARY", "BINARY2", "FITS"].includes(child.name));
  if (container === undefined) return { encoding: "NONE", rows: [] };
  if (container.name === "TABLEDATA") {
    return { encoding: "TABLEDATA", rows: decodeTableData(container, fields, tableName) };
  }
  if (container.name === "FITS") {
    throw new Error(
      `Table "${tableName}": VOTable <FITS> data is not supported (external FITS streams cannot be read here).`,
    );
  }
  const encoding = container.name as "BINARY" | "BINARY2";
  const stream = childrenNamed(container, "STREAM")[0];
  if (stream === undefined) throw new Error(`Table "${tableName}": ${encoding} data is missing its <STREAM>.`);
  if (attr(stream, "href") !== undefined) {
    throw new Error(`Table "${tableName}": external STREAM href links are not supported.`);
  }
  const streamEncoding = optional(stream, "encoding");
  if (streamEncoding !== "base64") {
    throw new Error(
      `Table "${tableName}": unsupported STREAM encoding "${streamEncoding || "(none)"}" ` +
      `for ${encoding} data; only encoding="base64" is supported.`,
    );
  }
  const bytes = decodeBase64(stream.text);
  try {
    return { encoding, rows: decodeBinaryTable(bytes, fields, encoding === "BINARY2") };
  } catch (err) {
    throw new Error(`Table "${tableName}": ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseTable(
  node: XmlNode, index: number, resource: string, resourceDescription: string, scope: Scope,
): ParsedVotableTable {
  const id = optional(node, "ID");
  const name = optional(node, "name") || id || `Table ${index + 1}`;
  const fields = childrenNamed(node, "FIELD").map(readField);
  const infos = [...scope.infos, ...readInfos(node)];
  const params = [...scope.params, ...readParams(node)];
  const coosys = [...scope.coosys, ...readCoosys(node)];
  const { encoding, rows: rawRows } = decodeData(childrenNamed(node, "DATA")[0], fields, name);
  const { rows, schema } = finalizeRows(fields, rawRows);
  const summary: VotableTableSummary = {
    index, name, id, resource, resourceDescription, description: descriptionOf(node), encoding,
    rowCount: rows.length, columnCount: fields.length, fields: fields.map((field) => field.info),
    params, infos, coosys,
  };
  return {
    summary, schema,
    getRows(startRow, count) {
      const total = rows.length, start = Math.min(Math.max(startRow, 0), total);
      const actual = Math.max(0, Math.min(count, total - start));
      return { startRow: start, rowCount: actual, totalRows: total, rows: rows.slice(start, start + actual) };
    },
    getNumericColumn(colIndex) {
      const column = schema.columns[colIndex];
      if (column === undefined) throw new Error(`Table column ${colIndex} does not exist`);
      if (!column.plottable) throw new Error(`Table column ${colIndex} (${column.name}) is not numeric`);
      const out = new Float64Array(rows.length);
      for (let i = 0; i < rows.length; i++) {
        const value = rows[i][colIndex];
        out[i] = typeof value === "number" ? value : NaN;
      }
      return out;
    },
  };
}

/** Parse VOTable XML text into all tables in document order. */
export function parseVotable(input: string): ParsedVotable {
  const root = parseXml(input);
  if (root.name !== "VOTABLE") {
    throw new Error(`Not a VOTable document: root element is <${root.qname}>, expected <VOTABLE>.`);
  }
  const version = optional(root, "version");
  if (!/^1\.[1-5]$/.test(version)) {
    throw new Error(`Unsupported VOTable version "${version || "(missing)"}"; supported versions are 1.1 through 1.5.`);
  }
  const baseScope: Scope = { infos: readInfos(root), params: readParams(root), coosys: readCoosys(root) };
  const tables: ParsedVotableTable[] = [];
  let resourceCount = 0;
  const walkResource = (resource: XmlNode, inherited: Scope): void => {
    resourceCount++;
    const label = optional(resource, "name") || optional(resource, "ID") || `Resource ${resourceCount}`;
    const resourceDescription = descriptionOf(resource);
    const scope: Scope = {
      infos: [...inherited.infos, ...readInfos(resource)],
      params: [...inherited.params, ...readParams(resource)],
      coosys: [...inherited.coosys, ...readCoosys(resource)],
    };
    for (const child of resource.children) {
      if (child.name === "TABLE") {
        tables.push(parseTable(child, tables.length, label, resourceDescription, scope));
      } else if (child.name === "RESOURCE") {
        walkResource(child, scope);
      }
    }
  };
  for (const child of childrenNamed(root, "RESOURCE")) walkResource(child, baseScope);
  if (tables.length === 0) {
    throw new Error("VOTable contains no <TABLE> elements.");
  }
  const summary: VotableSummary = { version, tables: tables.map((table) => table.summary) };
  return { version, summary, tables };
}

/** Read a Blob/File and parse all VOTables it contains. */
export async function parseVotableBlob(file: Blob): Promise<ParsedVotable> {
  return parseVotable(await file.text());
}

/**
 * Extract one plottable VOTable column; missing cells become NaN. Named to
 * match the readCsvNumericColumn/readEcsvNumericColumn/readParquetNumericColumn
 * helpers so the parse worker can treat every format the same way.
 */
export function readVotableNumericColumn(
  table: ParsedVotableTable, colIndex: number,
): Float64Array {
  return table.getNumericColumn(colIndex);
}
