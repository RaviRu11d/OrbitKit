import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatInfo } from "../src/core/workerManager";

const mockViews = vi.hoisted(() => [] as Array<{
  options: { onSelect?: (index: number) => void };
  selected: number;
  calls: string[];
  hierarchy?: NonNullable<FormatInfo["hierarchy"]>;
  votable?: NonNullable<FormatInfo["votable"]>;
  geotiff?: NonNullable<FormatInfo["geotiff"]>;
}>);

vi.mock("../src/viewers/hduView", () => ({
  createHduView: (options: { onSelect?: (index: number) => void }) => {
    const view = { options, selected: 0, calls: [] as string[] };
    mockViews.push(view);
    const select = (index: number) => {
      view.selected = index;
      options.onSelect?.(index);
    };
    return {
      setHdus: (hdus: Array<{ index: number }>) => {
        view.calls.push("setHdus");
        select(hdus[0]?.index ?? 0);
      },
      select: (index: number) => {
        view.calls.push(`select:${index}`);
        select(index);
      },
      showCsv: () => { view.calls.push("showCsv"); },
      showVotable: (_info: FormatInfo, summary: NonNullable<FormatInfo["votable"]>) => {
        view.calls.push("showVotable");
        view.votable = summary;
        select(0);
      },
      showGeoTiff: (_info: FormatInfo, summary: NonNullable<FormatInfo["geotiff"]>) => {
        view.calls.push("showGeoTiff");
        view.geotiff = summary;
        select(0);
      },
      showHierarchy: (_info: FormatInfo, summary: NonNullable<FormatInfo["hierarchy"]>) => {
        view.calls.push("showHierarchy");
        view.hierarchy = summary;
        select(0);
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
  querySelectorAll(): FakeElement[] { return []; }
  remove(): void {
    if (this.parentElement === null) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement.childElementCount = siblings.length;
    this.parentElement = null;
  }
}
function pane(): HTMLElement { return new FakeElement() as unknown as HTMLElement; }
function makePanes(): TabHostPanes { return { viewer: pane(), list: pane(), cards: pane() }; }
function fitsInfo(fileName: string): FormatInfo {
  return {
    format: "FITS",
    reason: "fits signature",
    fileName,
    fileSize: 4320,
    fits: {
      hdus: [
        { index: 0, name: "Primary", kind: "IMAGE", axes: [], bitpix: 8, cards: [] },
        { index: 1, name: "APERTURE", kind: "IMAGE", axes: [5, 4], bitpix: 16, cards: [] },
      ],
      headerCards: [],
    } as unknown as NonNullable<FormatInfo["fits"]>,
  };
}
function votableInfo(fileName: string): FormatInfo {
  const table = (index: number, name: string, rowCount: number, columnCount: number) => ({
    index, name, id: "", resource: "", resourceDescription: "", description: "",
    encoding: "TABLEDATA", rowCount, columnCount, fields: [], params: [], infos: [], coosys: [],
  });
  return {
    format: "VOTABLE",
    reason: "votable root",
    fileName,
    fileSize: 2048,
    votable: {
      version: "1.3",
      tables: [table(0, "Primary", 3, 2), table(1, "Second", 5, 4)],
    },
  };
}
function geotiffInfo(fileName: string): FormatInfo {
  const geotiff = {
    isGeoTiff: true, bands: 4,
    ifds: [{ index: 0, samplesPerPixel: 3 }, { index: 1, samplesPerPixel: 1 }],
  } as unknown as NonNullable<FormatInfo["geotiff"]>;
  return { format: "GEOTIFF", reason: "head starts with TIFF magic II*\\0", fileName, fileSize: 2048, geotiff };
}
function hierarchyInfo(
  format: "HDF5" | "NETCDF-3" | "NETCDF-4", fileName: string, groupCount = 2, datasetCount = 3,
): FormatInfo {
  const root = { name: "/", path: "/", attributes: [], children: [] };
  return {
    format: format === "HDF5" ? "HDF5" : "NETCDF3", reason: "hierarchy magic", fileName, fileSize: 2048,
    hierarchy: { format, groupCount, datasetCount, root },
  };
}
function createSession(id: string, info: FormatInfo, onError: (message: string) => void = () => {}): TabSession {
  const session = createTabSession(id, makePanes(), { onError: (_session, message) => onError(message) });
  session.info = info;
  renderTabResult(session, info);
  return session;
}
const viewerMessage = (session: TabSession): string => (session.viewerHost as unknown as FakeElement).children[0]?.textContent ?? "";

beforeEach(() => {
  mockViews.length = 0;
  vi.stubGlobal("document", { createElement: () => new FakeElement() });
});

describe("tabSession FITS HDU preservation", () => {
  it("tracks the selected HDU and keeps it when switching between image tabs", () => {
    const a = createSession("tab-1", fitsInfo("kplr001429092.fits"));
    const b = createSession("tab-2", fitsInfo("test-big-int16.fits"));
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
    const session = createSession("tab-g1", geotiffInfo("dem.tif"));
    expect(mockViews[0].calls).toContain("showGeoTiff");
    expect(mockViews[0].geotiff).toEqual(session.info?.geotiff);
    expect(tabFormatLabel(session.info as FormatInfo)).toBe("GEOTIFF");
    expect(tabSummary(session.info as FormatInfo)).toBe("2.0 KB · 2 IFDs · 4 bands");
    expect(session.selectedHdu).toBe(0);
  });
  it("reports geotiffError through the error callback with the parser message", () => {
    const messages: string[] = [];
    const failed = createSession("tab-g4", {
      format: "GEOTIFF", reason: "tiff magic", fileName: "broken.tif", fileSize: 10,
      geotiffError: "invalid TIFF header at offset 4",
    }, (message) => messages.push(message));
    expect(mockViews[0].calls).toContain("clear");
    expect(viewerMessage(failed)).toBe("File identified, but GeoTIFF parsing failed.");
    expect(messages).toEqual(["invalid TIFF header at offset 4"]);
    expect(failed.error).toBe("invalid TIFF header at offset 4");
  });
  it("preserves the selected IFD/band entry across tab switches", () => {
    const a = createSession("tab-g2", geotiffInfo("first.tif"));
    const b = createSession("tab-g3", geotiffInfo("second.tif"));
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
    const session = createSession("tab-v1", votableInfo("catalog.vot"));
    expect(mockViews[0].calls).toContain("showVotable");
    expect(mockViews[0].votable).toEqual(session.info?.votable);
    expect(tabFormatLabel(session.info as FormatInfo)).toBe("VOTABLE");
    expect(tabSummary(session.info as FormatInfo)).toBe("2.0 KB · 2 tables");
    expect(session.selectedHdu).toBe(0);
  });
  it("tracks the active table in selectedHdu across tab switches", () => {
    const a = createSession("tab-v2", votableInfo("first.vot"));
    const b = createSession("tab-v3", votableInfo("second.vot"));
    const [viewA, viewB] = mockViews;
    showTabSession(a);
    viewA.options.onSelect?.(1);
    expect(a.selectedHdu).toBe(1);
    showTabSession(b);
    hideTabSession(a);
    expect(b.selectedHdu).toBe(0);
    showTabSession(b);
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

describe("tabSession HDF5/NetCDF hierarchy routing", () => {
  it("routes info.hierarchy to showHierarchy and labels HDF5/NetCDF badges", () => {
    const hdf5 = createSession("tab-h1", hierarchyInfo("HDF5", "data.h5", 2, 3));
    expect(mockViews[0].calls).toContain("showHierarchy");
    expect(mockViews[0].hierarchy).toEqual(hdf5.info?.hierarchy);
    expect(tabFormatLabel(hdf5.info as FormatInfo)).toBe("HDF5");
    expect(tabSummary(hdf5.info as FormatInfo)).toBe("2.0 KB · 2 groups · 3 datasets");
    expect(hdf5.selectedHdu).toBe(0);
    const nc4 = createSession("tab-h2", hierarchyInfo("NetCDF-4", "data.nc", 1, 1));
    expect(tabFormatLabel(nc4.info as FormatInfo)).toBe("NETCDF");
    expect(tabSummary(nc4.info as FormatInfo)).toBe("2.0 KB · 1 group · 1 dataset");
    const nc3 = createSession("tab-h3", hierarchyInfo("NetCDF-3", "classic.nc"));
    expect(tabFormatLabel(nc3.info as FormatInfo)).toBe("NETCDF");
  });
  it("uses fallback labels without a summary and explains hierarchy failures", () => {
    expect(tabFormatLabel({ format: "HDF5", reason: "", fileName: "x.h5", fileSize: 1 })).toBe("HDF5");
    expect(tabFormatLabel({ format: "NETCDF3", reason: "", fileName: "x.nc", fileSize: 1 })).toBe("NETCDF");
    const messages: string[] = [];
    const failed = createSession("tab-h4", {
      format: "HDF5", reason: "magic", fileName: "broken.h5", fileSize: 10,
      hierarchyError: "corrupt file",
    }, (message) => messages.push(message));
    expect(mockViews[0].calls).toContain("clear");
    expect(viewerMessage(failed)).toBe("File identified, but HDF5/NetCDF parsing failed.");
    expect(messages).toEqual(["corrupt file"]);
    expect(failed.error).toBe("corrupt file");
  });
  it("preserves the selected dataset across tab switches", () => {
    const a = createSession("tab-h5", hierarchyInfo("HDF5", "first.h5"));
    const b = createSession("tab-h6", hierarchyInfo("NetCDF-4", "second.nc"));
    const [viewA, viewB] = mockViews;
    showTabSession(a);
    viewA.options.onSelect?.(2);
    expect(a.selectedHdu).toBe(2);
    showTabSession(b);
    hideTabSession(a);
    expect(b.selectedHdu).toBe(0);
    expect(viewB.calls).toContain("showHierarchy");
    hideTabSession(b);
    showTabSession(a);
    expect(a.selectedHdu).toBe(2);
    expect(viewA.calls.filter((call) => call === "showHierarchy")).toHaveLength(1);
    disposeTabSession(a);
    expect(viewA.calls).toContain("clear");
    disposeTabSession(b);
    expect(viewB.calls).toContain("clear");
  });
});
