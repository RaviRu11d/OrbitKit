import { describe, expect, it } from "vitest";
import { type HduInfo, scanHdus } from "../src/parsers/fitsHdus";
import {
  type FitsTableSchema,
  parseFitsTableSchema,
  readFitsNumericColumn,
  readFitsTableRows,
  toPublicTableSchema,
} from "../src/parsers/fitsTable";

const BLOCK = 2880;
const encoder = new TextEncoder();

/** Format one 80-character FITS header card. */
function card(keyword: string, value?: string | number | boolean, comment = ""): string {
  if (value === undefined) return keyword.padEnd(80, " ");
  const text =
    typeof value === "string"
      ? `'${value}'`
      : value === true
        ? "T"
        : value === false
          ? "F"
          : String(value);
  const tail = comment === "" ? "" : ` / ${comment}`;
  return `${keyword.padEnd(8)}= ${text.padEnd(20)}${tail}`.padEnd(80, " ").slice(0, 80);
}

/** Encode cards (END appended) into a 2880-byte-padded header block. */
function headerBlock(cards: string[]): Uint8Array {
  const text = [...cards, card("END")].join("");
  return encoder.encode(text.padEnd(Math.ceil(text.length / BLOCK) * BLOCK, " "));
}

/** Zero-pad bytes up to the next 2880-byte block. */
function padToBlock(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.length / BLOCK) * BLOCK);
  out.set(bytes);
  return out;
}

const PRIMARY = [card("SIMPLE", true), card("BITPIX", 8), card("NAXIS", 0), card("EXTEND", true)];

/** Assemble a FITS blob: primary HDU, one extension HDU, padded data. */
function fitsFile(extension: string[], data: Uint8Array): Blob {
  return new Blob([headerBlock(PRIMARY), headerBlock(extension), padToBlock(data)]);
}

// ---------------------------------------------------------------- BINTABLE

const ROW_BYTES = 60;

const BINTABLE_CARDS = [
  card("XTENSION", "BINTABLE"),
  card("BITPIX", 8),
  card("NAXIS", 2),
  card("NAXIS1", ROW_BYTES),
  card("NAXIS2", 3),
  card("PCOUNT", 0),
  card("GCOUNT", 1),
  card("TFIELDS", 11),
  card("TTYPE1", "FLAG_B"), card("TFORM1", "B"),
  card("TTYPE2", "COUNT"), card("TFORM2", "I"), card("TNULL2", -999),
  card("TSCAL2", 2), card("TZERO2", 10),
  card("TTYPE3", "ID"), card("TFORM3", "J"),
  card("TTYPE4", "BIG"), card("TFORM4", "K"),
  card("TTYPE5", "FLUX"), card("TFORM5", "E"), card("TUNIT5", "Jy"),
  card("TTYPE6", "DBL"), card("TFORM6", "D"),
  card("TTYPE7", "OK"), card("TFORM7", "L"),
  card("TTYPE8", "NAME"), card("TFORM8", "8A"),
  card("TTYPE9", "VEC"), card("TFORM9", "3E"),
  card("TTYPE10", "PH"), card("TFORM10", "1PE(10)"),
  card("TTYPE11", "AFTER"), card("TFORM11", "J"),
];

/** Build the 3 x 60-byte BINTABLE payload. */
function bintableData(): Uint8Array {
  const bytes = new Uint8Array(3 * ROW_BYTES);
  const view = new DataView(bytes.buffer);
  const at = (row: number, offset: number): number => row * ROW_BYTES + offset;
  const f32 = (row: number, offset: number, values: number[]): void => {
    values.forEach((value, k) => view.setFloat32(at(row, offset + 4 * k), value, false));
  };

  // Row 0: every value present.
  view.setUint8(at(0, 0), 7);
  view.setInt16(at(0, 1), 100, false);
  view.setInt32(at(0, 3), -123456, false);
  view.setBigInt64(at(0, 7), 1234567890123n, false);
  view.setFloat32(at(0, 15), 1.5, false);
  view.setFloat64(at(0, 19), 2.25, false);
  view.setUint8(at(0, 27), 0x54);
  bytes.set(encoder.encode("abc   \0\0"), at(0, 28));
  f32(0, 36, [1, 2, 3]);
  view.setInt32(at(0, 56), 42, false);

  // Row 1: TNULL, NaN, Infinity, 'F'.
  view.setUint8(at(1, 0), 255);
  view.setInt16(at(1, 1), -999, false);
  view.setInt32(at(1, 3), 0, false);
  view.setBigInt64(at(1, 7), -1n, false);
  view.setFloat32(at(1, 15), NaN, false);
  view.setFloat64(at(1, 19), Infinity, false);
  view.setUint8(at(1, 27), 0x46);
  bytes.set(encoder.encode("xy      "), at(1, 28));
  f32(1, 36, [4, 5, 6]);
  view.setInt32(at(1, 56), -7, false);

  // Row 2: scaled integer; logical byte and NAME stay 0 (null / empty).
  view.setInt16(at(2, 1), 5, false);
  view.setInt32(at(2, 3), 999, false);
  view.setBigInt64(at(2, 7), 1n, false);
  view.setFloat32(at(2, 15), -0.25, false);
  view.setFloat64(at(2, 19), 1e300, false);
  view.setInt32(at(2, 56), 3, false);

  return bytes;
}

const BINTABLE_ROWS = [
  [7, 210, -123456, 1234567890123, 1.5, 2.25, true, "abc", "[3 E]", "[1PE(10)]", 42],
  [255, null, 0, -1, null, null, false, "xy", "[3 E]", "[1PE(10)]", -7],
  [0, 20, 999, 1, -0.25, 1e300, null, "", "[3 E]", "[1PE(10)]", 3],
];

async function loadBintable(): Promise<{ file: Blob; hdu: HduInfo; schema: FitsTableSchema }> {
  const file = fitsFile(BINTABLE_CARDS, bintableData());
  const hdus = await scanHdus(file);
  const hdu = hdus[1];
  return { file, hdu, schema: parseFitsTableSchema(hdu, hdu.cards) };
}

describe("parseFitsTableSchema (BINTABLE)", () => {
  it("parses names, offsets, widths, kinds and plottable flags", async () => {
    const { schema } = await loadBintable();
    expect(schema.kind).toBe("BINTABLE");
    expect(schema.rowBytes).toBe(ROW_BYTES);
    expect(schema.rowCount).toBe(3);
    expect(schema.columns.map((c) => c.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(schema.columns.map((c) => c.name)).toEqual([
      "FLAG_B", "COUNT", "ID", "BIG", "FLUX", "DBL", "OK", "NAME", "VEC", "PH", "AFTER",
    ]);
    expect(schema.columns.map((c) => c.byteOffset)).toEqual([
      0, 1, 3, 7, 15, 19, 27, 28, 36, 48, 56,
    ]);
    expect(schema.columns.map((c) => c.byteWidth)).toEqual([1, 2, 4, 8, 4, 8, 1, 8, 12, 8, 4]);
    expect(schema.columns.map((c) => c.kind)).toEqual([
      "number", "number", "number", "number", "number", "number",
      "boolean", "string", "vector", "unsupported", "number",
    ]);
    expect(schema.columns.map((c) => c.plottable)).toEqual([
      true, true, true, true, true, true, false, false, false, false, true,
    ]);
  });

  it("keeps TFORM, repeat, type code, unit and scaling keywords", async () => {
    const { schema } = await loadBintable();
    const count = schema.columns[1];
    expect(count.tform).toBe("I");
    expect(count.typeCode).toBe("I");
    expect(count.repeat).toBe(1);
    expect(count.tnull).toBe(-999);
    expect(count.tscal).toBe(2);
    expect(count.tzero).toBe(10);

    expect(schema.columns[4].unit).toBe("Jy");
    expect(schema.columns[4].tform).toBe("E");

    const name = schema.columns[7];
    expect(name.tform).toBe("8A");
    expect(name.typeCode).toBe("A");
    expect(name.repeat).toBe(8);
    expect(name.byteWidth).toBe(8);

    const vec = schema.columns[8];
    expect(vec.tform).toBe("3E");
    expect(vec.typeCode).toBe("E");
    expect(vec.repeat).toBe(3);
    expect(vec.byteWidth).toBe(12);

    // 1PE(10) is 8 bytes regardless of repeat; the next column must not drift.
    const ph = schema.columns[9];
    expect(ph.tform).toBe("1PE(10)");
    expect(ph.typeCode).toBe("P");
    expect(ph.repeat).toBe(1);
    expect(ph.byteWidth).toBe(8);
    expect(ph.byteOffset).toBe(48);

    const after = schema.columns[10];
    expect(after.tform).toBe("J");
    expect(after.kind).toBe("number");
    expect(after.byteOffset).toBe(56);
  });

  it("strips FITS-only fields in toPublicTableSchema", async () => {
    const { schema } = await loadBintable();
    const pub = toPublicTableSchema(schema);
    expect(pub.rowCount).toBe(3);
    expect(pub.columns).toHaveLength(11);
    expect(pub.columns[1]).toEqual({
      index: 1, name: "COUNT", unit: "", kind: "number", plottable: true,
    });
    expect(pub.columns[4]).toEqual({
      index: 4, name: "FLUX", unit: "Jy", kind: "number", plottable: true,
    });
    expect(pub.columns[7]).toEqual({
      index: 7, name: "NAME", unit: "", kind: "string", plottable: false,
    });
    for (const col of pub.columns) {
      expect(Object.keys(col).sort()).toEqual(["index", "kind", "name", "plottable", "unit"]);
    }
    expect("tform" in pub.columns[0]).toBe(false);
    expect("byteOffset" in pub.columns[0]).toBe(false);
    expect("tscal" in pub.columns[0]).toBe(false);
  });

  it("throws for an IMAGE HDU", async () => {
    const file = fitsFile(BINTABLE_CARDS, bintableData());
    const [primary] = await scanHdus(file);
    expect(() => parseFitsTableSchema(primary, primary.cards)).toThrow(
      "Not a table HDU: IMAGE",
    );
  });
});

describe("readFitsTableRows (BINTABLE)", () => {
  it("decodes every cell type across all rows", async () => {
    const { file, hdu, schema } = await loadBintable();
    const page = await readFitsTableRows(file, hdu, schema, 0, 10);
    expect(page).toEqual({ startRow: 0, rowCount: 3, totalRows: 3, rows: BINTABLE_ROWS });
  });

  it("returns the exact slice for startRow=1, count=2", async () => {
    const { file, hdu, schema } = await loadBintable();
    const page = await readFitsTableRows(file, hdu, schema, 1, 2);
    expect(page.startRow).toBe(1);
    expect(page.rowCount).toBe(2);
    expect(page.totalRows).toBe(3);
    expect(page.rows).toEqual(BINTABLE_ROWS.slice(1, 3));
  });

  it("returns an empty page for out-of-range startRow", async () => {
    const { file, hdu, schema } = await loadBintable();
    const page = await readFitsTableRows(file, hdu, schema, 99, 5);
    expect(page).toEqual({ startRow: 3, rowCount: 0, totalRows: 3, rows: [] });
  });

  it("returns an empty page for a zero count", async () => {
    const { file, hdu, schema } = await loadBintable();
    const page = await readFitsTableRows(file, hdu, schema, 1, 0);
    expect(page).toEqual({ startRow: 1, rowCount: 0, totalRows: 3, rows: [] });
  });
});

describe("readFitsNumericColumn (BINTABLE)", () => {
  it("returns scaled Float64Array values with TNULL and NaN as NaN", async () => {
    const { file, hdu, schema } = await loadBintable();
    const count = await readFitsNumericColumn(file, hdu, schema, 1);
    expect(count).toBeInstanceOf(Float64Array);
    expect(Array.from(count)).toEqual([210, NaN, 20]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 2))).toEqual([
      -123456, 0, 999,
    ]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 4))).toEqual([
      1.5, NaN, -0.25,
    ]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 5))).toEqual([
      2.25, NaN, 1e300,
    ]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 10))).toEqual([42, -7, 3]);
  });

  it("throws for string, vector, unsupported and out-of-range columns", async () => {
    const { file, hdu, schema } = await loadBintable();
    await expect(readFitsNumericColumn(file, hdu, schema, 7)).rejects.toThrow("is not numeric");
    await expect(readFitsNumericColumn(file, hdu, schema, 8)).rejects.toThrow("is not numeric");
    await expect(readFitsNumericColumn(file, hdu, schema, 9)).rejects.toThrow("is not numeric");
    await expect(readFitsNumericColumn(file, hdu, schema, 11)).rejects.toThrow(
      "does not exist",
    );
    await expect(readFitsNumericColumn(file, hdu, schema, -1)).rejects.toThrow(
      "does not exist",
    );
  });
});

// -------------------------------------------------------------- ASCII TABLE

const ASCII_ROW_BYTES = 42;

const ASCII_CARDS = [
  card("XTENSION", "TABLE"),
  card("BITPIX", 8),
  card("NAXIS", 2),
  card("NAXIS1", ASCII_ROW_BYTES),
  card("NAXIS2", 3),
  card("PCOUNT", 0),
  card("GCOUNT", 1),
  card("TFIELDS", 5),
  card("TTYPE1", "NAME"), card("TFORM1", "A8"), card("TBCOL1", 1), card("TNULL1", "NULL"),
  card("TTYPE2", "COUNT"), card("TFORM2", "I6"), card("TBCOL2", 9),
  card("TSCAL2", 2), card("TZERO2", 100),
  card("TTYPE3", "FVAL"), card("TFORM3", "F8.2"), card("TBCOL3", 15),
  card("TTYPE4", "DVAL"), card("TFORM4", "D10.3"), card("TBCOL4", 23),
  card("TTYPE5", "EVAL"), card("TFORM5", "E10.2"), card("TBCOL5", 33),
];

/** Format one fixed-width ASCII table row; throws if a field overflows. */
function asciiRow(
  name: string,
  count: string,
  fval: string,
  dval: string,
  evalue: string,
): string {
  const text =
    name.padEnd(8, " ") +
    count.padStart(6, " ") +
    fval.padStart(8, " ") +
    dval.padStart(10, " ") +
    evalue.padStart(10, " ");
  if (text.length !== ASCII_ROW_BYTES) throw new Error("ASCII fixture row has wrong width");
  return text;
}

function asciiData(): Uint8Array {
  return encoder.encode(
    [
      asciiRow("alpha", "12", "3.50", "1.25D+02", "2.50E-01"),
      asciiRow("NULL", "", "-1.75", "0.00D+00", "1.00E+00"),
      asciiRow("beta", "5", "0.00", "-3.00D-01", "3.00E+02"),
    ].join(""),
  );
}

async function loadAscii(): Promise<{ file: Blob; hdu: HduInfo; schema: FitsTableSchema }> {
  const file = fitsFile(ASCII_CARDS, asciiData());
  const hdus = await scanHdus(file);
  const hdu = hdus[1];
  return { file, hdu, schema: parseFitsTableSchema(hdu, hdu.cards) };
}

describe("ASCII TABLE", () => {
  it("parses TBCOL offsets, Fortran widths, kinds and TNULL", async () => {
    const { schema } = await loadAscii();
    expect(schema.kind).toBe("TABLE");
    expect(schema.rowBytes).toBe(ASCII_ROW_BYTES);
    expect(schema.rowCount).toBe(3);
    expect(schema.columns.map((c) => c.name)).toEqual(["NAME", "COUNT", "FVAL", "DVAL", "EVAL"]);
    expect(schema.columns.map((c) => c.byteOffset)).toEqual([0, 8, 14, 22, 32]);
    expect(schema.columns.map((c) => c.byteWidth)).toEqual([8, 6, 8, 10, 10]);
    expect(schema.columns.map((c) => c.repeat)).toEqual([1, 1, 1, 1, 1]);
    expect(schema.columns.map((c) => c.typeCode)).toEqual(["A", "I", "F", "D", "E"]);
    expect(schema.columns.map((c) => c.tform)).toEqual(["A8", "I6", "F8.2", "D10.3", "E10.2"]);
    expect(schema.columns.map((c) => c.kind)).toEqual([
      "string", "number", "number", "number", "number",
    ]);
    expect(schema.columns.map((c) => c.plottable)).toEqual([false, true, true, true, true]);
    expect(schema.columns[0].tnull).toBe("NULL");
    expect(schema.columns[1].tscal).toBe(2);
    expect(schema.columns[1].tzero).toBe(100);
  });

  it("decodes ASCII cells including Fortran D exponents, TNULL and blanks", async () => {
    const { file, hdu, schema } = await loadAscii();
    const page = await readFitsTableRows(file, hdu, schema, 0, 100);
    expect(page).toEqual({
      startRow: 0,
      rowCount: 3,
      totalRows: 3,
      rows: [
        ["alpha", 124, 3.5, 125, 0.25],
        [null, null, -1.75, 0, 1],
        ["beta", 110, 0, -0.3, 300],
      ],
    });
  });

  it("reads ASCII numeric columns as Float64Array", async () => {
    const { file, hdu, schema } = await loadAscii();
    const count = await readFitsNumericColumn(file, hdu, schema, 1);
    expect(count).toBeInstanceOf(Float64Array);
    expect(Array.from(count)).toEqual([124, NaN, 110]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 2))).toEqual([
      3.5, -1.75, 0,
    ]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 3))).toEqual([
      125, 0, -0.3,
    ]);
    expect(Array.from(await readFitsNumericColumn(file, hdu, schema, 4))).toEqual([
      0.25, 1, 300,
    ]);
  });

  it("throws for a string column", async () => {
    const { file, hdu, schema } = await loadAscii();
    await expect(readFitsNumericColumn(file, hdu, schema, 0)).rejects.toThrow("is not numeric");
  });
});
