import type { FormatInfo } from "../core/workerManager";
import type { HduSummary } from "../parsers/fitsParser";
import { explainFitsKeyword } from "../utils/fitsGlossary";
import { addMetaRow, formatSize } from "./tabularMetadata";

export { renderCsvSummary, renderParquetSummary, renderEcsvSummary, renderVotableSummary } from "./tabularMetadata";

const GLOSSARY_HINT =
  "Hover or click a FITS keyword for a plain-language explanation";

/** File-level info block: name, size, format, detection reason. */
export function renderFileInfo(
  container: HTMLElement,
  info: FormatInfo,
): void {
  container.textContent = "";
  // csv/votable/geotiff/hierarchy panes render their own summary incl. these rows.
  if (info.csv || info.votable || info.geotiff || info.hierarchy) return;
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", info.format);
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