/**
 * DOM-free RFC-4180 CSV serialization. Text values (including 19-digit integer
 * strings) are never converted through Number; missing/non-finite values are
 * emitted as empty fields.
 */

export const CSV_RECORD_SEPARATOR = "\r\n";

function fieldText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "string") return value;
  return String(value);
}

/** Escape one CSV field: quote commas, quotes, CR/LF and double internal quotes. */
export function escapeCsvField(value: unknown): string {
  const text = fieldText(value);
  if (!/[",\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

function serializeRecord(values: readonly unknown[]): string {
  return values.map(escapeCsvField).join(",");
}

/**
 * Serialize an optional header record followed by data rows, each record
 * ending in CRLF. Empty headers + empty rows produce an empty string.
 * For chunked export, concatenate `serializeCsvRows(headers, [])` with
 * `serializeCsvRows([], chunk)` parts.
 */
export function serializeCsvRows(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const records: string[] = [];
  if (headers.length > 0) records.push(serializeRecord(headers));
  for (const row of rows) records.push(serializeRecord(row));
  return records.length === 0 ? "" : `${records.join(CSV_RECORD_SEPARATOR)}${CSV_RECORD_SEPARATOR}`;
}
