import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormatInfo } from "../src/core/workerManager";

const mockViews = vi.hoisted(() => [] as Array<{
  options: { onSelect?: (index: number) => void };
  selected: number;
  calls: string[];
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

function createHookedSession(id: string, fileName: string): TabSession {
  const session = createTabSession(id, makePanes(), { onError: () => {} });
  session.info = fitsInfo(fileName);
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
