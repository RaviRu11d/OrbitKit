import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatInfo } from "../src/core/workerManager";

const mockViews = vi.hoisted(() => [] as Array<{
  options: { onSelect?: (index: number) => void };
  selected: number;
  calls: string[];
  votable?: NonNullable<FormatInfo["votable"]>;
  geotiff?: NonNullable<FormatInfo["geotiff"]>;
}>);

vi.mock("../src/viewers/hduView", () => ({
  createHduView: (options: { onSelect?: (index: number) => void }) => {
    const view = { options, selected: 0, calls: [] as string[] };
    mockViews.push(view);
    return {
      setHdus: (hdus: Array<{ index: number }>) => {
        view.calls.push("setHdus");
        view.selected = hdus[0]?.index ?? 0;
        options.onSelect?.(view.selected);
      },
      select: (index: number) => {
        view.calls.push(`select:${index}`);
        view.selected = index;
        options.onSelect?.(index);
      },
      showCsv: () => { view.calls.push("showCsv"); },
      showVotable: (
        _info: FormatInfo,
        summary: NonNullable<FormatInfo["votable"]>,
      ) => {
        view.calls.push("showVotable");
        view.votable = summary;
        view.selected = 0;
        options.onSelect?.(0);
      },
      showGeoTiff: (
        _info: FormatInfo,
        summary: NonNullable<FormatInfo["geotiff"]>,
      ) => {
        view.calls.push("showGeoTiff");
        view.geotiff = summary;
        view.selected = 0;
        options.onSelect?.(0);
      },
      clear: () => {
        view.calls.push("clear");
        view.selected = 0;
      },
    };
  },
}));

import {
  createTabSession,
  disposeTabSession,
  hideTabSession,
  renderTabResult,
  showTabSession,
  tabFormatLabel,
  tabSummary,
  type TabHostPanes,
  type TabSession,
} from "../src/core/tabSession";

class FakeElement {
  className = "";
  hidden = true;
  textContent = "";
  childElementCount = 0;
  scrollTop = 0;
  scrollLeft = 0;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement !== null) {
      const siblings = child.parentElement.children;
      siblings.splice(siblings.indexOf(child), 1);
    }
    child.parentElement = this;
    this.children.push(child);
    this.childElementCount = this.children.length;
    return child;
  }

  querySelectorAll(): FakeElement[] {
    return [];
  }

  remove(): void {
    if (this.parentElement === null) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement.childElementCount = siblings.length;
    this.parentElement = null;
  }
}

function pane(): HTMLElement {
  return new FakeElement() as unknown as HTMLElement;
}

function makePanes(): TabHostPanes {
  return { viewer: pane(), list: pane(), cards: pane() };
}

function fitsInfo(fileName: string): FormatInfo {
  return {
    format: "FITS",
    reason: "fits signature",
    fileName,
    fileSize: 4320,
    fits: {
      hdus: [
        {
          index: 0,
          name: "Primary",
          kind: "IMAGE",
          axes: [],
          bitpix: 8,
          cards: [],
        },
        {
          index: 1,
          name: "APERTURE",
          kind: "IMAGE",
          axes: [5, 4],
          bitpix: 16,
          cards: [],
        },
      ],
      headerCards: [],
    } as unknown as NonNullable<FormatInfo["fits"]>,
  };
}

function votableInfo(fileName: string): FormatInfo {
  return {
    format: "VOTABLE",
    reason: "votable root",
    fileName,
    fileSize: 2048,
    votable: {
      version: "1.3",
      tables: [
        {
          index: 0, name: "Primary", id: "", resource: "", resourceDescription: "",
          description: "", encoding: "TABLEDATA", rowCount: 3, columnCount: 2,
          fields: [], params: [], infos: [], coosys: [],
        },
        {
          index: 1, name: "Second", id: "", resource: "", resourceDescription: "",
          description: "", encoding: "BINARY", rowCount: 5, columnCount: 4,
          fields: [], params: [], infos: [], coosys: [],
        },
      ],
    },
  };
}

function geotiffInfo(fileName: string): FormatInfo {
  return {
    format: "GEOTIFF",
    reason: "head starts with TIFF magic II*\\0",
    fileName,
    fileSize: 2048,
    geotiff: {
      isGeoTiff: true,
      bands: 4,
      ifds: [
        { index: 0, samplesPerPixel: 3 },
        { index: 1, samplesPerPixel: 1 },
      ],
    } as unknown as NonNullable<FormatInfo["geotiff"]>,
  };
}

function createGeoTiffSession(id: string, fileName: string): TabSession {
  const session = createTabSession(id, makePanes(), { onError: () => {} });
  session.info = geotiffInfo(fileName);
  renderTabResult(session, session.info);
  return session;
}

function createHookedSession(id: string, fileName: string): TabSession {
  const session = createTabSession(id, makePanes(), { onError: () => {} });
  session.info = fitsInfo(fileName);
  renderTabResult(session, session.info);
  return session;
}

function createVotableSession(id: string, fileName: string): TabSession {
  const session = createTabSession(id, makePanes(), { onError: () => {} });
  session.info = votableInfo(fileName);
  renderTabResult(session, session.info);
  return session;
}

beforeEach(() => {
  mockViews.length = 0;
  vi.stubGlobal("document", {
    createElement: () => new FakeElement(),
  });
});

describe("tabSession FITS HDU preservation", () => {
  it("tracks the selected HDU and keeps it when switching between image tabs", () => {
    const a = createHookedSession("tab-1", "kplr001429092.fits");
    const b = createHookedSession("tab-2", "test-big-int16.fits");
    expect(mockViews).toHaveLength(2);
    const [viewA, viewB] = mockViews;

    showTabSession(a);
    a.hduView.select(1);
    expect(a.selectedHdu).toBe(1);
    expect(viewA.selected).toBe(1);

    showTabSession(b);
    hideTabSession(a);
    expect(b.selectedHdu).toBe(0);
    expect(viewB.selected).toBe(0);

    hideTabSession(b);
    showTabSession(a);
    expect(a.selectedHdu).toBe(1);
    expect(viewA.selected).toBe(1);
    expect(viewA.calls.filter((call) => call === "setHdus")).toHaveLength(1);
    expect(viewA.calls.filter((call) => call === "select:1")).toHaveLength(1);

    disposeTabSession(b);
    expect(viewB.calls).toContain("clear");
    disposeTabSession(a);
    expect(viewA.calls).toContain("clear");
  });
});

describe("tabSession GeoTIFF routing", () => {
  it("routes info.geotiff to showGeoTiff and labels badge/summary", () => {
    const session = createGeoTiffSession("tab-g1", "dem.tif");
    const view = mockViews[0];
    expect(view.calls).toContain("showGeoTiff");
    expect(view.geotiff).toEqual(session.info?.geotiff);
    expect(tabFormatLabel(session.info as FormatInfo)).toBe("GEOTIFF");
    expect(tabSummary(session.info as FormatInfo)).toBe("2.0 KB · 2 IFDs · 4 bands");
    expect(session.selectedHdu).toBe(0);
  });

  it("preserves the selected IFD/band entry across tab switches", () => {
    const a = createGeoTiffSession("tab-g2", "first.tif");
    const b = createGeoTiffSession("tab-g3", "second.tif");
    const [viewA, viewB] = mockViews;

    showTabSession(a);
    viewA.options.onSelect?.(3);
    expect(a.selectedHdu).toBe(3);

    showTabSession(b);
    hideTabSession(a);
    expect(b.selectedHdu).toBe(0);
    expect(viewB.calls).toContain("showGeoTiff");

    hideTabSession(b);
    showTabSession(a);
    expect(a.selectedHdu).toBe(3);
    expect(viewA.calls.filter((call) => call === "showGeoTiff")).toHaveLength(1);

    disposeTabSession(a);
    expect(viewA.calls).toContain("clear");
    disposeTabSession(b);
    expect(viewB.calls).toContain("clear");
  });
});

describe("tabSession VOTable multi-table routing", () => {
  it("routes info.votable to showVotable and labels badge/summary", () => {
    const session = createVotableSession("tab-v1", "catalog.vot");
    const view = mockViews[0];
    expect(view.calls).toContain("showVotable");
    expect(view.votable).toEqual(session.info?.votable);
    expect(tabFormatLabel(session.info as FormatInfo)).toBe("VOTABLE");
    expect(tabSummary(session.info as FormatInfo)).toBe("2.0 KB · 2 tables");
    expect(session.selectedHdu).toBe(0);
  });

  it("tracks the active table in selectedHdu across tab switches", () => {
    const a = createVotableSession("tab-v2", "first.vot");
    const b = createVotableSession("tab-v3", "second.vot");
    expect(mockViews).toHaveLength(2);
    const [viewA, viewB] = mockViews;

    showTabSession(a);
    viewA.options.onSelect?.(1);
    expect(a.selectedHdu).toBe(1);

    showTabSession(b);
    hideTabSession(a);
    expect(b.selectedHdu).toBe(0);
    expect(viewB.calls).toContain("showVotable");

    hideTabSession(b);
    showTabSession(a);
    expect(a.selectedHdu).toBe(1);
    expect(viewA.calls.filter((call) => call === "showVotable")).toHaveLength(1);

    disposeTabSession(a);
    expect(viewA.calls).toContain("clear");
    disposeTabSession(b);
    expect(viewB.calls).toContain("clear");
  });
});
