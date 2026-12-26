import type { FormatInfo } from "../core/workerManager";
import type { CsvMetadata } from "../parsers/csvParser";
import type { EcsvSummary } from "../parsers/ecsvParser";
import type { ParquetSummary } from "../parsers/parquetParser";
import type { HduSummary } from "../parsers/fitsParser";
import { explainFitsKeyword } from "../utils/fitsGlossary";

const GLOSSARY_HINT =
  "Hover or click a FITS keyword for a plain-language explanation";

function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = unit === 0 ? String(value) : value.toFixed(1);
  return `${text} ${units[unit]}`;
}

function addMetaRow(
  container: HTMLElement,
  label: string,
  value: string,
): void {
  const row = document.createElement("div");
  row.className = "meta-row";
  const key = document.createElement("span");
  key.className = "meta-key";
  key.textContent = label;
  const val = document.createElement("span");
  val.className = "meta-value";
  val.textContent = value;
  row.append(key, val);
  container.appendChild(row);
}

/** File-level info block: name, size, format, detection reason. */
export function renderFileInfo(
  container: HTMLElement,
  info: FormatInfo,
): void {
  container.textContent = "";
  if (info.csv) return;
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", info.format);
  addMetaRow(container, "Reason", info.reason);
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isEcsvSummary(metadata: CsvMetadata): metadata is CsvMetadata & EcsvSummary {
  return "ecsvVersion" in metadata;
}

function isParquetSummary(metadata: CsvMetadata): metadata is ParquetSummary {
  return "parquetVersion" in metadata;
}

function renderParquetSummary(
  container: HTMLElement,
  info: FormatInfo,
  metadata: ParquetSummary,
): void {
  container.textContent = "";
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", `Parquet ${metadata.parquetVersion}`);
  addMetaRow(container, "Rows", metadata.rowCount.toLocaleString());
  addMetaRow(container, "Columns", String(metadata.columnCount));
  addMetaRow(container, "Row Groups", String(metadata.rowGroupCount));
  if (metadata.codecs.length > 0) addMetaRow(container, "Compression", metadata.codecs.join(", "));
  if (metadata.createdBy !== "") addMetaRow(container, "Created By", metadata.createdBy);
  addMetaRow(container, "Reason", info.reason);

  const extras = el("div", "ecsv-extras");
  if (metadata.keyValueMeta.length > 0) {
    const details = el("details", "ecsv-details");
    details.appendChild(
      el("summary", "ecsv-details-title", `Key-Value Metadata (${metadata.keyValueMeta.length})`),
    );
    const body = el("div", "ecsv-meta-list");
    for (const entry of metadata.keyValueMeta) addMetaRow(body, entry.key, entry.value);
    details.appendChild(body);
    extras.appendChild(details);
  }
  if (metadata.columnSpecs.length > 0) {
    const details = el("details", "ecsv-details");
    details.appendChild(
      el("summary", "ecsv-details-title", `Column Schema (${metadata.columnSpecs.length})`),
    );
    const list = el("ul", "ecsv-schema-list");
    for (const column of metadata.columnSpecs) {
      const item = el("li", "ecsv-column");
      const head = el("div", "ecsv-column-head");
      head.append(
        el("span", "ecsv-column-name", column.name),
        el("span", "ecsv-column-type", column.type),
      );
      item.appendChild(head);
      item.appendChild(el("div", "ecsv-column-unit", column.nullable ? "Nullable" : "Required"));
      if (column.compression !== "") {
        item.appendChild(el("div", "ecsv-column-desc", `Compression: ${column.compression}`));
      }
      list.appendChild(item);
    }
    details.appendChild(list);
    extras.appendChild(details);
  }
  if (extras.childElementCount > 0) container.appendChild(extras);
}

function renderEcsvSummary(
  container: HTMLElement,
  info: FormatInfo,
  metadata: CsvMetadata & EcsvSummary,
): void {
  container.textContent = "";
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", `ECSV ${metadata.ecsvVersion}`);
  addMetaRow(container, "Delimiter", metadata.delimiter === "," ? "Comma (,)" : "Space");
  addMetaRow(container, "Rows", metadata.rowCount.toLocaleString());
  addMetaRow(container, "Columns", String(metadata.columnCount));
  if (metadata.schema !== "") addMetaRow(container, "Schema", metadata.schema);
  addMetaRow(container, "Reason", info.reason);

  const extras = el("div", "ecsv-extras");
  if (metadata.tableMeta.length > 0) {
    const details = el("details", "ecsv-details");
    details.appendChild(
      el("summary", "ecsv-details-title", `Table Metadata (${metadata.tableMeta.length})`),
    );
    const body = el("div", "ecsv-meta-list");
    for (const entry of metadata.tableMeta) addMetaRow(body, entry.key, entry.value);
    details.appendChild(body);
    extras.appendChild(details);
  }
  if (metadata.columnSpecs.length > 0) {
    const details = el("details", "ecsv-details");
    details.appendChild(
      el("summary", "ecsv-details-title", `Column Schema (${metadata.columnSpecs.length})`),
    );
    const list = el("ul", "ecsv-schema-list");
    for (const column of metadata.columnSpecs) {
      const item = el("li", "ecsv-column");
      const head = el("div", "ecsv-column-head");
      head.append(
        el("span", "ecsv-column-name", column.name),
        el("span", "ecsv-column-type", column.datatype),
      );
      item.appendChild(head);
      if (column.unit !== "") item.appendChild(el("div", "ecsv-column-unit", `Unit: ${column.unit}`));
      if (column.description !== "") item.appendChild(el("div", "ecsv-column-desc", column.description));
      list.appendChild(item);
    }
    details.appendChild(list);
    extras.appendChild(details);
  }
  if (extras.childElementCount > 0) container.appendChild(extras);
}

/** Unified summary block for a parsed CSV/TSV/ECSV table in the Metadata pane. */
export function renderCsvSummary(
  container: HTMLElement,
  info: FormatInfo,
  metadata: CsvMetadata,
): void {
  if (isEcsvSummary(metadata)) {
    renderEcsvSummary(container, info, metadata);
    return;
  }
  if (isParquetSummary(metadata)) {
    renderParquetSummary(container, info, metadata);
    return;
  }
  container.textContent = "";
  const delimiter = metadata.delimiter === "\t" ? "Tab" : "Comma";
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", info.format);
  addMetaRow(container, "Delimiter", delimiter);
  addMetaRow(container, "Rows", metadata.rowCount.toLocaleString());
  addMetaRow(container, "Columns", String(metadata.columnCount));
  if (metadata.commentLines > 0) {
    addMetaRow(container, "Comment lines", String(metadata.commentLines));
  }
  addMetaRow(container, "Reason", info.reason);
}

interface CardRow {
  element: HTMLTableRowElement;
  keyword: string;
  value: string;
}

/**
 * Renders the selected HDU's header cards as a Keyword/Value/Comment table
 * with a filter input and glossary readout above it. The table is built once
 * per HDU; filtering only toggles a "hidden" class on rows, never rebuilds
 * the DOM. Recognized keywords are focusable and explain themselves in the
 * readout on hover, click, or keyboard focus.
 */
export function renderCards(container: HTMLElement, hdu: HduSummary): void {
  container.textContent = "";

  const filter = document.createElement("input");
  filter.type = "search";
  filter.className = "card-filter";
  filter.placeholder = "Filter by keyword or value";
  filter.setAttribute("aria-label", "Filter header cards");

  const glossary = document.createElement("p");
  glossary.className = "kw-glossary";
  glossary.setAttribute("aria-live", "polite");
  glossary.textContent = GLOSSARY_HINT;

  const table = document.createElement("table");
  table.className = "card-table";

  const tableScroll = document.createElement("div");
  tableScroll.className = "card-table-scroll";

  const headRow = document.createElement("tr");
  for (const label of ["Keyword", "Value", "Comment"]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    headRow.appendChild(th);
  }
  const thead = document.createElement("thead");
  thead.appendChild(headRow);

  const tbody = document.createElement("tbody");
  const rows: CardRow[] = [];
  for (const card of hdu.cards) {
    const tr = document.createElement("tr");
    const explanation = explainFitsKeyword(card.key);
    const keywordSpan = document.createElement("span");
    keywordSpan.textContent = card.key;
    if (explanation !== null) {
      keywordSpan.className = "kw-known";
    }
    const keywordCell = document.createElement("td");
    keywordCell.appendChild(keywordSpan);
    if (explanation !== null) {
      tr.tabIndex = 0;
      tr.title = explanation;
      const show = (): void => {
        glossary.textContent =
          `${card.key.trim().toUpperCase()} — ${explanation}`;
      };
      tr.addEventListener("mouseenter", show);
      tr.addEventListener("focus", show);
      tr.addEventListener("click", show);
    }
    tr.appendChild(keywordCell);
    const valueCell = document.createElement("td");
    valueCell.textContent = card.value;
    const commentCell = document.createElement("td");
    commentCell.textContent = card.comment;
    tr.append(valueCell, commentCell);
    tbody.appendChild(tr);
    rows.push({ element: tr, keyword: card.key, value: card.value });
  }
  table.append(thead, tbody);
  tableScroll.appendChild(table);

  filter.addEventListener("input", () => {
    const query = filter.value.trim().toLowerCase();
    for (const row of rows) {
      const visible =
        query === "" ||
        row.keyword.toLowerCase().includes(query) ||
        row.value.toLowerCase().includes(query);
      row.element.classList.toggle("hidden", !visible);
    }
  });

  container.append(filter, glossary, tableScroll);
}