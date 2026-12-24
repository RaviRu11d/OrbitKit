import { describe, expect, it } from "vitest";
import {
  CSV_RECORD_SEPARATOR,
  escapeCsvField,
  serializeCsvRows,
} from "../src/utils/csvExport";

describe("escapeCsvField", () => {
  it("leaves plain text, numbers, and booleans unquoted", () => {
    expect(escapeCsvField("star")).toBe("star");
    expect(escapeCsvField("two words")).toBe("two words");
    expect(escapeCsvField(42)).toBe("42");
    expect(escapeCsvField(-1.5)).toBe("-1.5");
    expect(escapeCsvField(true)).toBe("true");
    expect(escapeCsvField(false)).toBe("false");
    expect(escapeCsvField("")).toBe("");
  });

  it("quotes commas, quotes, and all newline forms", () => {
    expect(escapeCsvField("a,b")).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField("line1\nline2")).toBe('"line1\nline2"');
    expect(escapeCsvField("line1\rline2")).toBe('"line1\rline2"');
    expect(escapeCsvField("a,b\r\n\"c\"")).toBe('"a,b\r\n""c"""');
  });

  it("emits empty fields for null, undefined, NaN, and non-finite numbers", () => {
    expect(escapeCsvField(null)).toBe("");
    expect(escapeCsvField(undefined)).toBe("");
    expect(escapeCsvField(Number.NaN)).toBe("");
    expect(escapeCsvField(Number.POSITIVE_INFINITY)).toBe("");
    expect(escapeCsvField(Number.NEGATIVE_INFINITY)).toBe("");
  });

  it("preserves 19-digit integer strings and leading zeros verbatim", () => {
    expect(escapeCsvField("1234567890123456789")).toBe("1234567890123456789");
    expect(escapeCsvField("0001234567890123456")).toBe("0001234567890123456");
    expect(escapeCsvField("1234567890123456789,row")).toBe(
      '"1234567890123456789,row"',
    );
  });
});

describe("serializeCsvRows", () => {
  it("serializes headers and rows with CRLF and RFC-4180 escaping", () => {
    const headers = ["id", "name", "note"];
    const rows: unknown[][] = [
      [1, "Ada", "a,b"],
      ["1234567890123456789", 'He said "hi"', "line1\nline2"],
      [null, undefined, Number.NaN],
    ];
    const expected = [
      "id,name,note",
      "1,Ada,\"a,b\"",
      '1234567890123456789,"He said ""hi""","line1\nline2"',
      ",,",
      "",
    ].join("\r\n");
    expect(CSV_RECORD_SEPARATOR).toBe("\r\n");
    const csv = serializeCsvRows(headers, rows);
    expect(csv).toBe(expected);
    expect(csv).toContain("1234567890123456789");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("handles empty tables and optional headers cleanly", () => {
    expect(serializeCsvRows([], [])).toBe("");
    expect(serializeCsvRows(["a", "b"], [])).toBe("a,b\r\n");
    expect(serializeCsvRows([], [[1, "x"]])).toBe("1,x\r\n");
    expect(serializeCsvRows(["a", ""], [[null, null]])).toBe("a,\r\n,\r\n");
  });

  it("composes header and chunk parts identically to one-shot export", () => {
    const headers = ["col_a", "col b"];
    const rows: unknown[][] = [
      [1, "plain"],
      ["1234567890123456789", "comma, value"],
      [null, 'quote "x"'],
      [Number.NaN, "line1\r\nline2"],
    ];
    const headerPart = serializeCsvRows(headers, []);
    const chunkA = serializeCsvRows([], rows.slice(0, 2));
    const chunkB = serializeCsvRows([], rows.slice(2));
    expect(headerPart + chunkA + chunkB).toBe(serializeCsvRows(headers, rows));
  });
});
