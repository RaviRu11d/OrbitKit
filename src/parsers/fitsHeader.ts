/**
 * FITS header card parsing.
 *
 * A FITS header is a sequence of fixed-width 80-character ASCII cards, 36 per
 * 2880-byte block, terminated by a card whose keyword is END. See
 * docs/01-data-contract.md and docs/phase-1a.md for the card grammar.
 *
 * These are pure string/byte functions with no I/O, so the worker can call
 * them directly; no Web Worker is required here.
 */

/** Parsed value of a header card. Null when the card carries no value. */
export type CardValue = string | number | boolean | null;

/** A single parsed FITS header card. */
export interface Card {
  /** Columns 1-8, trimmed. */
  keyword: string;
  /** Parsed value, or null when the card has no "= " in columns 9-10. */
  value: CardValue;
  /** Text after the value, or after column 8 when there is no value. Trimmed. */
  comment: string;
  /** The original card text, unmodified. */
  raw: string;
}

/** A FITS card is exactly 80 characters wide. */
const CARD_WIDTH = 80;

/**
 * Parse a single 80-character FITS card.
 *
 * A card has a value only when columns 9-10 are exactly "= "; otherwise the
 * value is null and everything after column 8 (trimmed) is the comment.
 *
 * Never throws: malformed input degrades to null/empty fields.
 */
export function parseCard(raw: string): Card {
  try {
    // Parse against a padded copy so short cards still have the right layout,
    // but keep `raw` verbatim on the returned card.
    const padded = raw.padEnd(CARD_WIDTH, " ");
    const keyword = padded.slice(0, 8).trim();

    if (padded.slice(8, 10) !== "= ") {
      return {
        keyword,
        value: null,
        comment: padded.slice(8).trim(),
        raw,
      };
    }

    const body = padded.slice(10);
    const split = findCommentSplit(body);
    const valueText = split === -1 ? body : body.slice(0, split);
    const comment = split === -1 ? "" : body.slice(split + 1).trim();

    return { keyword, value: parseValue(valueText), comment, raw };
  } catch {
    // Defensive: card parsing must stay total even on odd input.
    return { keyword: "", value: null, comment: "", raw };
  }
}

/**
 * Find the index of the "/" that separates value from comment.
 *
 * A "/" inside a single-quoted string is not a separator; a doubled quote
 * ("''") inside a string is an escaped quote. Returns -1 when there is no
 * separator or the quoted string is unterminated.
 */
function findCommentSplit(body: string): number {
  let inString = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "'") {
      if (inString && body[i + 1] === "'") {
        i++; // skip the escaped quote
        continue;
      }
      inString = !inString;
      continue;
    }
    if (ch === "/" && !inString) {
      return i;
    }
  }
  return -1; // no separator, or an unterminated quoted string
}

/** Parse a card's value text into a CardValue, or null if malformed. */
function parseValue(text: string): CardValue {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }

  // Strings: single-quoted, with '' meaning one literal quote.
  if (trimmed.startsWith("'")) {
    if (!trimmed.endsWith("'") || trimmed.length < 2) {
      return null; // unterminated
    }
    const inner = trimmed.slice(1, -1);
    return inner.replace(/''/g, "'").trimEnd();
  }

  // Logical values are the exact uppercase tokens T / F.
  if (trimmed === "T") {
    return true;
  }
  if (trimmed === "F") {
    return false;
  }

  // Integers, then floats (Fortran "D" exponents mean "E").
  if (/^[+-]?\d+$/.test(trimmed)) {
    return Number(trimmed);
  }
  const floatLike = trimmed.replace(/[dD]/g, "E");
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(floatLike)) {
    const n = Number(floatLike);
    return Number.isFinite(n) ? n : null;
  }

  return null; // unrecognized -> no value
}

/** Reuse one decoder; TextDecoder construction is not free. */
let asciiDecoder: TextDecoder | null = null;

function decodeAscii(bytes: Uint8Array): string {
  try {
    if (typeof TextDecoder !== "undefined") {
      asciiDecoder ??= new TextDecoder("ascii");
      return asciiDecoder.decode(bytes);
    }
  } catch {
    // Fall through to the manual decoder below.
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] & 0x7f);
  }
  return out;
}

/** Result of parsing a header block; `ended` is true only if an END card was found. */
export interface HeaderBlock {
  cards: Card[];
  ended: boolean;
}

/**
 * Parse a header block of ASCII bytes into cards.
 *
 * Stops after the END card and reports `ended: true` only when an END card was
 * found. Only complete 80-character cards are parsed, so a trailing partial
 * block is ignored. CONTINUE cards are not joined.
 */
export function parseHeaderBlock(bytes: Uint8Array): HeaderBlock {
  const text = decodeAscii(bytes);
  const cards: Card[] = [];
  let ended = false;
  const usable = text.length - (text.length % CARD_WIDTH);

  for (let offset = 0; offset < usable; offset += CARD_WIDTH) {
    const card = parseCard(text.slice(offset, offset + CARD_WIDTH));
    cards.push(card);
    if (card.keyword === "END") {
      ended = true;
      break;
    }
  }
  return { cards, ended };
}

/**
 * Reduce cards to a keyword -> value map.
 *
 * First occurrence wins. COMMENT, HISTORY, and blank keywords are skipped.
 */
export function headerToMap(cards: Card[]): Record<string, CardValue> {
  const map: Record<string, CardValue> = {};
  const seen = new Set<string>();
  for (const card of cards) {
    if (
      card.keyword === "" ||
      card.keyword === "COMMENT" ||
      card.keyword === "HISTORY"
    ) {
      continue;
    }
    // Track keys in a Set rather than testing `keyword in map`: `in` also
    // matches Object.prototype members, which would mis-handle odd keywords.
    if (seen.has(card.keyword)) {
      continue;
    }
    seen.add(card.keyword);
    map[card.keyword] = card.value;
  }
  return map;
}