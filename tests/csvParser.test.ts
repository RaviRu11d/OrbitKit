import { describe, expect, it } from "vitest";
import {
  detectCsvDelimiter,
  parseCsvBlob,
  parseCsvHeaderAndIndex,
  readCsvNumericColumn,
  readCsvRows,
} from "../src/parsers/csvParser";

function parse(text: string, name = "data.csv") {
  return parseCsvHeaderAndIndex(text, name);
}

describe("detectCsvDelimiter", () => {
  it("prefers the delimiter implied by .csv, .tsv and .tab names", () => {
    expect(detectCsvDelimiter("a\tb\n1\t2", "data.csv")).toBe(",");
    expect(detectCsvDelimiter("a,b\n1,2", "data.tsv")).toBe("\t");
    expect(detectCsvDelimiter("a,b\n1,2", "data.TAB")).toBe("\t");
  });

  it("uses unquoted content counts for other names and defaults ties to comma", () => {
    expect(detectCsvDelimiter('# comment\n\n"a,b"\tc\n1\t2')).toBe("\t");
    expect(detectCsvDelimiter("a,b\tc\n1,2\t3")).toBe(",");
    expect(detectCsvDelimiter('"a\tb",c\n1,2')).toBe(",");
  });
});

describe("CSV parsing", () => {
  it("strips a UTF-8 BOM and counts leading comment lines", async () => {
    const file = new Blob(["\uFEFF# Gaia catalog\n# second comment\n\nra,dec\n1.5,2.5\n"]);
    const table = await parseCsvBlob(file, "gaia.csv");
    expect(table.metadata).toEqual({
      delimiter: ",",
      rowCount: 1,
      columnCount: 2,
      commentLines: 2,
      hasHeader: true,
    });
    expect(table.headers).toEqual(["ra", "dec"]);
    expect(table.schema.columns.map((c) => c.unit)).toEqual(["", ""]);
    expect(readCsvRows(table, 0, 10).rows).toEqual([[1.5, 2.5]]);
  });

  it("handles RFC-4180 quotes, escaped quotes, embedded newlines and CRLF", () => {
    const text =
      'id,name,note\r\n' +
      '1,"Ada, Lovelace","said ""hi"""\r\n' +
      '2,"multi\nline",plain\r\n' +
      "\r\n";
    const table = parse(text);
    expect(table.schema.rowCount).toBe(2);
    expect(readCsvRows(table, 0, 2).rows).toEqual([
      [1, "Ada, Lovelace", 'said "hi"'],
      [2, "multi\nline", "plain"],
    ]);
  });

  it("accepts LF endings and ignores trailing blank lines", () => {
    const table = parse("a,b\n1,2\n\n\n");
    expect(table.schema.rowCount).toBe(1);
    expect(readCsvRows(table, 0, 10).rows).toEqual([[1, 2]]);
  });

  it("infers numeric and string columns and treats tokens as missing", () => {
    const text = [
      "sci,count,label,allmissing,mixed,,short",
      "1.2e-5,1,alpha,,123,,x",
      "-2E+3,,beta,NaN,abc,,y",
      ",2,gamma,null,1,,z",
      "5.5,3,delta,NA",
    ].join("\n");
    const table = parse(text);
    const byName = Object.fromEntries(
      table.schema.columns.map((column) => [column.name, column]),
    );
    expect(byName.sci).toMatchObject({ kind: "number", plottable: true });
    expect(byName.count).toMatchObject({ kind: "number", plottable: true });
    expect(byName.label).toMatchObject({ kind: "string", plottable: false });
    expect(byName.allmissing).toMatchObject({ kind: "string", plottable: false });
    expect(byName.mixed).toMatchObject({ kind: "string", plottable: false });
    expect(byName.COL_6).toMatchObject({ kind: "string", plottable: false });
    expect(byName.short).toMatchObject({ kind: "string", plottable: false });
    expect(table.headers[5]).toBe("COL_6");
    expect(readCsvRows(table, 0, 10).rows).toEqual([
      [1.2e-5, 1, "alpha", null, "123", null, "x"],
      [-2000, null, "beta", null, "abc", null, "y"],
      [null, 2, "gamma", null, "1", null, "z"],
      [5.5, 3, "delta", null, null, null, null],
    ]);
  });

  it("keeps unsafe 64-bit integer IDs as strings instead of rounding them", () => {
    const table = parse(
      "source_id,count,sci\n5853512345678901234,42,1.5e3\n-9007199254740992,7,-2E+2",
    );
    const byName = Object.fromEntries(
      table.schema.columns.map((column) => [column.name, column]),
    );
    expect(byName.source_id).toMatchObject({ kind: "string", plottable: false });
    expect(byName.count).toMatchObject({ kind: "number", plottable: true });
    expect(byName.sci).toMatchObject({ kind: "number", plottable: true });
    expect(readCsvRows(table, 0, 2).rows).toEqual([
      ["5853512345678901234", 42, 1500],
      ["-9007199254740992", 7, -200],
    ]);
  });

  it("rejects partial numeric strings and ignores extra cells safely", () => {
    const table = parse("a,,c\n12px,2,3,extra,more");
    expect(table.headers).toEqual(["a", "COL_2", "c"]);
    expect(table.schema.columns[0]).toMatchObject({
      kind: "string",
      plottable: false,
    });
    expect(table.schema.columns[1]).toMatchObject({
      kind: "number",
      plottable: true,
    });
    expect(readCsvRows(table, 0, 1).rows).toEqual([["12px", 2, 3]]);
  });

  it("clamps paging like the FITS table reader", () => {
    const table = parse("a,b\n1,x\n2,y\n3,z");
    expect(readCsvRows(table, 1, 1)).toEqual({
      startRow: 1,
      rowCount: 1,
      totalRows: 3,
      rows: [[2, "y"]],
    });
    expect(readCsvRows(table, -5, 2)).toMatchObject({
      startRow: 0,
      rowCount: 2,
    });
    expect(readCsvRows(table, 2, 99)).toMatchObject({
      startRow: 2,
      rowCount: 1,
      rows: [[3, "z"]],
    });
    expect(readCsvRows(table, 3, 10)).toEqual({
      startRow: 3,
      rowCount: 0,
      totalRows: 3,
      rows: [],
    });
    expect(readCsvRows(table, 99, 10)).toMatchObject({
      startRow: 3,
      rowCount: 0,
      rows: [],
    });
  });

  it("extracts numeric columns with NaN for missing values and rejects text", () => {
    const table = parse("a,b\n1,foo\n,bar\n2.5,baz\nNaN,qux");
    const values = readCsvNumericColumn(table, 0);
    expect(values).toBeInstanceOf(Float64Array);
    expect(Array.from(values)).toEqual([1, NaN, 2.5, NaN]);
    expect(() => readCsvNumericColumn(table, 1)).toThrow(/not numeric/);
    expect(() => readCsvNumericColumn(table, 9)).toThrow(/does not exist/);
  });

  it("honours an explicit delimiter over the file name", async () => {
    const table = await parseCsvBlob(
      new Blob(["a\tb\n1\t2\n"]),
      "data.csv",
      "\t",
    );
    expect(table.metadata.delimiter).toBe("\t");
    expect(readCsvRows(table, 0, 1).rows).toEqual([[1, 2]]);
  });
});
