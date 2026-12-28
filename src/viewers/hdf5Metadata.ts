/**
 * Metadata pane for HDF5 / NetCDF files: file identity, selected dataset
 * shape/dtype/fill/notes, and collapsible attribute sections for the root,
 * groups, and the selected dataset.
 */
import type { FormatInfo } from "../core/workerManager";
import {
  findHierarchyDataset, type HierarchyAttribute, type HierarchyNode, type HierarchySummary,
} from "../parsers/hdf5Types";
import { addMetaRow, el, formatSize } from "./tabularMetadata";

function groupNodesWithAttrs(node: HierarchyNode, out: HierarchyNode[]): void {
  if (node.dataset === undefined && node.attributes.length > 0) out.push(node);
  for (const child of node.children ?? []) {
    if (child.dataset === undefined) groupNodesWithAttrs(child, out);
  }
}

function appendAttributeDetails(
  extras: HTMLElement, title: string, attributes: readonly HierarchyAttribute[],
): void {
  const details = el("details", "ecsv-details");
  details.appendChild(el("summary", "ecsv-details-title", title));
  const body = el("div", "ecsv-meta-list");
  for (const attribute of attributes) addMetaRow(body, attribute.name, attribute.value);
  details.appendChild(body);
  extras.appendChild(details);
}

function shapeLabel(shape: readonly number[]): string {
  return shape.length === 0 ? "scalar" : `[${shape.join(", ")}]`;
}

/** Render hierarchy summary and selected dataset metadata into the cards host. */
export function renderHierarchyMetadata(
  container: HTMLElement,
  info: FormatInfo,
  summary: HierarchySummary,
  selectedIndex: number | null = null,
): void {
  container.replaceChildren();
  addMetaRow(container, "File name", info.fileName);
  addMetaRow(container, "Size", formatSize(info.fileSize));
  addMetaRow(container, "Format", summary.format);
  addMetaRow(container, "Groups", summary.groupCount.toLocaleString());
  addMetaRow(container, "Datasets", summary.datasetCount.toLocaleString());

  const node = selectedIndex === null ? null : findHierarchyDataset(summary, selectedIndex);
  const dataset = node?.dataset ?? null;
  if (dataset !== null) {
    addMetaRow(container, "Selected path", dataset.path);
    addMetaRow(container, "Shape", shapeLabel(dataset.shape));
    addMetaRow(container, "Dtype", dataset.dtype);
    if (dataset.fillValue !== undefined) {
      addMetaRow(container, "Fill value", String(dataset.fillValue));
    }
    if (dataset.scalarValue !== undefined) {
      addMetaRow(container, "Scalar value", dataset.scalarValue);
    }
    if (dataset.note !== undefined) addMetaRow(container, "Note", dataset.note);
    if (dataset.reason !== undefined) addMetaRow(container, "Note", dataset.reason);
  }
  addMetaRow(container, "Reason", info.reason);

  const extras = el("div", "ecsv-extras");
  if (summary.dimensions !== undefined && summary.dimensions.length > 0) {
    const details = el("details", "ecsv-details");
    details.appendChild(el("summary", "ecsv-details-title", `Dimensions (${summary.dimensions.length})`));
    const body = el("div", "ecsv-meta-list");
    for (const dimension of summary.dimensions) {
      addMetaRow(body, dimension.name, dimension.size.toLocaleString());
    }
    details.appendChild(body);
    extras.appendChild(details);
  }
  const groups: HierarchyNode[] = [];
  groupNodesWithAttrs(summary.root, groups);
  for (const group of groups) {
    const label = group.path === "/" ? "File" : `Group ${group.path}`;
    appendAttributeDetails(extras, `${label} Attributes (${group.attributes.length})`, group.attributes);
  }
  if (dataset !== null && dataset.attributes.length > 0) {
    appendAttributeDetails(
      extras, `Dataset Attributes (${dataset.attributes.length})`, dataset.attributes,
    );
  }
  if (extras.childElementCount > 0) container.appendChild(extras);
}
