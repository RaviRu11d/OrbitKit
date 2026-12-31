/**
 * Dashboard instrument card: card-level route navigation, direct single
 * sample loading, and a multi-sample picker entry point.
 */
import type { ToolId, ToolSpec } from "../core/toolRegistry";
import type { SamplePickerHandle, SamplePickerOptions } from "./samplePickerModal";
import { make, type SampleLoader } from "./toolLaunchView";

const CARD_NAMES: Record<ToolId, string> = {
  fits: "FITS",
  geotiff: "GeoTIFF",
  ecsv: "ECSV",
  csv: "CSV / TSV",
  parquet: "Parquet",
  votable: "VOTable",
  hdf5: "HDF5",
  netcdf: "NetCDF",
};

export interface InstrumentCardOptions {
  tool: ToolSpec;
  number: number;
  loader: SampleLoader;
  onNavigate(hash: string): void;
  onOpenPicker(options: SamplePickerOptions): SamplePickerHandle;
}

export function buildInstrumentCard(options: InstrumentCardOptions): HTMLElement {
  const { tool, number, loader, onNavigate, onOpenPicker } = options;
  const card = make("article", "instrument-card");
  card.dataset.toolId = tool.id;
  card.tabIndex = 0;
  card.addEventListener("click", () => onNavigate(tool.route));
  card.addEventListener("keydown", (event) => {
    if (event.target !== card || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    onNavigate(tool.route);
  });

  const head = make("div", "instrument-card-head");
  const index = make("span", "instrument-number", String(number).padStart(2, "0"));
  const title = make("h3", "instrument-title", CARD_NAMES[tool.id]);
  head.append(index, document.createTextNode(" "), title);

  const extensions = make("p", "instrument-extensions", tool.accept.split(",").join(" "));
  const tagline = make("p", "instrument-tagline", tool.tagline);
  tagline.title = tool.tagline;

  const foot = make("div", "instrument-card-foot");
  const route = make("span", "instrument-route", tool.route);
  const actions = make("div", "instrument-actions");

  const sampleButton = make("button", "instrument-sample-btn");
  sampleButton.type = "button";
  if (tool.samples.length > 1) {
    sampleButton.textContent = "[Sample]";
    sampleButton.title = `Choose from ${tool.samples.length} bundled samples for ${tool.title}`;
    sampleButton.setAttribute("aria-label", `Choose a sample for ${tool.title}`);
    sampleButton.setAttribute("aria-haspopup", "dialog");
    sampleButton.addEventListener("click", (event) => {
      event.stopPropagation();
      onOpenPicker({
        tool,
        title: `${CARD_NAMES[tool.id]} Samples`,
        onSelect: (selected) => loader.load(selected),
      });
    });
  } else {
    const sample = tool.samples.find((item) => item.fileName === tool.sample) ?? tool.samples[0];
    sampleButton.textContent = "[Sample]";
    sampleButton.title = `Load sample: ${tool.sampleLabel} (${tool.sample})`;
    sampleButton.setAttribute("aria-label", `Load ${tool.sampleLabel} sample for ${tool.title}`);
    sampleButton.addEventListener("click", (event) => {
      event.stopPropagation();
      loader.load(sample);
    });
  }
  loader.register(sampleButton);

  const launchButton = make("button", "instrument-launch-btn", "LAUNCH →");
  launchButton.type = "button";
  launchButton.setAttribute("aria-label", `Launch ${tool.title}`);
  launchButton.addEventListener("click", (event) => {
    event.stopPropagation();
    onNavigate(tool.route);
  });
  actions.append(sampleButton, launchButton);
  foot.append(route, actions);

  card.append(head, extensions, tagline, foot);
  return card;
}
