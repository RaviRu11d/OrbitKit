/**
 * "Why won't it open?" diagnostics modal: structured zero-data snapshot,
 * plain-language troubleshooting hints, copyable bug report, and share /
 * restore view-state controls (copy link, copy JSON, paste/apply JSON).
 * Strict CSP: createElement + textContent only; singleton so dialogs never stack.
 */
import {
  formatBugReport,
  formatByteSize,
  getTroubleshootingHints,
  type DiagnosticSnapshot,
} from "../utils/diagnosticsReport";
import {
  encodeViewStateHash,
  parseViewStateJson,
  serializeViewStateJson,
  type OrbitKitViewState,
} from "../utils/viewState";

export interface DiagnosticsModalOptions {
  snapshot: DiagnosticSnapshot;
  getViewState(): OrbitKitViewState;
  onApplyViewState(state: OrbitKitViewState): void;
  copyText(text: string): Promise<boolean>;
  notify?(message: string): void;
  focusViewState?: boolean;
}

export interface DiagnosticsModalHandle {
  close(): void;
}

let activeModal: DiagnosticsModalHandle | null = null;

export function closeDiagnosticsModal(): void {
  activeModal?.close();
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function addRow(list: HTMLDListElement, label: string, value: string): void {
  list.appendChild(make("dt", "diag-term", label));
  list.appendChild(make("dd", "diag-value", value));
}

export function openDiagnosticsModal(options: DiagnosticsModalOptions): DiagnosticsModalHandle {
  activeModal?.close();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const snapshot = options.snapshot;

  const root = make("div", "modal-backdrop diagnostics-backdrop");
  const dialog = make("div", "modal-dialog diagnostics-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "diagnostics-title");
  dialog.tabIndex = -1;

  const header = make("div", "modal-header");
  const title = make("h2", "modal-title", "Why won't it open?");
  title.id = "diagnostics-title";
  const closeButton = make("button", "modal-close", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close diagnostics");
  header.append(title, closeButton);

  const body = make("div", "modal-body diagnostics-body");

  const summary = make("section", "diag-section");
  summary.appendChild(make("h3", "diag-heading", "Diagnostic details"));
  const list = make("dl", "diag-list");
  addRow(list, "Extension", snapshot.extension);
  addRow(list, "Size", `${formatByteSize(snapshot.byteSize)} (${snapshot.byteSize} bytes)`);
  addRow(list, "Detected format", snapshot.format);
  addRow(list, "Router reason", snapshot.routerReason);
  addRow(list, "Error", snapshot.errorMessage);
  addRow(list, "Active route", snapshot.activeRoute);
  addRow(list, "Network", snapshot.online ? "online" : "offline");
  addRow(list, "Browser", snapshot.browser);
  summary.appendChild(list);

  const hintsSection = make("section", "diag-section");
  hintsSection.appendChild(make("h3", "diag-heading", "What to try"));
  const hints = make("ul", "diag-hints");
  for (const hint of getTroubleshootingHints(snapshot)) {
    hints.appendChild(make("li", "diag-hint", hint));
  }
  hintsSection.appendChild(hints);

  const reportSection = make("section", "diag-section");
  reportSection.appendChild(make("h3", "diag-heading", "Bug report"));
  reportSection.appendChild(make(
    "p",
    "diag-note",
    "The report includes only the fields above — no file name, path, contents, or data values.",
  ));
  const copyReport = make("button", "diag-btn diag-btn-primary", "Copy zero-data bug report");
  copyReport.type = "button";
  const reportFeedback = make("span", "diag-feedback");
  reportFeedback.setAttribute("role", "status");
  reportFeedback.setAttribute("aria-live", "polite");
  reportSection.append(copyReport, reportFeedback);
  copyReport.addEventListener("click", () => {
    void options.copyText(formatBugReport(snapshot)).then((ok) => {
      reportFeedback.textContent = ok ? "Copied" : "Could not copy — select the report manually.";
      reportFeedback.classList.toggle("is-error", !ok);
      if (ok) options.notify?.("Zero-data bug report copied");
    });
  });

  const stateSection = make("section", "diag-section");
  stateSection.appendChild(make("h3", "diag-heading", "Share / Restore View State"));
  stateSection.appendChild(make(
    "p",
    "diag-note",
    "View state contains only the route and theme — never file names, paths, or data.",
  ));
  const stateButtons = make("div", "diag-button-row");
  const copyLink = make("button", "diag-btn", "Copy shareable link");
  copyLink.type = "button";
  const copyJson = make("button", "diag-btn", "Copy state JSON");
  copyJson.type = "button";
  stateButtons.append(copyLink, copyJson);
  const stateFeedback = make("p", "diag-feedback");
  stateFeedback.setAttribute("role", "status");
  stateFeedback.setAttribute("aria-live", "polite");
  const jsonArea = make("textarea", "diag-textarea");
  jsonArea.rows = 3;
  jsonArea.spellcheck = false;
  jsonArea.placeholder = 'Paste view-state JSON, e.g. {"version":1,"route":"#/fits","theme":"dark"}';
  jsonArea.setAttribute("aria-label", "View-state JSON");
  const applyRow = make("div", "diag-button-row");
  const applyButton = make("button", "diag-btn diag-btn-primary", "Apply state JSON");
  applyButton.type = "button";
  applyRow.appendChild(applyButton);
  stateSection.append(stateButtons, stateFeedback, jsonArea, applyRow);

  const setStateFeedback = (text: string, isError: boolean): void => {
    stateFeedback.textContent = text;
    stateFeedback.classList.toggle("is-error", isError);
  };
  copyLink.addEventListener("click", () => {
    const state = options.getViewState();
    const link = `${window.location.origin}${window.location.pathname}${encodeViewStateHash(state)}`;
    void options.copyText(link).then((ok) => {
      setStateFeedback(ok ? "Shareable link copied." : "Could not copy the link.", !ok);
      if (ok) options.notify?.("Shareable link copied");
    });
  });
  copyJson.addEventListener("click", () => {
    const json = serializeViewStateJson(options.getViewState());
    jsonArea.value = json;
    void options.copyText(json).then((ok) => {
      setStateFeedback(ok ? "State JSON copied." : "Could not copy the state JSON.", !ok);
      if (ok) options.notify?.("View-state JSON copied");
    });
  });
  applyButton.addEventListener("click", () => {
    const result = parseViewStateJson(jsonArea.value);
    if (!result.ok) {
      setStateFeedback(result.error, true);
      jsonArea.focus();
      return;
    }
    options.onApplyViewState(result.state);
    jsonArea.value = serializeViewStateJson(result.state);
    setStateFeedback(
      `View state applied: ${result.state.route} in ${result.state.theme} theme.`,
      false,
    );
    options.notify?.("View state applied");
  });

  body.append(summary, hintsSection, reportSection, stateSection);
  dialog.append(header, body);
  root.appendChild(dialog);
  document.body.appendChild(root);

  let closed = false;
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };
  function close(): void {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeydown);
    root.remove();
    if (activeModal === handle) activeModal = null;
    if (opener !== null && opener.isConnected) opener.focus();
  }
  const handle: DiagnosticsModalHandle = { close };
  activeModal = handle;
  document.addEventListener("keydown", onKeydown);
  root.addEventListener("mousedown", (event) => {
    if (event.target === root) close();
  });
  closeButton.addEventListener("click", close);

  if (options.focusViewState === true) {
    stateSection.scrollIntoView({ block: "start" });
    jsonArea.focus();
  } else {
    dialog.focus();
  }
  return handle;
}
