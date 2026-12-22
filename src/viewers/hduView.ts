import type { WorkerManager } from "../core/workerManager";
import type { Card } from "../parsers/fitsHeader";
import type { CardSummary, HduSummary } from "../parsers/fitsParser";
import type { Preview } from "../parsers/fitsPreview";
import { renderCards } from "./metadataPanel";
import { renderPreview } from "./imageViewer";
import { renderTableView } from "./tableViewer";
import { renderHduList, renderHduSummary } from "./treeSidebar";

/** Largest preview side requested from the worker, in pixels. */
const PREVIEW_MAX_DIM = 1024;

type TableRequests = Pick<
  WorkerManager,
  "getTableSchema" | "getTablePage" | "getTableColumn"
>;

export interface HduViewOptions {
  /** Center pane that shows the selected HDU. */
  viewer: HTMLElement;
  /** Left pane that shows the clickable HDU list. */
  list: HTMLElement;
  /** Right pane that shows the selected HDU's header cards. */
  cards: HTMLElement;
  requestPreview(hduIndex: number, maxDim: number): Promise<Preview>;
  workerManager: TableRequests;
  onError(message: string): void;
}

export interface HduView {
  /** Replace the HDU list and show HDU 0; clears any previous view. */
  setHdus(hdus: HduSummary[]): void;
  /** Show the HDU at `index`: list highlight, header cards, center pane. */
  select(index: number): void;
  /** Clear all panes and ignore any in-flight preview response. */
  clear(): void;
}

/** Rebuilds parsed header cards from the worker's plain-text summaries. */
function headerCards(summaries: readonly CardSummary[]): Card[] {
  return summaries.map((summary) => ({
    keyword: summary.key,
    value: summary.value,
    comment: summary.comment,
    raw: "",
  }));
}

/** IMAGE HDUs drawn as a flat image: exactly two axes and a known BITPIX. */
function isDrawableImage(hdu: HduSummary): boolean {
  return hdu.kind === "IMAGE" && hdu.axes.length === 2 && hdu.bitpix !== null;
}

/** BINTABLE/TABLE HDUs are rendered by the paged table viewer. */
function isTableHdu(hdu: HduSummary): boolean {
  return hdu.kind === "BINTABLE" || hdu.kind === "TABLE";
}

/** Shown for IMAGE HDUs that are not 2D; data cubes come later. */
function notDrawableMessage(hdu: HduSummary): string {
  const axes = hdu.axes.join(" x ");
  const bits = hdu.bitpix === null ? "" : ` ${hdu.bitpix}`;
  return `${hdu.kind} ${axes}${bits}. Only 2D images are drawn so far.`;
}

export function createHduView(options: HduViewOptions): HduView {
  let hdus: HduSummary[] = [];
  // Bumped on every selection and on clear(); a preview response whose
  // token is stale is ignored, so late responses for an earlier selection
  // or an earlier file never reach the pane.
  let token = 0;

  function clear(): void {
    token++;
    hdus = [];
    options.viewer.textContent = "";
    options.list.textContent = "";
    options.cards.textContent = "";
  }

  function showLoading(text = "Loading image..."): void {
    options.viewer.textContent = "";
    const p = document.createElement("p");
    p.className = "loading";
    p.textContent = text;
    options.viewer.appendChild(p);
  }

  function showText(text: string): void {
    options.viewer.textContent = "";
    const p = document.createElement("p");
    p.className = "hdu-summary";
    p.textContent = text;
    options.viewer.appendChild(p);
  }

  function select(index: number): void {
    const hdu = hdus[index];
    if (hdu === undefined) {
      return;
    }
    token++;
    const current = token;

    renderHduList(options.list, hdus, index, select);
    renderCards(options.cards, hdu);

    if (isDrawableImage(hdu)) {
      showLoading();
      options
        .requestPreview(hdu.index, PREVIEW_MAX_DIM)
        .then(
          (preview) => {
            if (current !== token) {
              return;
            }
            renderPreview(
              options.viewer,
              preview,
              headerCards(hdu.cards),
              `${hdu.name} (HDU ${hdu.index})`,
            );
          },
          (error: unknown) => {
            if (current !== token) {
              return;
            }
            const message =
              error instanceof Error ? error.message : String(error);
            // A new file supersedes in-flight requests; ignore those
            // quietly, everything else goes to the error banner.
            if (message !== "superseded") {
              options.onError(message);
            }
          },
        );
      return;
    }

    if (hdu.kind === "IMAGE" && hdu.axes.length !== 0 && hdu.axes.length !== 2) {
      showText(notDrawableMessage(hdu));
      return;
    }

    if (isTableHdu(hdu)) {
      showLoading("Loading table...");
      options.workerManager.getTableSchema(hdu.index).then(
        (schema) => {
          if (current !== token) {
            return;
          }
          renderTableView(options.viewer, schema, {
            label: `${hdu.name} (HDU ${hdu.index})`,
            getPage: (start, count) =>
              options.workerManager.getTablePage(hdu.index, start, count),
            getColumn: (col) =>
              options.workerManager.getTableColumn(hdu.index, col),
          });
        },
        (error: unknown) => {
          if (current !== token) {
            return;
          }
          const message =
            error instanceof Error ? error.message : String(error);
          if (message !== "superseded") {
            showText(`Could not load table: ${message}`);
            options.onError(message);
          }
        },
      );
      return;
    }

    // Empty HDUs keep their current summary.
    renderHduSummary(options.viewer, hdu);
  }

  function setHdus(next: HduSummary[]): void {
    clear();
    hdus = next;
    if (hdus.length > 0) {
      select(0);
    }
  }

  return { setHdus, select, clear };
}