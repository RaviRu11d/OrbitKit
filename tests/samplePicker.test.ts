import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TOOLS, getToolById, type SampleSpec, type ToolId } from "../src/core/toolRegistry";
import { createHomeView } from "../src/viewers/homeView";
import { buildInstrumentCard } from "../src/viewers/instrumentCard";
import { openSamplePicker } from "../src/viewers/samplePickerModal";
import type { SampleLoader } from "../src/viewers/toolLaunchView";
import { FakeDocument, FakeElement } from "./helpers/fakeDom";

let doc: FakeDocument;
let loaded: SampleSpec[];

function makeLoader(): SampleLoader {
  return {
    load(sample) { loaded.push(sample); },
    register() {},
    dispose() {},
  };
}

function makeCard(toolId: ToolId): { card: FakeElement; navigated: string[] } {
  const navigated: string[] = [];
  const card = buildInstrumentCard({
    tool: getToolById(toolId),
    number: 1,
    loader: makeLoader(),
    onNavigate: (hash) => navigated.push(hash),
    onOpenPicker: (options) => openSamplePicker(options),
  });
  doc.body.appendChild(card);
  return { card, navigated };
}

function openFitsPicker(): { card: FakeElement; navigated: string[]; button: FakeElement } {
  const built = makeCard("fits");
  const button = built.card.querySelector(".instrument-sample-btn") as FakeElement;
  button.focus();
  button.click();
  return { ...built, button };
}

beforeEach(() => {
  doc = new FakeDocument();
  loaded = [];
  vi.stubGlobal("document", doc);
  vi.stubGlobal("HTMLElement", FakeElement);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sample picker metadata", () => {
  it("matches every registry sample size to its bundled file", () => {
    for (const tool of TOOLS) {
      for (const sample of tool.samples) {
        const path = fileURLToPath(new URL(`../public/samples/${sample.fileName}`, import.meta.url));
        expect(statSync(path).size, sample.fileName).toBe(sample.sizeBytes);
      }
    }
    expect(getToolById("fits").samples.map((sample) => sample.fileName)).toEqual([
      "starfield_wcs.fits",
      "kepler_lightcurve.fits",
    ]);
  });
});

describe("instrument card sample actions", () => {
  it("loads a single-sample tool directly without opening a popup", () => {
    const { card, navigated } = makeCard("csv");
    const button = card.querySelector(".instrument-sample-btn") as FakeElement;
    expect(button.textContent).toBe("[Sample]");
    expect(button.getAttribute("aria-haspopup")).toBeNull();

    button.click();

    expect(loaded.map((sample) => sample.fileName)).toEqual(["gaia_catalog.csv"]);
    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(navigated).toEqual([]);
  });

  it("opens a data-driven picker for FITS and loads the chosen sample", () => {
    const { navigated, button } = openFitsPicker();
    expect(button.textContent).toBe("[Sample]");
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(navigated).toEqual([]);

    const dialog = doc.body.querySelector(".sample-picker-dialog") as FakeElement;
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(doc.body.querySelector(".modal-title")?.textContent).toBe("FITS Samples");
    const rows = doc.body.querySelectorAll(".sample-picker-row");
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.querySelector(".sample-picker-label")?.textContent)).toEqual([
      "Star field (FITS + WCS)",
      "Light curve (FITS table + image)",
    ]);
    expect(rows.map((row) => row.querySelector(".sample-picker-file")?.textContent)).toEqual([
      "starfield_wcs.fits",
      "kepler_lightcurve.fits",
    ]);
    expect(rows.map((row) => row.querySelector(".sample-picker-tag")?.textContent)).toEqual([
      "FITS · 19.7 KB",
      "FITS · 16.9 KB",
    ]);
    expect(doc.activeElement).toBe(rows[0]);
    expect(doc.listenerCount("keydown")).toBe(1);

    rows[1].click();

    expect(loaded.map((sample) => sample.fileName)).toEqual(["kepler_lightcurve.fits"]);
    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(doc.listenerCount("keydown")).toBe(0);
    expect(doc.activeElement).toBe(button);
  });

  it("closes on Escape without loading and removes the keydown listener", () => {
    const { button } = openFitsPicker();
    doc.press("Escape");

    expect(loaded).toEqual([]);
    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(doc.listenerCount("keydown")).toBe(0);
    expect(doc.activeElement).toBe(button);
  });

  it("closes on the × button and backdrop click with full listener cleanup", () => {
    openFitsPicker();
    (doc.body.querySelector(".modal-close") as FakeElement).click();
    expect(loaded).toEqual([]);
    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(doc.listenerCount("keydown")).toBe(0);

    openFitsPicker();
    const backdrop = doc.body.querySelector(".sample-picker-backdrop") as FakeElement;
    backdrop.dispatch("mousedown", { target: backdrop });
    expect(loaded).toEqual([]);
    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(doc.listenerCount("keydown")).toBe(0);
  });

  it("closes an open picker and removes its listener when the dashboard is disposed", () => {
    const container = new FakeElement("div");
    doc.body.appendChild(container);
    const home = createHomeView({
      container: container as unknown as HTMLElement,
      route: { kind: "dashboard" },
      onPickFile: () => {},
      onOpenFile: () => {},
      onNavigate: () => {},
    });
    const fitsCard = container.querySelectorAll(".instrument-card")
      .find((card) => card.dataset.toolId === "fits") as FakeElement;
    (fitsCard.querySelector(".instrument-sample-btn") as FakeElement).click();
    expect(doc.body.querySelector(".sample-picker-backdrop")).not.toBeNull();
    expect(doc.listenerCount("keydown")).toBe(1);

    home.dispose();

    expect(doc.body.querySelector(".sample-picker-backdrop")).toBeNull();
    expect(doc.listenerCount("keydown")).toBe(0);
  });
});
