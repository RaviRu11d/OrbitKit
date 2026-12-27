import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  assertSupportedCodecs,
  parseParquetBlob,
  readParquetNumericColumn,
  readParquetRows,
  type ParquetTable,
} from "../src/parsers/parquetParser";

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`./fixtures/parquet/${name}`, import.meta.url)));
const load = (name: string): Promise<ParquetTable> =>
  parseParquetBlob(new Blob([fixture(name)]));
const finiteOrNaN = (values: Float64Array): Array<number | "NaN"> =>
  Array.from(values, (value) => (Number.isNaN(value) ? "NaN" : value));

describe("Parquet footer metadata and schema", () => {
  it("summarizes rows, row groups, codecs, schema, and truncated key-value metadata", async () => {
    const table = await load("basic_snappy.parquet");
    const meta = table.metadata;
    expect(meta).toMatchObject({
      format: "PARQUET", delimiter: ",", hasHeader: true, commentLines: 0,
      parquetVersion: 2, rowCount: 3, columnCount: 10, rowGroupCount: 2,
      codecs: ["SNAPPY"],
    });
    expect(meta.createdBy).toContain("arrow");
    expect(table.schema.rowCount).toBe(3);
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["seq", "number", true],
      ["safe_i64", "number", true],
      ["mixed_i64", "string", false],
      ["id64", "string", false],
      ["score", "number", true],
      ["ratio", "number", true],
      ["active", "boolean", false],
      ["name", "string", false],
      ["when", "string", false],
      ["day", "string", false],
    ]);
    const kv = Object.fromEntries(meta.keyValueMeta.map((entry) => [entry.key, entry.value]));
    expect(kv.project).toBe("orbits");
    expect(kv.blank).toBe("");
    expect(kv.long_note).toContain(`${"x".repeat(400)}… (500 chars total)`);
    const specs = Object.fromEntries(meta.columnSpecs.map((spec) => [spec.name, spec]));
    expect(specs.seq).toMatchObject({ type: "INT32", nullable: false, compression: "SNAPPY" });
    expect(specs.name).toMatchObject({
      type: "BYTE_ARRAY (STRING)", nullable: true, compression: "SNAPPY",
    });
    expect(specs.when.type).toBe("INT64 (TIMESTAMP(MILLIS))");
    expect(specs.day.type).toBe("INT32 (DATE)");
  });
});

describe("Parquet paging and cell formatting", () => {
  it("clamps windows and formats nulls, floats, booleans, dates, and stringified INT64", async () => {
    const table = await load("basic_snappy.parquet");
    expect(await readParquetRows(table, 1, 2)).toEqual({
      startRow: 1,
      rowCount: 2,
      totalRows: 3,
      rows: [
        [20, -200, "2", "9007199254740995", null, 1.25, false, null, null, null],
        [
          30, 300, "9007199254740993", "1234567890123456789", 3.25, null, true, "gamma",
          "2024-06-07T08:09:10.500Z", "2024-12-31T00:00:00.000Z",
        ],
      ],
    });
    expect(await readParquetRows(table, -5, 1)).toEqual({
      startRow: 0,
      rowCount: 1,
      totalRows: 3,
      rows: [[
        10, 100, "1", "9007199254740993", 1.5, 0.5, true, "alpha",
        "2024-01-02T03:04:05.000Z", "2024-01-02T00:00:00.000Z",
      ]],
    });
    expect(await readParquetRows(table, 9, 5)).toEqual({
      startRow: 3, rowCount: 0, totalRows: 3, rows: [],
    });
  });

  it("reads numeric columns as Float64Array, converting BigInt values and nulls to NaN", async () => {
    const table = await load("basic_snappy.parquet");
    expect(finiteOrNaN(await readParquetNumericColumn(table, 4))).toEqual([1.5, "NaN", 3.25]);
    expect(Array.from(await readParquetNumericColumn(table, 0))).toEqual([10, 20, 30]);
    expect(Array.from(await readParquetNumericColumn(table, 1))).toEqual([100, -200, 300]);
    await expect(readParquetNumericColumn(table, 3)).rejects.toThrow(/not numeric/);
    await expect(readParquetNumericColumn(table, 99)).rejects.toThrow(/does not exist/);
  });
});

describe("Parquet codecs, nested data, and conservative typing", () => {
  it("decodes zstd lists, structs, maps, and safe/unsafe UINT64 columns", async () => {
    const table = await load("zstd_nested.parquet");
    expect(table.metadata.codecs).toEqual(["ZSTD"]);
    expect(table.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["tags", "string", false],
      ["attrs", "string", false],
      ["lookup", "string", false],
      ["u64", "string", false],
      ["small_u64", "number", true],
    ]);
    const specs = Object.fromEntries(table.metadata.columnSpecs.map((spec) => [spec.name, spec]));
    expect(specs.tags.type).toBe("GROUP (LIST)");
    expect(specs.attrs.type).toBe("GROUP");
    expect(specs.u64).toMatchObject({
      physicalType: "INT64", logicalType: "INTEGER(64,unsigned)", compression: "ZSTD",
    });
    const page = await readParquetRows(table, 0, 3);
    expect(page.rows.map((row) => row.slice(0, 3).map((cell) => JSON.parse(String(cell)))))
      .toEqual([
        [[1, 2], { key: "a", value: 1.5 }, { k1: 1, k2: 2 }],
        [[3], { key: "b", value: 2.5 }, {}],
        [null, null, null],
      ]);
    expect(page.rows.map((row) => row[3])).toEqual([
      "18446744073709551615", "1", "9007199254740993",
    ]);
    expect(page.rows.map((row) => row[4])).toEqual([1, 2, 3]);
    expect(Array.from(await readParquetNumericColumn(table, 4))).toEqual([1, 2, 3]);
  });

  it("decodes gzip nullable columns and handles no-statistics and empty tables", async () => {
    const gzip = await load("gzip_nullable.parquet");
    expect(gzip.metadata.codecs).toEqual(["GZIP"]);
    expect(gzip.schema.columns.map((c) => [c.kind, c.plottable])).toEqual([
      ["number", true], ["string", false], ["number", true],
    ]);
    expect((await readParquetRows(gzip, 0, 2)).rows).toEqual([
      [1, "x", 5], [null, "y", null],
    ]);
    expect(finiteOrNaN(await readParquetNumericColumn(gzip, 2))).toEqual([5, "NaN"]);

    const noStats = await load("no_stats.parquet");
    expect(noStats.schema.columns.map((c) => [c.kind, c.plottable])).toEqual([
      ["string", false], ["string", false],
    ]);
    expect((await readParquetRows(noStats, 0, 3)).rows).toEqual([
      ["1", "4"], ["2", "5"], ["3", "6"],
    ]);
    await expect(readParquetNumericColumn(noStats, 0)).rejects.toThrow(/not numeric/);

    const empty = await load("empty.parquet");
    expect(empty.schema.rowCount).toBe(0);
    expect(empty.schema.columns.map((c) => [c.name, c.kind, c.plottable])).toEqual([
      ["a", "number", true], ["b", "string", false],
    ]);
    expect(await readParquetRows(empty, 0, 10)).toEqual({
      startRow: 0, rowCount: 0, totalRows: 0, rows: [],
    });
    expect(Array.from(await readParquetNumericColumn(empty, 0))).toEqual([]);
    expect(empty.metadata.codecs).toEqual(["UNCOMPRESSED"]);
  });
});

describe("Parquet errors", () => {
  it("rejects tiny, missing-magic, truncated, corrupt-metadata, and unsupported-codec inputs", async () => {
    await expect(parseParquetBlob(new Blob([new Uint8Array(4)]))).rejects.toThrow(/too small/);
    await expect(parseParquetBlob(new Blob(["not a parquet file at all"]))).rejects.toThrow(
      /missing "PAR1"/,
    );
    await expect(load("truncated.parquet")).rejects.toThrow(/footer does not end with "PAR1"/);
    await expect(load("bad_metadata.parquet")).rejects.toThrow(/Corrupt Parquet metadata/);
    expect(() => assertSupportedCodecs(["UNCOMPRESSED", "SNAPPY", "GZIP", "ZSTD"])).not.toThrow();
    expect(() => assertSupportedCodecs(["LZO"])).toThrow(
      /Unsupported Parquet compression codec "LZO"/,
    );
  });
});

describe("Parquet CSP-safe pure-JS decompression", () => {
  it("decodes snappy, gzip, and zstd while WebAssembly throws CompileError", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly");
    const CompileErrorCtor = globalThis.WebAssembly.CompileError;
    const blocked = function blocked(): never {
      throw new CompileErrorCtor("WebAssembly disabled for CSP regression test");
    };
    Object.defineProperty(globalThis, "WebAssembly", {
      configurable: true,
      value: new Proxy(globalThis.WebAssembly, {
        get(target, prop, receiver) {
          if (prop === "Module" || prop === "Instance" || prop === "compile" || prop === "instantiate") {
            return blocked;
          }
          return Reflect.get(target, prop, receiver);
        },
      }),
    });
    try {
      const snappy = await readParquetRows(await load("basic_snappy.parquet"), 0, 3);
      expect(snappy.rowCount).toBe(3);
      expect(snappy.rows[0]?.[0]).toBe(10);
      expect(snappy.rows[0]?.[7]).toBe("alpha");

      const gzip = await readParquetRows(await load("gzip_nullable.parquet"), 0, 2);
      expect(gzip.rows).toEqual([[1, "x", 5], [null, "y", null]]);

      const zstd = await readParquetRows(await load("zstd_nested.parquet"), 0, 3);
      expect(zstd.rowCount).toBe(3);
      expect(zstd.rows.map((row) => row[4])).toEqual([1, 2, 3]);
    } finally {
      if (original) Object.defineProperty(globalThis, "WebAssembly", original);
      else delete (globalThis as { WebAssembly?: unknown }).WebAssembly;
    }
  });
});

describe("Parquet lazy byte-range reads", () => {
  function spyBlob(bytes: Uint8Array) {
    const data = new Uint8Array(bytes);
    const slices: Array<{ start: number; end: number }> = [];
    let fullReads = 0;
    const blob = {
      size: data.byteLength,
      slice(start: number, end = data.byteLength) {
        const s = Math.max(0, Math.min(start, data.byteLength));
        const e = Math.max(s, Math.min(end, data.byteLength));
        slices.push({ start: s, end: e });
        return { arrayBuffer: async () => data.buffer.slice(data.byteOffset + s, data.byteOffset + e) };
      },
      arrayBuffer: () => {
        fullReads++;
        throw new Error("full-file arrayBuffer() must not be called");
      },
    };
    return { blob: blob as unknown as Blob, slices, fullReads: () => fullReads };
  }

  it("never reads the whole file and a column read slices only that column's chunks", async () => {
    const raw = fixture("basic_snappy.parquet");
    const { blob, slices, fullReads } = spyBlob(new Uint8Array(raw));
    const table = await parseParquetBlob(blob);
    expect(fullReads()).toBe(0);
    expect(slices.slice(0, 2)).toEqual([
      { start: 0, end: 4 }, { start: raw.byteLength - 4, end: raw.byteLength },
    ]);

    const ranges = table.rawMetadata.row_groups.map((group) => {
      const meta = group.columns.find((c) => c.meta_data?.path_in_schema[0] === "score")!
        .meta_data!;
      const start = Number(meta.dictionary_page_offset || meta.data_page_offset);
      return { start, end: start + Number(meta.total_compressed_size) };
    });
    slices.length = 0;
    expect(finiteOrNaN(await readParquetNumericColumn(table, 4))).toEqual([1.5, "NaN", 3.25]);
    expect(fullReads()).toBe(0);
    expect(slices.length).toBeGreaterThan(0);
    for (const slice of slices) {
      expect(
        ranges.some((r) => slice.start >= r.start && slice.end <= r.end),
        JSON.stringify(slice),
      ).toBe(true);
    }
    const columnBytes = slices.reduce((sum, slice) => sum + slice.end - slice.start, 0);

    slices.length = 0;
    await readParquetRows(table, 0, 3);
    const allColumnBytes = slices.reduce((sum, slice) => sum + slice.end - slice.start, 0);
    expect(columnBytes).toBeLessThan(allColumnBytes);
    expect(allColumnBytes).toBeLessThan(raw.byteLength);
    expect(fullReads()).toBe(0);
  });
});
