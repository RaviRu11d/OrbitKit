/**
 * Metadata renderers for tabular payloads (CSV, ECSV, Parquet, VOTable).
 * Extracted from metadataPanel.ts so the VOTable viewer can reuse the same
 * file-summary helpers without pulling in the FITS card table.
 */
import type { FormatInfo } from "../core/workerManager";
import type { CsvMetadata } from "../parsers/csvParser";
import type { EcsvSummary } from "../parsers/ecsvParser";
import type { ParquetSummary } from "../parsers/parquetParser";
import type { VotableSummary, VotableTableSummary } from "../parsers/votableParser";

/** Small DOM helper: one element with a tag, class, and optional text. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function addMetaRow(container: HTMLElement, label: string, value: string): void {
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

export function formatSize(bytes: number): string {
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

function renderFileIdentity(
  body: HTMLElement,
  info: FormatInfo,
  formatLabel: string,
): void {
  addMetaRow(body, "File name", info.fileName);
  addMetaRow(body, "Size", formatSize(info.fileSize));
  addMetaRow(body, "Format", formatLabel);
}

function isEcsvSummary(metadata: CsvMetadata): metadata is CsvMetadata & EcsvSummary {
  return "ecsvVersion" in metadata;
}

function isParquetSummary(metadata: CsvMetadata): metadata is ParquetSummary {
  return "parquetVersion" in metadata;
}

/** Renders the Parquet file summary in the Metadata pane. */
export function renderParquetSummary(
  container: HTMLElement,
  info: FormatInfo,
  metadata: ParquetSummary,
): void {
  container.textContent = "";
  renderFileIdentity(container, info, `Parquet ${metadata.parquetVersion}`);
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
      if (column.compression !== "") item.appendChild(el("div", "ecsv-column-desc", `Compression: ${column.compression}`));
      list.appendChild(item);
    }
    details.appendChild(list);
    extras.appendChild(details);
  }
  if (extras.childElementCount > 0) container.appendChild(extras);
}

/** Renders the ECSV file summary in the Metadata pane. */
export function renderEcsvSummary(
  container: HTMLElement,
  info: FormatInfo,
  metadata: CsvMetadata & EcsvSummary,
): void {
  container.textContent = "";
  renderFileIdentity(container, info, `ECSV ${metadata.ecsvVersion}`);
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

/** Unified summary block for a parsed CSV/TSV/ECSV/Parquet table. */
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
  renderFileIdentity(container, info, info.format);
  addMetaRow(container, "Delimiter", metadata.delimiter === "\t" ? "Tab" : "Comma");
  addMetaRow(container, "Rows", metadata.rowCount.toLocaleString());
  addMetaRow(container, "Columns", String(metadata.columnCount));
  if (metadata.commentLines > 0) {
    addMetaRow(container, "Comment lines", String(metadata.commentLines));
  }
  addMetaRow(container, "Reason", info.reason);
}

function votableType(datatype: string, arraysize: string): string {
  return arraysize === "" ? datatype : `${datatype}[${arraysize}]`;
}

function votableTableLabel(table: VotableTableSummary, count: number): string {
  const name = table.name || table.id || `Table ${table.index + 1}`;
  return `${name} · Table ${table.index + 1} of ${count}`;
}

function appendDetails(
  extras: HTMLElement, title: string, listClass: string, build: (list: HTMLElement) => void,
): void {
  const details = el("details", "ecsv-details");
  details.appendChild(el("summary", "ecsv-details-title", title));
  const list = el("div", listClass);
  build(list);
  details.appendChild(list);
  extras.appendChild(details);
}

function appendVotableMeta(extras: HTMLElement, table: VotableTableSummary): void {
  const hasInfo = table.infos.length > 0 || table.description !== "" ||
    table.resource !== "" || table.resourceDescription !== "";
  if (hasInfo) {
    const count = table.infos.length;
    appendDetails(extras, count > 0 ? `Table Info (${count})` : "Table Info", "ecsv-meta-list", (list) => {
      if (table.resource !== "") addMetaRow(list, "Resource", table.resource);
      if (table.resourceDescription !== "") addMetaRow(list, "Resource description", table.resourceDescription);
      if (table.description !== "") addMetaRow(list, "Description", table.description);
      for (const info of table.infos) {
        const notes = [info.value];
        if (info.unit !== "") notes.push(`unit=${info.unit}`);
        if (info.ucd !== "") notes.push(`UCD=${info.ucd}`);
        if (info.utype !== "") notes.push(`utype=${info.utype}`);
        if (info.xtype !== "") notes.push(`xtype=${info.xtype}`);
        addMetaRow(list, info.name || info.id || "INFO", notes.join(" · "));
      }
    });
  }
  if (table.params.length > 0) {
    appendDetails(extras, `Params (${table.params.length})`, "ecsv-meta-list", (list) => {
      for (const param of table.params) {
        const label = `${param.name || param.id || "PARAM"} (${votableType(param.datatype, param.arraysize)})`;
        const notes = [param.value];
        if (param.unit !== "") notes.push(`unit=${param.unit}`);
        if (param.ucd !== "") notes.push(`UCD=${param.ucd}`);
        if (param.utype !== "") notes.push(`utype=${param.utype}`);
        addMetaRow(list, label, notes.filter((part) => part !== "").join(" · "));
        if (param.description !== "") addMetaRow(list, "Description", param.description);
      }
    });
  }
  if (table.coosys.length > 0) {
    appendDetails(extras, `COOSYS (${table.coosys.length})`, "ecsv-meta-list", (list) => {
      for (const coosys of table.coosys) {
        const notes: string[] = [];
        if (coosys.system !== "") notes.push(`system=${coosys.system}`);
        if (coosys.equinox !== "") notes.push(`equinox=${coosys.equinox}`);
        if (coosys.epoch !== "") notes.push(`epoch=${coosys.epoch}`);
        if (coosys.text !== "") notes.push(coosys.text);
        addMetaRow(list, coosys.id || coosys.system || "COOSYS", notes.join(" · "));
      }
    });
  }
  if (table.fields.length > 0) {
    appendDetails(extras, `Field Schema (${table.fields.length})`, "ecsv-schema-list", (list) => {
      for (const field of table.fields) {
        const item = el("li", "ecsv-column");
        const head = el("div", "ecsv-column-head");
        head.append(
          el("span", "ecsv-column-name", field.name),
          el("span", "ecsv-column-type", votableType(field.datatype, field.arraysize)),
        );
        item.appendChild(head);
        if (field.unit !== "") item.appendChild(el("div", "ecsv-column-unit", `Unit: ${field.unit}`));
        if (field.ucd !== "") item.appendChild(el("div", "ecsv-column-desc", `UCD: ${field.ucd}`));
        if (field.utype !== "") item.appendChild(el("div", "ecsv-column-desc", `utype: ${field.utype}`));
        if (field.description !== "") item.appendChild(el("div", "ecsv-column-desc", field.description));
        list.appendChild(item);
      }
    });
  }
}

/** Renders one active VOTable table's file summary, metadata, and field schema. */
export function renderVotableSummary(
  body: HTMLElement, info: FormatInfo & { votable: VotableSummary }, tableIndex = 0,
): void {
  body.textContent = "";
  const summary = info.votable;
  const tables = summary.tables;
  const table = tables[tableIndex] ?? tables[0];
  renderFileIdentity(body, info, `VOTable ${summary.version}`);
  addMetaRow(body, "Tables", String(tables.length));
  addMetaRow(body, "Active table", table === undefined ? "—" : votableTableLabel(table, tables.length));
  addMetaRow(body, "Encoding", table?.encoding ?? "NONE");
  addMetaRow(body, "Rows", (table?.rowCount ?? 0).toLocaleString());
  addMetaRow(body, "Columns", String(table?.columnCount ?? 0));
  addMetaRow(body, "Reason", info.reason);
  if (table === undefined) return;
  const extras = el("div", "ecsv-extras");
  appendVotableMeta(extras, table);
  if (extras.childElementCount > 0) body.appendChild(extras);
}
