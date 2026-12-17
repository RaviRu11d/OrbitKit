// Generates tiny FITS test files into tests/fixtures/.
// No dependencies beyond Node built-ins. See docs/phase-1a.md for the format facts.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BLOCK = 2880; // FITS block size in bytes
const CARD_LEN = 80; // one FITS keyword card
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'tests', 'fixtures');

// ---- card / header helpers -------------------------------------------------

/**
 * Build one 80-character FITS card.
 * Numbers are written unquoted, booleans as T/F, strings single-quoted.
 */
export function card(keyword, value, comment) {
  let valueText;
  if (typeof value === 'boolean') {
    valueText = value ? 'T' : 'F';
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number in header card');
    valueText = String(value); // integers stay integers, floats keep decimals
  } else if (typeof value === 'string') {
    valueText = "'" + value.replace(/'/g, "''") + "'";
  } else if (value === undefined || value === null) {
    valueText = ''; // no-value card (COMMENT, HISTORY, END, ...)
  } else {
    throw new Error('unsupported card value type: ' + typeof value);
  }

  let text = keyword.padEnd(8, ' ');
  if (valueText !== '' || value !== undefined) {
    text += '= ' + valueText;
  }
  if (comment !== undefined) {
    text += ' / ' + comment;
  }
  if (text.length > CARD_LEN) throw new Error('card too long: ' + JSON.stringify(text));
  return text.padEnd(CARD_LEN, ' ');
}

/**
 * Assemble a header from card strings, always terminated by an END card,
 * padded with spaces to a multiple of 2880 bytes. An END card passed in
 * `cards` is not duplicated.
 */
export function buildHeader(cards) {
  const last = cards[cards.length - 1] ?? '';
  const hasEnd = last.slice(0, 8).trim() === 'END';
  const text = [...cards, ...(hasEnd ? [] : ['END'.padEnd(CARD_LEN, ' ')])].join('');
  return Buffer.from(text.padEnd(Math.ceil(text.length / BLOCK) * BLOCK, ' '), 'ascii');
}

/**
 * Pad a Buffer with a fill byte up to a multiple of 2880 bytes.
 * Default fill is 0 (data); pass 0x20 for headers.
 */
export function padTo2880(bytes, fill = 0) {
  const src = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const target = Math.ceil(src.length / BLOCK) * BLOCK;
  const out = Buffer.alloc(target, fill);
  src.copy(out, 0);
  return out;
}

// ---- data helpers ----------------------------------------------------------

function int16Data(values) {
  const buf = Buffer.alloc(values.length * 2);
  const view = new DataView(buf.buffer);
  values.forEach((v, i) => view.setInt16(i * 2, v, false)); // big-endian
  return buf;
}

function float32Data(values) {
  const buf = Buffer.alloc(values.length * 4);
  const view = new DataView(buf.buffer);
  values.forEach((v, i) => view.setFloat32(i * 4, v, false)); // big-endian; NaN -> NaN bits
  return buf;
}

// ---- HDU assembly ----------------------------------------------------------

function buildHdu(headerCards, data) {
  const header = buildHeader(headerCards);
  return data ? Buffer.concat([header, padTo2880(data, 0)]) : header;
}

function writeFixture(name, buffer) {
  if (buffer.length % BLOCK !== 0) {
    throw new Error(name + ': size ' + buffer.length + ' is not a multiple of ' + BLOCK);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const path = join(OUT_DIR, name);
  writeFileSync(path, buffer);
  console.log(name + '  ' + buffer.length + ' bytes');
}

// ---- fixtures --------------------------------------------------------------

function buildInt16Scaled() {
  const header = [
    card('SIMPLE', true, 'conforms to FITS standard'),
    card('BITPIX', 16, 'signed 16-bit integers'),
    card('NAXIS', 2),
    card('NAXIS1', 4),
    card('NAXIS2', 3),
    card('BSCALE', 2.0),
    card('BZERO', 10.0),
    card('BLANK', -32768, 'raw value of blank pixels'),
    card('END'),
  ];
  // row by row; last raw value is the blank pixel
  return buildHdu(header, int16Data([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, -32768]));
}

function buildFloat32() {
  const header = [
    card('SIMPLE', true),
    card('BITPIX', -32, 'IEEE single precision'),
    card('NAXIS', 2),
    card('NAXIS1', 2),
    card('NAXIS2', 2),
    card('END'),
  ];
  return buildHdu(header, float32Data([1.5, NaN, -2.0, 4.25]));
}

function buildUint16() {
  const header = [
    card('SIMPLE', true),
    card('BITPIX', 16, 'signed 16-bit integers'),
    card('NAXIS', 2),
    card('NAXIS1', 2),
    card('NAXIS2', 1),
    card('BSCALE', 1),
    card('BZERO', 32768, 'unsigned 16-bit convention'),
    card('END'),
  ];
  // physical values 0 and 65535
  return buildHdu(header, int16Data([-32768, 32767]));
}

function buildWithExtension() {
  const primary = [
    card('SIMPLE', true),
    card('BITPIX', 8),
    card('NAXIS', 0),
    card('EXTEND', true, 'may contain extensions'),
    card('END'),
  ];
  const image = [
    card('XTENSION', 'IMAGE   '),
    card('BITPIX', 8),
    card('NAXIS', 2),
    card('NAXIS1', 3),
    card('NAXIS2', 2),
    card('PCOUNT', 0),
    card('GCOUNT', 1),
    card('END'),
  ];
  return Buffer.concat([
    buildHdu(primary),
    buildHdu(image, Uint8Array.from([1, 2, 3, 4, 5, 6])),
  ]);
}

// ---- main ------------------------------------------------------------------

mkdirSync(OUT_DIR, { recursive: true });
writeFixture('int16-scaled.fits', buildInt16Scaled());
writeFixture('float32.fits', buildFloat32());
writeFixture('uint16.fits', buildUint16());
writeFixture('with-extension.fits', buildWithExtension());
