/**
 * Native gzip decompression for gzipped FITS files (`.fits.gz`).
 *
 * Uses Web Streams (`DecompressionStream`) so no dependencies are needed and
 * the module stays DOM-free (Blob and streams work in browsers and Node).
 */

/** True when bytes start with the gzip magic 0x1f 0x8b. */
export function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Cap on decompressed output to avoid unbounded memory use (512 MiB). */
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 512 * 1024 * 1024;

const FITS_SIGNATURE = "SIMPLE  =";
const SIZE_LIMIT_PREFIX = "Gzip file exceeds";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface DecompressedGzip {
  blob: Blob;
  uncompressedBytes: number;
}

/**
 * Decompress a gzip Blob into a new Blob. Throws a plain-language Error when
 * DecompressionStream is unavailable, the output exceeds maxBytes, or the
 * gzip stream is corrupt/truncated.
 */
export async function decompressGzipBlob(
  file: Blob,
  maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Promise<DecompressedGzip> {
  if (typeof globalThis.DecompressionStream !== "function") {
    throw new Error(
      "This browser cannot decompress gzip files: DecompressionStream is unavailable.",
    );
  }
  const reader = file
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `${SIZE_LIMIT_PREFIX} the ${maxBytes}-byte decompressed size limit.`,
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    const message = errorText(err);
    if (message.startsWith(SIZE_LIMIT_PREFIX)) throw err;
    throw new Error(`Failed to decompress gzip file: ${message}`);
  }
  return { blob: new Blob(chunks as BlobPart[]), uncompressedBytes: total };
}

/** True when the blob opens with the ASCII FITS "SIMPLE  =" card prefix. */
export async function verifyFitsSignature(blob: Blob): Promise<boolean> {
  const bytes = new Uint8Array(
    await blob.slice(0, FITS_SIGNATURE.length).arrayBuffer(),
  );
  if (bytes.length < FITS_SIGNATURE.length) return false;
  for (let i = 0; i < FITS_SIGNATURE.length; i++) {
    if (bytes[i] !== FITS_SIGNATURE.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Decompress a gzipped FITS blob and verify its inner header signature.
 * Throws a plain-language error when the gzip is invalid or not FITS.
 */
export async function decompressGzipFits(
  file: Blob,
  maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Promise<DecompressedGzip> {
  const unpacked = await decompressGzipBlob(file, maxBytes);
  if (!(await verifyFitsSignature(unpacked.blob))) {
    throw new Error(
      "Gzipped file does not contain a valid FITS header (missing SIMPLE =).",
    );
  }
  return unpacked;
}
