import { describe, expect, it } from "vitest";
import {
  headerToMap,
  parseCard,
  parseHeaderBlock,
} from "../src/parsers/fitsHeader";

/** Pad/truncate a string to a real 80-column FITS card. */
const card = (s: string): string => s.padEnd(80, " ").slice(0, 80);

const enc = new TextEncoder();

describe("parseCard", () => {
  it("parses an integer value", () => {
    const c = parseCard(card("BITPIX  =                   32"));
    expect(c.keyword).toBe("BITPIX");
    expect(c.value).toBe(32);
    expect(c.comment).toBe("");
  });

  it("parses a negative float with E exponent", () => {
    const c = parseCard(card("CRPIX1  =              -1.0E-3"));
    expect(c.value).toBe(-0.001);
  });

  it("treats a Fortran D exponent as E", () => {
    const c = parseCard(card("SCALE   =                 1.5D3"));
    expect(c.value).toBe(1500);
  });

  it("parses T/F as booleans", () => {
    expect(parseCard(card("SIMPLE  =                    T")).value).toBe(true);
    expect(parseCard(card("EXTEND  =                    F")).value).toBe(false);
  });

  it("does not treat lowercase t/f as booleans", () => {
    expect(parseCard(card("FOO     =                    t")).value).toBe(null);
  });

  it("trims trailing spaces from string values", () => {
    const c = parseCard(card("OBJECT  = 'M 31           '"));
    expect(c.value).toBe("M 31");
  });

  it("unescapes a doubled quote", () => {
    const c = parseCard(card("ORIGIN  = 'O''Brien       '"));
    expect(c.value).toBe("O'Brien");
  });

  it("keeps a slash inside a quoted string", () => {
    const c = parseCard(card("FILTER  = 'V / R         '"));
    expect(c.value).toBe("V / R");
    expect(c.comment).toBe("");
  });

  it("splits value and comment on the first slash", () => {
    const c = parseCard(card("NAXIS   =                    2 / number of axes"));
    expect(c.value).toBe(2);
    expect(c.comment).toBe("number of axes");
  });

  it("reads the comment of a valueless card", () => {
    const c = parseCard(card("COMMENT  This is a comment"));
    expect(c.keyword).toBe("COMMENT");
    expect(c.value).toBeNull();
    expect(c.comment).toBe("This is a comment");
  });

  it("parses END as a valueless card", () => {
    const c = parseCard(card("END"));
    expect(c.keyword).toBe("END");
    expect(c.value).toBeNull();
    expect(c.comment).toBe("");
  });

  it("parses a blank card", () => {
    const c = parseCard(card(""));
    expect(c.keyword).toBe("");
    expect(c.value).toBeNull();
    expect(c.comment).toBe("");
  });

  it("keeps raw verbatim even when short", () => {
    const c = parseCard("BITPIX  =                   32");
    expect(c.raw).toBe("BITPIX  =                   32");
    expect(c.value).toBe(32);
  });

  it("does not throw on garbage", () => {
    const c = parseCard("\u0000\u0001 not a card = ???");
    expect(c.value).toBeNull();
  });

  it("returns null for an unterminated string", () => {
    const c = parseCard(card("BAD     = 'unterminated"));
    expect(c.value).toBeNull();
  });
});

describe("parseHeaderBlock", () => {
  it("parses a full 36-card block ending in END", () => {
    const lines = [
      "SIMPLE  =                    T / conforms to FITS standard",
      "BITPIX  =                   16 / array data type",
      "NAXIS   =                    2 / number of array dimensions",
      "NAXIS1  =                    4",
      "NAXIS2  =                    3",
    ];
    while (lines.length < 35) lines.push("");
    lines.push("END");
    const bytes = enc.encode(lines.map(card).join(""));

    const { cards } = parseHeaderBlock(bytes);
    expect(cards).toHaveLength(36);
    expect(cards[0].keyword).toBe("SIMPLE");
    expect(cards[0].value).toBe(true);
    expect(cards[0].comment).toBe("conforms to FITS standard");
    expect(cards[35].keyword).toBe("END");
  });

  it("stops at END and ignores the space padding after it", () => {
    const block =
      card("SIMPLE  =                    T") + card("END") + card("").repeat(10);
    const { cards } = parseHeaderBlock(enc.encode(block));
    expect(cards).toHaveLength(2);
    expect(cards[1].keyword).toBe("END");
  });

  it("parses every card when the block has no END", () => {
    const { cards } = parseHeaderBlock(
      enc.encode(card("SIMPLE  =                    T") + card("BITPIX  =                   16")),
    );
    expect(cards).toHaveLength(2);
    expect(cards[0].keyword).toBe("SIMPLE");
    expect(cards[1].keyword).toBe("BITPIX");
  });

  it("ignores a trailing partial card", () => {
    const { cards } = parseHeaderBlock(
      enc.encode(card("BITPIX  =                   16") + "SIMPLE"),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].keyword).toBe("BITPIX");
  });

  it("handles an empty block", () => {
    expect(parseHeaderBlock(new Uint8Array(0)).cards).toHaveLength(0);
  });

  it("reports ended true when an END card is found", () => {
    const block = card("SIMPLE  =                    T") + card("END") + card("");
    const { ended } = parseHeaderBlock(enc.encode(block));
    expect(ended).toBe(true);
  });

  it("reports ended false when the block has no END", () => {
    const block = card("SIMPLE  =                    T") + card("BITPIX  =                   16");
    const { ended } = parseHeaderBlock(enc.encode(block));
    expect(ended).toBe(false);
  });
});

describe("headerToMap", () => {
  const { cards } = parseHeaderBlock(
    enc.encode(
      [
        "SIMPLE  =                    T",
        "BITPIX  =                   16",
        "BITPIX  =                   32",
        "COMMENT   first comment line",
        "HISTORY   a history line",
        "END",
      ]
        .map(card)
        .join(""),
    ),
  );

  it("maps keywords to values, first occurrence wins", () => {
    const map = headerToMap(cards);
    expect(map.SIMPLE).toBe(true);
    expect(map.BITPIX).toBe(16);
  });

  it("skips COMMENT, HISTORY, and blank keywords", () => {
    const map = headerToMap(cards);
    expect("COMMENT" in map).toBe(false);
    expect("HISTORY" in map).toBe(false);
    expect("" in map).toBe(false);
  });

  it("maps END to null", () => {
    const map = headerToMap(cards);
    expect(map.END).toBeNull();
  });
});