import type { HduSummary } from "../parsers/fitsParser";

/** Short badge label; tile-compressed images show COMPRESSED. */
function kindLabel(hdu: HduSummary): string {
  return hdu.kind === "COMPRESSED_IMAGE" ? "COMPRESSED" : hdu.kind;
}

/** True for the two table kinds, which describe rows and columns. */
function isTable(hdu: HduSummary): boolean {
  return hdu.kind === "BINTABLE" || hdu.kind === "TABLE";
}

/** Column count from the TFIELDS card, or null when absent/unparsable. */
function columnCount(hdu: HduSummary): number | null {
  const card = hdu.cards.find((entry) => entry.key === "TFIELDS");
  if (card === undefined) {
    return null;
  }
  const columns = Number.parseInt(card.value, 10);
  return Number.isFinite(columns) ? columns : null;
}

/**
 * "1639 rows x 20 columns" for table HDUs: rows come from NAXIS2
 * (axes[1]) and columns from the TFIELDS card. Without TFIELDS only the
 * rows are shown. Null for non-table HDUs.
 */
function tableDimensions(hdu: HduSummary): string | null {
  if (!isTable(hdu)) {
    return null;
  }
  const rows = hdu.axes[1];
  if (rows === undefined) {
    return null;
  }
  const columns = columnCount(hdu);
  return columns === null
    ? `${rows} rows`
    : `${rows} rows x ${columns} columns`;
}

/**
 * Renders the FITS HDU list into the left pane as one clickable row per
 * HDU. Rows are real <button> elements so keyboard navigation works.
 * The whole list is re-rendered on selection change (lists are small).
 */
export function renderHduList(
  container: HTMLElement,
  hdus: HduSummary[],
  selected: number,
  onSelect: (index: number) => void,
): void {
  container.textContent = "";
  for (const hdu of hdus) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "hdu-row";
    if (hdu.index === selected) row.classList.add("selected");

    const name = document.createElement("span");
    name.className = "hdu-name";
    name.textContent = hdu.name;

    const kind = document.createElement("span");
    kind.className = "hdu-kind";
    kind.textContent = kindLabel(hdu);

    const size = document.createElement("span");
    size.className = "hdu-size";
    const dimensions = tableDimensions(hdu);
    size.textContent =
      dimensions ??
      (hdu.axes.length === 0 ? "no data" : hdu.axes.join(" x "));

    const meta = document.createElement("span");
    meta.className = "hdu-meta";
    meta.append(kind, size);

    row.append(name, meta);
    row.addEventListener("click", () => onSelect(hdu.index));
    container.appendChild(row);
  }
}

/** Renders the selected HDU's one-line summary into the center pane. */
export function renderHduSummary(
  container: HTMLElement,
  hdu: HduSummary,
): void {
  container.textContent = "";
  const dimensions = tableDimensions(hdu);
  let text: string;
  if (dimensions !== null) {
    text = `${hdu.kind} ${dimensions}. Table viewer arrives in a later phase.`;
  } else if (hdu.axes.length === 0) {
    text = "No data in this HDU";
  } else {
    const parts = [kindLabel(hdu), hdu.axes.join(" x ")];
    if (hdu.bitpix !== null) parts.push(String(hdu.bitpix));
    text = parts.filter((part) => part !== "").join(" ");
  }
  const p = document.createElement("p");
  p.className = "hdu-summary";
  p.textContent = text;
  container.appendChild(p);
}