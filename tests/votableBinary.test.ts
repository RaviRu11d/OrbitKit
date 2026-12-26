import { describe, expect, it } from "vitest";
import { parseVotable } from "../src/parsers/votableParser";

const bytes = (...values: number[]): string => Buffer.from(values).toString("base64");

const float32 = (x: number): number[] => {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setFloat32(0, x, false);
  return [...buf];
};

const float64 = (x: number): number[] => {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setFloat64(0, x, false);
  return [...buf];
};

const binaryDoc = (fields: string, encoding: "BINARY" | "BINARY2", stream: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>` +
  `<VOTABLE version="1.4"><RESOURCE><TABLE name="t">${fields}` +
  `<DATA><${encoding}><STREAM encoding="base64">${stream}</STREAM></${encoding}>` +
  `</DATA></TABLE></RESOURCE></VOTABLE>`;

describe("inline BINARY streams", () => {
  it("reads fixed-width bit columns MSB-first", () => {
    const xml = binaryDoc(
      '<FIELD name="flags" datatype="bit" arraysize="8"/>',
      "BINARY",
      bytes(0xb0, 0x0f),
    );
    expect(parseVotable(xml).tables[0].getRows(0, 2).rows).toEqual([
      ["10110000"],
      ["00001111"],
    ]);
  });

  it("reads sub-byte and length-prefixed bit columns", () => {
    const fields =
      '<FIELD name="nib" datatype="bit" arraysize="4"/>' +
      '<FIELD name="var" datatype="bit" arraysize="*"/>';
    // nib = first 4 bits of 0xc0 ("1100"); var has a 4-byte count prefix of
    // 3, then 3 bits from 0xd0 = 11010000, MSB-first → "110"
    const xml = binaryDoc(fields, "BINARY", bytes(0xc0, 0, 0, 0, 3, 0xd0));
    expect(parseVotable(xml).tables[0].getRows(0, 1).rows).toEqual([["1100", "110"]]);
  });

  it("decodes floatComplex and doubleComplex values", () => {
    const fields =
      '<FIELD name="fc" datatype="floatComplex"/>' +
      '<FIELD name="dc" datatype="doubleComplex" arraysize="2"/>';
    const xml = binaryDoc(
      fields,
      "BINARY",
      bytes(
        ...float32(1.5), ...float32(-2.5),
        ...float64(1), ...float64(2), ...float64(3), ...float64(4),
      ),
    );
    expect(parseVotable(xml).tables[0].getRows(0, 1).rows).toEqual([
      ["(1.5, -2.5)", "[(1, 2), (3, 4)]"],
    ]);
  });

  it("reads single-precision floats with IVOA formatting", () => {
    const xml = binaryDoc(
      '<FIELD name="x" datatype="float" arraysize="3"/>',
      "BINARY",
      bytes(
        ...float32(0.1), ...float32(2), ...float32(1 / 3),
      ),
    );
    expect(parseVotable(xml).tables[0].getRows(0, 1).rows).toEqual([
      ["[0.1, 2, 0.3333333]"],
    ]);
  });
});

describe("BINARY2 null masks", () => {
  it("masks fixed-width nulls while keeping stream alignment", () => {
    // Row 0: both cells present. Row 1: first cell masked (payload still read).
    // Masks are MSB-first: bit 7 of the flag byte marks column 0.
    const stream = new Uint8Array([
      0x00, ...float32(1.5), ...float32(2.5),
      0x80, ...float32(99), ...float32(4.5),
    ]);
    const xml = binaryDoc(
      '<FIELD name="a" datatype="float"/><FIELD name="b" datatype="float"/>',
      "BINARY2",
      bytes(...stream),
    );
    expect(parseVotable(xml).tables[0].getRows(0, 2).rows).toEqual([
      [1.5, 2.5],
      [null, 4.5],
    ]);
  });

  it("masks past eight columns with a second mask byte", () => {
    const fields = Array.from({ length: 10 }, (_, i) => `<FIELD name="f${i}" datatype="int"/>`);
    // Null columns 0 and 9: MSB-first masks put column 0 in bit 7 of byte 0
    // and column 9 in bit 6 of byte 1.
    const mask = new Uint8Array([0b10000000, 0b01000000]);
    const payload: number[] = [];
    for (let i = 0; i < 10; i++) payload.push(0, 0, 0, i + 1);
    const xml = binaryDoc(fields.join(""), "BINARY2", bytes(...mask, ...payload));
    expect(parseVotable(xml).tables[0].getRows(0, 1).rows).toEqual([
      [null, 2, 3, 4, 5, 6, 7, 8, 9, null],
    ]);
  });
});

describe("BINARY edge cases", () => {
  it("returns an empty table for a zero-length stream", () => {
    const xml = binaryDoc('<FIELD name="x" datatype="int"/>', "BINARY", "");
    expect(parseVotable(xml).tables[0].getRows(0, 5)).toEqual({
      startRow: 0, rowCount: 0, totalRows: 0, rows: [],
    });
  });

  it("throws when a non-empty stream has no FIELD columns", () => {
    const xml = binaryDoc("", "BINARY", bytes(0x00, 0x00, 0x00, 0x01));
    expect(() => parseVotable(xml)).toThrow(/no FIELD columns/);
  });

  it("reports truncated streams with row and column context", () => {
    const xml = binaryDoc('<FIELD name="x" datatype="int"/>', "BINARY", bytes(0x00));
    expect(() => parseVotable(xml)).toThrow(/Row 1, column "x".*truncated/);
  });

  it("rejects invalid base64 in the STREAM element", () => {
    const xml =
      `<VOTABLE version="1.4"><RESOURCE><TABLE>` +
      `<FIELD name="x" datatype="int"/>` +
      `<DATA><BINARY><STREAM encoding="base64">!!!!</STREAM></BINARY></DATA>` +
      `</TABLE></RESOURCE></VOTABLE>`;
    expect(() => parseVotable(xml)).toThrow(/Invalid base64/);
  });
});

describe("document-level validation", () => {
  it("rejects a non-VOTable root element", () => {
    expect(() => parseVotable("<HTML><BODY/></HTML>")).toThrow(/Not a VOTable document/);
  });

  it("rejects unsupported VOTable versions", () => {
    expect(() => parseVotable('<VOTABLE version="9.9"/>')).toThrow(/Unsupported VOTable version/);
    expect(() => parseVotable("<VOTABLE/>")).toThrow(/Unsupported VOTable version/);
  });
});
