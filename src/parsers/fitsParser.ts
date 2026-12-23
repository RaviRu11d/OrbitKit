/**
 * FITS summary builder.
 *
 * Turns the structural HDU scan (fitsHdus.scanHdus) into a plain-data
 * summary of the HDU list and header cards. Everything here is JSON-safe:
 * no functions, no typed arrays, so the result can be posted straight
 * from the worker to the main thread.
 */

import { type Card, type CardValue } from "./fitsHeader";
import { type CompressedImageInfo, scanHdus } from "./fitsHdus";

/** Plain-text view of one header card. */
export interface CardSummary {
  /** Keyword, columns 1-8 trimmed. Empty for blank/comment cards. */
  key: string;
  /** Card value as text, or "" when the card carries no value. */
  value: string;
  /** Comment text, trimmed. */
  comment: string;
}

/** Plain-data summary of one HDU. */
export interface HduSummary {
  /** Position in the file's HDU sequence; 0 is the primary HDU. */
  index: number;
  /** EXTNAME value when present, else "Primary" / "HDU <index>". */
  name: string;
  /** HDU type. */
  kind: "IMAGE" | "BINTABLE" | "TABLE" | "COMPRESSED_IMAGE" | "UNKNOWN";
  /** BITPIX value (for compressed images: ZBITPIX), or null. */
  bitpix: number | null;
  /** NAXIS1..NAXISn values (for compressed images: uncompressed zshape). */
  axes: number[];
  /** Tile-compression metadata; present only for COMPRESSED_IMAGE HDUs. */
  compression?: CompressedImageInfo;
  /** Unpadded data size per the contract. */
  dataBytes: number;
  /** True when the data section runs past the end of the file. */
  truncated: boolean;
  /** Header cards as plain text, blank cards and END skipped. */
  cards: CardSummary[];
}

/** Plain-data summary of a whole FITS file. */
export interface FitsSummary {
  hdus: HduSummary[];
}

/** Display name for an HDU: trimmed EXTNAME, or a positional fallback. */
function nameFor(index: number, keywords: Record<string, CardValue>): string {
  const extname = keywords["EXTNAME"];
  if (typeof extname === "string" && extname.trim() !== "") {
    return extname.trim();
  }
  return index === 0 ? "Primary" : "HDU " + index;
}

/** Convert a card value to text; null becomes "". */
function valueToText(value: CardValue): string {
  return value === null ? "" : String(value);
}

/** Plain-text cards, skipping blank cards and the END card. */
function toCardSummaries(cards: Card[]): CardSummary[] {
  const summaries: CardSummary[] = [];
  for (const card of cards) {
    if (card.keyword === "END") {
      continue;
    }
    if (card.keyword === "" && card.comment === "") {
      continue; // blank card
    }
    summaries.push({
      key: card.keyword,
      value: valueToText(card.value),
      comment: card.comment,
    });
  }
  return summaries;
}

/**
 * Summarize a FITS file's HDU list and header cards as plain data.
 * Throws when the blob is not a valid FITS file (as reported by scanHdus).
 */
export async function summarizeFits(file: Blob): Promise<FitsSummary> {
  const hdus = await scanHdus(file);
  return {
    hdus: hdus.map((hdu) => ({
      index: hdu.index,
      name: nameFor(hdu.index, hdu.keywords),
      kind: hdu.kind,
      bitpix: hdu.bitpix,
      axes: hdu.axes,
      ...(hdu.compression !== undefined ? { compression: hdu.compression } : {}),
      dataBytes: hdu.dataBytes,
      truncated: hdu.truncated,
      cards: toCardSummaries(hdu.cards),
    })),
  };
}
