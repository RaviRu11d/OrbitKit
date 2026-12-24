import { describe, expect, it } from "vitest";
import {
  parseEcsv,
  parseEcsvBlob,
  readEcsvNumericColumn,
  readEcsvRows,
} from "../src/parsers/ecsvParser";

const lines = (...parts: string[]): string => parts.join("\n");

describe("ECSV header parsing", () => {
  it("parses default space-delimited ECSV with quoted text, units, descriptions, meta and schema", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# ---",
        "# datatype:",
        "# - {name: id, datatype: int32, unit: '', description: Star identifier}",
        "# - {name: name, datatype: string, description: 'Common name'}",
        "# - {name: note, datatype: string}",
        "# - {name: flux, datatype: float64, unit: Jy, description: 'Peak flux'}",
        "# - {name: flag, datatype: bool}",
        "# meta:",
        "#   author: Ada",
        "#   survey:",
        "#     name: Gaia",
        "#     release: 3",
        "#   tags: [photometry, stars]",
        "# schema: astropy-2.0",
        "id name note flux flag",
        '1 "Sirius A" "said ""hi"" now" 12.5 True',
        '2 Vega "" NaN false',
        "",
      ),
    );

    expect(table.metadata).toMatchObject({
      ecsvVersion: "1.0",
      delimiter: " ",
      rowCount: 2,
      columnCount: 5,
      schema: "astropy-2.0",
      tableMeta: [
        { key: "author", value: "Ada" },
        { key: "survey.name", value: "Gaia" },
        { key: "survey.release", value: "3" },
        { key: "tags[0]", value: "photometry" },
        { key: "tags[1]", value: "stars" },
      ],
    });
    expect(table.metadata.columnSpecs).toEqual([
      { name: "id", datatype: "int32", unit: "", description: "Star identifier" },
      { name: "name", datatype: "string", unit: "", description: "Common name" },
      { name: "note", datatype: "string", unit: "", description: "" },
      { name: "flux", datatype: "float64", unit: "Jy", description: "Peak flux" },
      { name: "flag", datatype: "bool", unit: "", description: "" },
    ]);
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable, c.unit])).toEqual([
      ["id", "number", true, ""],
      ["name", "string", false, ""],
      ["note", "string", false, ""],
      ["flux", "number", true, "Jy"],
      ["flag", "boolean", false, ""],
    ]);
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      [1, "Sirius A", 'said "hi" now', 12.5, true],
      [2, "Vega", null, null, false],
    ]);
    expect(Array.from(readEcsvNumericColumn(table, 0))).toEqual([1, 2]);
    expect(Array.from(readEcsvNumericColumn(table, 3))).toEqual([12.5, NaN]);
    expect(() => readEcsvNumericColumn(table, 4)).toThrow(/not numeric/);
    expect(() => readEcsvNumericColumn(table, 99)).toThrow(/does not exist/);
  });

  it("flattens real Astropy-style !!omap metadata into clean top-level keys", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# ---",
        "# datatype:",
        "# - {name: id, datatype: int64}",
        "# meta: !!omap",
        "# - KEY1: value1",
        "# - KEY2: 2",
        "# - NESTED: {inner: 5}",
        "# schema: astropy-2.0",
        "id",
        "1",
      ),
    );
    expect(table.metadata.tableMeta).toEqual([
      { key: "KEY1", value: "value1" },
      { key: "KEY2", value: "2" },
      { key: "NESTED.inner", value: "5" },
    ]);
    expect(table.metadata.tableMeta.some((entry) => entry.key.includes("[0]"))).toBe(false);
  });

  it("handles a BOM, CRLF endings, blob input and trailing blank lines", async () => {
    const table = await parseEcsvBlob(
      new Blob([
        "\uFEFF# %ECSV 1.0\r\n# datatype:\r\n" +
          "# - {name: ra, datatype: float64, unit: deg}\r\n" +
          "# - {name: label, datatype: string}\r\n" +
          "# schema: astropy-2.0\r\nra label\r\n1.5 alpha\r\n2.5 beta\r\n\r\n",
      ]),
    );
    expect(table.metadata).toMatchObject({
      ecsvVersion: "1.0",
      delimiter: " ",
      rowCount: 2,
      columnCount: 2,
      schema: "astropy-2.0",
    });
    expect(table.metadata.columnSpecs[0]).toMatchObject({ name: "ra", unit: "deg" });
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      [1.5, "alpha"],
      [2.5, "beta"],
    ]);
  });

  it("accepts quoted column names in the delimited header row", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        '# - {name: "source name", datatype: string}',
        "# - {name: flux, datatype: float64}",
        "# delimiter: ','",
        '"source name",flux',
        '"Star A",1.5',
      ),
    );
    expect(table.headers).toEqual(["source name", "flux"]);
    expect(readEcsvRows(table, 0, 1).rows).toEqual([["Star A", 1.5]]);
  });
});

describe("ECSV body parsing", () => {
  it("parses comma-delimited ECSV with empty, quoted-empty and NaN cells", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        "# - {name: a, datatype: int64}",
        "# - {name: b, datatype: float64, unit: m}",
        "# - {name: c, datatype: string}",
        "# - {name: d, datatype: float32}",
        "# delimiter: ','",
        "# schema: astropy-2.0",
        "a,b,c,d",
        '1,2.0,"",3.5',
        '2,,"hello, world","NaN"',
        '3,nan,"",nan',
        "4,4.5,x,1e2",
      ),
    );
    expect(table.metadata.delimiter).toBe(",");
    expect(table.metadata.rowCount).toBe(4);
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      [1, 2, null, 3.5],
      [2, null, "hello, world", null],
      [3, null, null, null],
      [4, 4.5, "x", 100],
    ]);
    expect(Array.from(readEcsvNumericColumn(table, 1))).toEqual([2, NaN, NaN, 4.5]);
    expect(Array.from(readEcsvNumericColumn(table, 3))).toEqual([3.5, NaN, NaN, 100]);
    // Strings like "NaN" stay absent from numeric conversion but text stays text.
    expect(readEcsvRows(table, 2, 1).rows).toEqual([[3, null, null, null]]);
  });

  it("treats each single space as a delimiter and keeps quoted-empty masked rows", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        "# - {name: a, datatype: int32}",
        "# - {name: b, datatype: int32}",
        "# - {name: c, datatype: string}",
        "a b c",
        '1 "" x',
        "1  2 x",
        '"" "" ""',
      ),
    );
    expect(table.metadata.rowCount).toBe(3);
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      [1, null, "x"],
      // Consecutive spaces are two delimiters: an empty field, then "2".
      [1, null, "2"],
      [null, null, null],
    ]);
    expect(Array.from(readEcsvNumericColumn(table, 0))).toEqual([1, 1, NaN]);
  });

  it("supports every numeric scalar datatype and keeps safe 64-bit integers numeric", () => {
    const datatypes = [
      "int8", "int16", "int32", "int64",
      "uint8", "uint16", "uint32", "uint64",
      "float16", "float32", "float64",
    ];
    const header = datatypes.map((dt, i) => `# - {name: c${i}, datatype: ${dt}}`);
    const safe = "-1 2 -3 9007199254740991 4 5 6 9007199254740991 1.5 2.5 3.5";
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        ...header,
        datatypes.map((_, i) => `c${i}`).join(" "),
        safe,
      ),
    );
    expect(table.schema.columns).toHaveLength(datatypes.length);
    for (const column of table.schema.columns) {
      expect(column).toMatchObject({ kind: "number", plottable: true });
    }
    expect(readEcsvRows(table, 0, 1).rows[0]).toEqual([
      -1, 2, -3, 9007199254740991, 4, 5, 6, 9007199254740991, 1.5, 2.5, 3.5,
    ]);
    expect(Array.from(readEcsvNumericColumn(table, 3))).toEqual([9007199254740991]);
    expect(Array.from(readEcsvNumericColumn(table, 7))).toEqual([9007199254740991]);
    expect(Array.from(readEcsvNumericColumn(table, 8))).toEqual([1.5]);
  });

  it("keeps unsafe int64/uint64 columns as exact strings and rejects plotting them", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        "# - {name: source_id, datatype: int64}",
        "# - {name: count, datatype: int32}",
        "# - {name: raw_id, datatype: uint64}",
        "# - {name: flux, datatype: float64}",
        "source_id count raw_id flux",
        "5853512345678901234 42 18446744073709551615 1.5",
        "9007199254740993 7 42 2.5",
      ),
    );
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["source_id", "string", false],
      ["count", "number", true],
      ["raw_id", "string", false],
      ["flux", "number", true],
    ]);
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      ["5853512345678901234", 42, "18446744073709551615", 1.5],
      ["9007199254740993", 7, "42", 2.5],
    ]);
    expect(() => readEcsvNumericColumn(table, 0)).toThrow(/not numeric/);
    expect(() => readEcsvNumericColumn(table, 2)).toThrow(/not numeric/);
    expect(Array.from(readEcsvNumericColumn(table, 1))).toEqual([42, 7]);
    expect(Array.from(readEcsvNumericColumn(table, 3))).toEqual([1.5, 2.5]);
  });

  it("keeps numeric and JSON array subtypes as non-plottable strings without shifting columns", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        "# - {name: id, datatype: int64}",
        "# - {name: vec, datatype: float64, subtype: 'float64[3]'}",
        "# - {name: payload, datatype: string, subtype: json}",
        "# - {name: value, datatype: float32}",
        "# delimiter: ','",
        "# schema: astropy-2.0",
        "id,vec,payload,value",
        '1,"[1.0,2.0,3.0]","{""a"":1}",4.5',
        '2,"[4.0,5.0,6.0]","{""b"":[2.5,null]}",6.5',
      ),
    );
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["id", "number", true],
      ["vec", "string", false],
      ["payload", "string", false],
      ["value", "number", true],
    ]);
    expect(readEcsvRows(table, 0, 10).rows).toEqual([
      [1, "[1.0,2.0,3.0]", '{"a":1}', 4.5],
      [2, "[4.0,5.0,6.0]", '{"b":[2.5,null]}', 6.5],
    ]);
    expect(Array.from(readEcsvNumericColumn(table, 3))).toEqual([4.5, 6.5]);
    expect(() => readEcsvNumericColumn(table, 1)).toThrow(/not numeric/);
    expect(() => readEcsvNumericColumn(table, 2)).toThrow(/not numeric/);
  });

  it("clamps row pages like the CSV and FITS readers", () => {
    const table = parseEcsv(
      lines(
        "# %ECSV 1.0",
        "# datatype:",
        "# - {name: a, datatype: int32}",
        "# - {name: b, datatype: string}",
        "a b",
        "1 x",
        "2 y",
        "3 z",
      ),
    );
    expect(readEcsvRows(table, 1, 1)).toEqual({
      startRow: 1,
      rowCount: 1,
      totalRows: 3,
      rows: [[2, "y"]],
    });
    expect(readEcsvRows(table, 2, 99)).toMatchObject({ startRow: 2, rowCount: 1, rows: [[3, "z"]] });
    expect(readEcsvRows(table, -5, 2)).toMatchObject({ startRow: 0, rowCount: 2 });
    expect(readEcsvRows(table, 99, 10)).toEqual({
      startRow: 3,
      rowCount: 0,
      totalRows: 3,
      rows: [],
    });
  });
});

describe("ECSV validation errors", () => {
  it("rejects missing ECSV magic, malformed YAML and missing datatype", () => {
    expect(() => parseEcsv("a b\n1 2\n")).toThrow(/first line must start with "# %ECSV <version>"/);
    expect(() =>
      parseEcsv(lines("# %ECSV 1.0", "# datatype: [", "# - {name: a, datatype: int64}", "a", "1")),
    ).toThrow(/Invalid ECSV header YAML/);
    expect(() => parseEcsv(lines("# %ECSV 1.0", "# schema: astropy-2.0", "a", "1"))).toThrow(
      /missing a non-empty "datatype" list/,
    );
    expect(() => parseEcsv(lines("# %ECSV 1.0", "# datatype: []", "a", "1"))).toThrow(
      /missing a non-empty "datatype" list/,
    );
  });

  it("rejects invalid or multi-character delimiters", () => {
    for (const delimiter of ['"  "', '",,"', "';'"] as const) {
      expect(() =>
        parseEcsv(
          lines(
            "# %ECSV 1.0",
            "# datatype:",
            "# - {name: a, datatype: int64}",
            `# delimiter: ${delimiter}`,
            "a",
            "1",
          ),
        ),
      ).toThrow(/Unsupported ECSV delimiter/);
    }
  });

  it("rejects a header row that does not match datatype names", () => {
    expect(() =>
      parseEcsv(
        lines(
          "# %ECSV 1.0",
          "# datatype:",
          "# - {name: ra, datatype: float64}",
          "# - {name: dec, datatype: float64}",
          "ra wrong",
          "1 2",
        ),
      ),
    ).toThrow(/does not match datatype.*expected \[ra, dec\].*found \[ra, wrong\]/);
    expect(() =>
      parseEcsv(
        lines(
          "# %ECSV 1.0",
          "# datatype:",
          "# - {name: ra, datatype: float64}",
          "# - {name: dec, datatype: float64}",
          "ra dec extra",
          "1 2 3",
        ),
      ),
    ).toThrow(/does not match datatype/);
  });

  it("rejects custom YAML tags instead of executing them", () => {
    expect(() =>
      parseEcsv(
        lines(
          "# %ECSV 1.0",
          "# datatype:",
          "# - {name: a, datatype: int64}",
          "# meta: !custom {key: value}",
          "a",
          "1",
        ),
      ),
    ).toThrow(/Invalid ECSV header YAML/);
  });
});
