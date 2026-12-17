# Phase 1A: FITS basic read

Goal: read FITS headers, list HDUs and read image pixels lazily with `File.slice()`. Pure functions first, UI later. Do not use a FITS library in this phase.

## FITS facts (use these, do not guess)

- A FITS file is a sequence of HDUs. Each HDU = header + optional data.
- Everything is in blocks of **2880 bytes**.
- A header is a series of **80-character ASCII cards**, 36 per block. It ends with a card whose keyword is `END`. The header is padded with spaces to fill the last 2880-byte block.
- Data follows the header and is padded with zero bytes to a multiple of 2880 bytes.
- First HDU (primary) starts with `SIMPLE  =                    T`. Extension HDUs start with `XTENSION= 'IMAGE   '` (or `'BINTABLE'`, `'TABLE   '`).

## Card format

- Columns 1-8 (index 0-7): keyword, left-justified, padded with spaces.
- If columns 9-10 (index 8-9) are `"= "`, the card has a value. Otherwise it has no value (`COMMENT`, `HISTORY`, blank keyword, `END`).
- Value then optional comment, separated by `/` (a `/` inside a quoted string is not a separator).
- Value types:
  - Logical: `T` or `F`
  - Integer: `-32`, `100`
  - Float: `1.5`, `-1.0E-3`, and Fortran style `1.5D3` (treat `D` as `E`)
  - String: in single quotes, a doubled quote `''` means one quote, trailing spaces are not significant
- Keywords are case-sensitive and upper case.
- Long strings using `CONTINUE` cards: ignore for now (keep them as plain cards).

## Image data

- `BITPIX`: `8` uint8, `16` int16, `32` int32, `64` int64, `-32` float32, `-64` float64.
- Data is **big-endian**. Read with `DataView` (`getInt16(offset, false)` and so on), not typed-array views directly (they use the machine's byte order).
- `NAXIS` = number of axes. `NAXIS1` is the **fastest varying axis** (x, the width). `NAXIS2` is height, `NAXIS3` is depth.
- Pixel at (x, y) is at index `y * NAXIS1 + x`. FITS row 0 is the **bottom** row; flipping for display happens in the viewer, not in the reader.
- Physical value = `BZERO + BSCALE * raw` (defaults: BSCALE 1, BZERO 0).
- `BLANK` gives the raw integer value meaning "no data". It applies only to integer BITPIX. For float data, NaN means no data.
- Unsigned 16-bit convention: `BITPIX = 16`, `BZERO = 32768`, `BSCALE = 1`.
- int64 (`BITPIX 64`): not supported yet. Return a clear "unsupported" error.

## Data size of an HDU (to find the next HDU)

`dataBytes = (abs(BITPIX) / 8) * GCOUNT * (PCOUNT + product of NAXISn)`

- `GCOUNT` defaults to 1 and `PCOUNT` to 0 if missing.
- If `NAXIS` is 0, the data size is 0.
- Round up to a multiple of 2880 for the padded size.
- Next HDU header starts at: `headerStart + headerBytes + paddedDataBytes`.

## Reading rules

- Never read the whole file. Read the header 2880 bytes at a time with `file.slice(start, start + 2880).arrayBuffer()` until an `END` card appears.
- Reading pixels: compute the byte offset, `slice` only the bytes needed.

## Planned files (one micro-task each)

1. `scripts/makeFixtures.mjs`: writes tiny test files to `tests/fixtures/`
2. `src/parsers/fitsHeader.ts`: card and header parsing
3. `src/parsers/fitsHdus.ts`: scans a `File` and lists HDUs (offsets and sizes)
4. `src/parsers/fitsPixels.ts`: reads a region of an image HDU with scaling and BLANK handling
5. Wire into `fitsParser.ts` and the worker, then show in the sidebar and metadata pane
6. Draw a grayscale image
