import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  parseVotable, parseVotableBlob, readVotableNumericColumn,
} from "../src/parsers/votableParser";

const fixtureBytes = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/votable/${name}`, import.meta.url)));
const fixture = (name: string): string => fixtureBytes(name).toString("utf8");
const load = (name: string) => parseVotable(fixture(name));

describe("VOTable TABLEDATA and resource metadata", () => {
  it("walks nested resources in document order and extracts TABLE/FIELD metadata", () => {
    const parsed = load("tabledata_resources.vot");
    expect(parsed.version).toBe("1.4");
    expect(parsed.summary.version).toBe("1.4");
    expect(parsed.tables).toHaveLength(2);

    const [stars, second] = parsed.tables;
    expect(stars.summary).toMatchObject({
      index: 0,
      name: "stars",
      id: "Tstars",
      resource: "Nested",
      resourceDescription: "Nested resource with the main star table.",
      description: "Star catalog with rich field metadata.",
      encoding: "TABLEDATA",
      rowCount: 3,
      columnCount: 10,
    });
    expect(stars.summary.fields[0]).toMatchObject({
      name: "id",
      id: "Fid",
      datatype: "int",
      unit: "",
      ucd: "meta.id;meta.main",
      utype: "Char.SpatialAxis.Coverage.Location.Coord.Position2D.Value2.C1",
      description: "Catalog identifier.",
    });
    expect(stars.summary.fields[2]).toMatchObject({
      name: "flux", datatype: "double", unit: "Jy", ucd: "phot.flux.density",
      description: "Flux density.",
    });
    expect(stars.summary.params.map((p) => [p.name, p.value])).toEqual([
      ["release", "DR2"], ["depth", "2"],
    ]);
    expect(stars.summary.params[0].description).toBe("Data release identifier.");
    expect(stars.summary.infos.map((info) => [info.name, info.value])).toEqual([
      ["QUERY_STATUS", "OK"], ["CAPTION", "Survey caption"],
    ]);
    expect(stars.summary.coosys).toEqual([
      { id: "ICRS", system: "ICRS", equinox: "J2000", epoch: "", text: "" },
    ]);
    expect(second.summary).toMatchObject({
      index: 1, name: "second", id: "Tsecond", resource: "Survey", encoding: "TABLEDATA",
      rowCount: 2, columnCount: 3,
    });
    expect(second.summary.params.map((p) => p.name)).toEqual(["release"]);
    expect(parsed.summary.tables).toEqual([stars.summary, second.summary]);
  });

  it("maps columns to shared kinds, units and plottability and decodes TABLEDATA cells", () => {
    const stars = load("tabledata_resources.vot").tables[0];
    expect(stars.schema.rowCount).toBe(3);
    expect(stars.schema.columns.map((c) => [c.name, c.kind, c.plottable, c.unit])).toEqual([
      ["id", "number", true, ""],
      ["name", "string", false, ""],
      ["flux", "number", true, "Jy"],
      ["flag", "boolean", false, ""],
      ["flag2", "boolean", false, ""],
      ["vec", "string", false, ""],
      ["safeLong", "number", true, "s"],
      ["mixedLong", "string", false, ""],
      ["maybe", "number", true, ""],
      ["label", "string", false, ""],
    ]);
    expect(stars.getRows(0, 10)).toEqual({
      startRow: 0,
      rowCount: 3,
      totalRows: 3,
      rows: [
        [1, "Vega", 12.5, true, true, "[1, 2, 3]", 10, "1", null, "bright"],
        [2, "Sirius", null, false, false, "[4, 5, 6]", 20, "9007199254740993", 42, "café"],
        [3, "Altair", Infinity, null, null, null, 30, "-2", null, "ok"],
      ],
    });
    expect(Array.from(stars.getNumericColumn(0))).toEqual([1, 2, 3]);
    expect(Array.from(stars.getNumericColumn(2))).toEqual([12.5, NaN, Infinity]);
    expect(() => stars.getNumericColumn(7)).toThrow(/not numeric/);
    expect(() => stars.getNumericColumn(99)).toThrow(/does not exist/);
  });

  it("decodes complex and bit arrays in TABLEDATA and clamps paged row windows", () => {
    const second = load("tabledata_resources.vot").tables[1];
    expect(second.schema.columns.map((c) => [c.name, c.kind, c.plottable, c.unit])).toEqual([
      ["code", "number", true, "m"],
      ["zeta", "string", false, ""],
      ["bits", "string", false, ""],
    ]);
    expect(second.getRows(0, 10).rows).toEqual([
      [-7, "[(1.5, -2.5), (3, 4)]", "10100101"],
      [8, null, "0"],
    ]);
    expect(second.getRows(1, 1)).toEqual({
      startRow: 1, rowCount: 1, totalRows: 2, rows: [[8, null, "0"]],
    });
    expect(second.getRows(99, 5)).toEqual({ startRow: 2, rowCount: 0, totalRows: 2, rows: [] });
    expect(second.getRows(-3, 1)).toEqual({
      startRow: 0, rowCount: 1, totalRows: 2, rows: [[-7, "[(1.5, -2.5), (3, 4)]", "10100101"]],
    });
  });

  it("parses zero-row TABLEDATA tables", () => {
    const table = load("empty.vot").tables[0];
    expect(table.summary.rowCount).toBe(0);
    expect(table.summary.columnCount).toBe(2);
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.unit])).toEqual([
      ["x", "number", "m"], ["y", "number", "Jy"],
    ]);
    expect(table.getRows(0, 10)).toEqual({ startRow: 0, rowCount: 0, totalRows: 0, rows: [] });
    expect(Array.from(table.getNumericColumn(0))).toEqual([]);
  });

  it("handles a UTF-8 BOM, namespace prefixes and CDATA via Blob parsing", async () => {
    const bytes = fixtureBytes("bom_namespaced.vot");
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const parsed = await parseVotableBlob(new Blob([bytes]));
    expect(parsed.version).toBe("1.3");
    expect(parsed.tables[0].summary).toMatchObject({
      name: "ns_table", resource: "Prefixed", encoding: "TABLEDATA", rowCount: 2,
    });
    expect(parsed.tables[0].getRows(0, 5).rows).toEqual([[7, "hello"], [8, "a b"]]);
  });
});

describe("VOTable BINARY and BINARY2 fixtures", () => {
  it("decodes BINARY data and promotes a mixed long column to exact strings", () => {
    const table = load("binary_astropy.vot").tables[0];
    expect(table.summary.encoding).toBe("BINARY");
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["id", "number", true],
      ["flux", "number", true],
      ["name", "string", false],
      ["vec", "string", false],
      ["count", "string", false],
    ]);
    expect(table.getRows(0, 10).rows).toEqual([
      [1, 1.25, "aa", "[1.5, 2.5]", "1"],
      [2, null, "bb", "[3.5, 4.5]", "9007199254740993"],
      [3, 3.75, "cc", "[5.5, 6.5]", "9223372036854775807"],
    ]);
    expect(Array.from(table.getNumericColumn(1))).toEqual([1.25, NaN, 3.75]);
    expect(() => table.getNumericColumn(4)).toThrow(/not numeric/);
  });

  it("consumes payload for masked BINARY2 cells and honors mask bits past column 8", () => {
    const table = load("binary2_astropy.vot").tables[0];
    expect(table.summary.encoding).toBe("BINARY2");
    expect(table.schema.columns.map((c) => c.name)).toEqual([
      "id", "ra", "dec", "name", "tags", "values", "code", "small", "count", "mag", "label",
    ]);
    expect(table.schema.columns.map((c) => [c.kind, c.plottable])).toEqual([
      ["number", true], ["number", true], ["number", true], ["string", false],
      ["string", false], ["string", false], ["number", true], ["number", true],
      ["string", false], ["number", true], ["string", false],
    ]);
    expect(table.getRows(0, 10).rows).toEqual([
      [1, 10.5, null, "alpha", "aa", "[1, 2.5, -3.25]", 200, -3,
        "9007199254740993", 0.125, "café"],
      [2, 11.75, 0.5, null, "bb", "[4.5, 5.5, 6.5]", 0, 7,
        "9223372036854775807", -1.5, "star中"],
      [3, 12, 33, "gamma", "cc", "[7.5, 8.5, 9.5]", 7, 300,
        "-9223372036854775808", null, "ok"],
    ]);
    expect(Array.from(table.getNumericColumn(2))).toEqual([NaN, 0.5, 33]);
  });

  it("skips full variable-length payloads for masked BINARY2 string and array cells", () => {
    const table = load("binary2_variable_array.vot").tables[0];
    expect(table.summary.encoding).toBe("BINARY2");
    expect(table.summary.columnCount).toBe(10);
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["id", "number", true],
      ["flux", "number", true],
      ["name", "string", false],
      ["counts", "string", false],
      ["tags", "string", false],
      ["weights", "string", false],
      ["flag", "boolean", false],
      ["code", "number", true],
      ["delta", "string", false],
      ["label", "string", false],
    ]);
    expect(table.getRows(0, 10).rows).toEqual([
      [1, null, "alpha", null, "ab", "[1, 2, 3]", true, 200, "9007199254740993", null],
      [2, 3.5, null, "[]", "cd", "[4, 5, 6]", false, 0, "-9223372036854775808", "star中"],
      [3, 4.5, "gamma", "[7]", "ef", "[7, 8, 9]", true, 7, "9223372036854775807", "ok"],
    ]);
  });

  it("applies BINARY and BINARY2 boolean byte/null rules", () => {
    const [binary, binary2] = load("boolean_binary.vot").tables;
    expect(binary.summary.encoding).toBe("BINARY");
    expect(binary.getRows(0, 20).rows).toEqual([
      [true, "a"], [false, "b"], [true, "c"], [false, "d"],
      [null, "e"], [null, "f"], [null, "g"], [true, "h"], [false, "i"],
    ]);
    expect(binary.schema.columns.map((c) => [c.kind, c.plottable])).toEqual([
      ["boolean", false], ["string", false],
    ]);
    expect(binary2.summary.encoding).toBe("BINARY2");
    expect(binary2.getRows(0, 10).rows).toEqual([[null, 7], [false, -2]]);
  });
});

describe("VOTable error reporting", () => {
  it("reports malformed XML with a line number", () => {
    expect(() => load("malformed.vot")).toThrow(/Invalid XML at line \d+, column \d+: unclosed <VOTABLE>/);
  });

  it("surfaces readVotableNumericColumn NaN mapping and non-plottable promotion", () => {
    const stars = load("tabledata_resources.vot").tables[0];
    expect(readVotableNumericColumn(stars, 2)).toEqual(new Float64Array([12.5, NaN, Infinity]));
    expect(readVotableNumericColumn(stars, 6)).toEqual(new Float64Array([10, 20, 30]));
    expect(() => readVotableNumericColumn(stars, 7)).toThrow(/not numeric/);
    expect(() => readVotableNumericColumn(stars, 4)).toThrow(/not numeric/);
  });

  it("rejects FITS external links and gzip STREAM encoding clearly", () => {
    expect(() => load("fits_stream.vot")).toThrow(/<FITS> data is not supported/);
    expect(() => load("fits_stream.vot")).toThrow(/external FITS streams cannot be read here/);
    expect(() => load("gzip_stream.vot")).toThrow(/unsupported STREAM encoding "gzip"/);
    expect(() => load("gzip_stream.vot")).toThrow(/only encoding="base64" is supported/);
  });

  it("rejects non-VOTable roots, missing versions and malformed headers", () => {
    expect(() => parseVotable("<HTML><BODY/></HTML>")).toThrow(/Not a VOTable document/);
    expect(() => parseVotable('<VOTABLE version="9.9"></VOTABLE>')).toThrow(/Unsupported VOTable version/);
    expect(() => parseVotable('<VOTABLE version="1.4"><RESOURCE><TABLE><FIELD name="x"/></TABLE></RESOURCE></VOTABLE>'))
      .toThrow(/unsupported datatype/);
    expect(() => parseVotable('<VOTABLE version="1.4"></VOTABLE>')).toThrow(
      "VOTable contains no <TABLE> elements.",
    );
  });
});
