/**
 * Austere sample picker for instrument cards with more than one bundled
 * sample. Strict CSP: createElement + textContent only; one dialog at a time.
 */
import type { SampleSpec, ToolSpec } from "../core/toolRegistry";
import { formatByteSize } from "../utils/diagnosticsReport";
import { make } from "./toolLaunchView";

export interface SamplePickerOptions {
  tool: ToolSpec;
  title: string;
  onSelect(sample: SampleSpec): void;
}

export interface SamplePickerHandle {
  close(): void;
}

let activePicker: SamplePickerHandle | null = null;

export function openSamplePicker(options: SamplePickerOptions): SamplePickerHandle {
  activePicker?.close();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const formatLabel = options.tool.formats[0] ?? "FILE";

  const root = make("div", "modal-backdrop sample-picker-backdrop");
  const dialog = make("div", "modal-dialog sample-picker-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "sample-picker-title");
  dialog.tabIndex = -1;

  const header = make("div", "modal-header");
  const title = make("h2", "modal-title", options.title);
  title.id = "sample-picker-title";
  const closeButton = make("button", "modal-close", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close sample picker");
  header.append(title, closeButton);

  const list = make("ul", "sample-picker-list");
  list.setAttribute("aria-label", "Available samples");
  let firstRow: HTMLButtonElement | null = null;
  for (const sample of options.tool.samples) {
    const item = make("li", "sample-picker-item");
    const row = make("button", "sample-picker-row");
    row.type = "button";
    const main = make("span", "sample-picker-main");
    const label = make("span", "sample-picker-label", sample.label);
    const file = make("span", "sample-picker-file", sample.fileName);
    const tag = make("span", "sample-picker-tag",
      `${formatLabel} · ${formatByteSize(sample.sizeBytes)}`);
    main.append(label, file);
    row.append(main, tag);
    row.addEventListener("click", () => {
      close();
      options.onSelect(sample);
    });
    item.appendChild(row);
    list.appendChild(item);
    if (firstRow === null) firstRow = row;
  }

  const body = make("div", "modal-body sample-picker-body");
  body.appendChild(list);
  dialog.append(header, body);
  root.appendChild(dialog);
  document.body.appendChild(root);

  let closed = false;
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    close();
  };
  function close(): void {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeydown);
    root.remove();
    if (activePicker === handle) activePicker = null;
    if (opener !== null && opener.isConnected) opener.focus();
  }
  const handle: SamplePickerHandle = { close };
  activePicker = handle;
  document.addEventListener("keydown", onKeydown);
  root.addEventListener("mousedown", (event) => {
    if (event.target === root) close();
  });
  closeButton.addEventListener("click", close);
  (firstRow ?? dialog).focus();
  return handle;
}
