import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEFT_WIDTH, DEFAULT_RIGHT_WIDTH, MAX_LEFT_WIDTH, MAX_RIGHT_WIDTH,
  MIN_LEFT_WIDTH, MIN_RIGHT_WIDTH, MIN_VIEWER_WIDTH, PANE_LAYOUT_STORAGE_KEY,
  SPLITTER_WIDTH, adjustPaneByKeyboard, applyPaneDrag, clampPaneWidths,
  defaultPaneLayout, isEditableTarget, loadPaneLayout, paneShortcut,
  paneShortcutForEvent, parseStoredPaneLayout, resetPaneWidth, sanitizePaneLayout,
  savePaneLayout, togglePaneCollapsed, type PaneLayoutState, type PaneStorage,
} from "../src/core/paneLayout";

function viewerWidth(state: PaneLayoutState, containerWidth: number): number {
  const widths = clampPaneWidths(state, containerWidth);
  const splitters =
    (state.leftCollapsed ? 0 : SPLITTER_WIDTH) + (state.rightCollapsed ? 0 : SPLITTER_WIDTH);
  const used =
    (state.leftCollapsed ? 0 : widths.leftWidth) + (state.rightCollapsed ? 0 : widths.rightWidth);
  return containerWidth - splitters - used;
}

function memoryStorage(): PaneStorage & { values: Record<string, string> } {
  const values: Record<string, string> = {};
  return {
    values,
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
  };
}

describe("paneLayout defaults", () => {
  it("starts with the current workspace widths and expanded pane state", () => {
    expect(defaultPaneLayout()).toEqual({
      leftWidth: 260, rightWidth: 320, leftCollapsed: false, rightCollapsed: false,
    });
    expect(DEFAULT_LEFT_WIDTH).toBe(260);
    expect(DEFAULT_RIGHT_WIDTH).toBe(320);
    expect(PANE_LAYOUT_STORAGE_KEY).toBe("orbitkit.paneLayout.v1");
  });
});

describe("paneLayout width clamping", () => {
  it("clamps each pane to its static minimum and maximum", () => {
    const low = clampPaneWidths({ ...defaultPaneLayout(), leftWidth: 20, rightWidth: 20 }, 1600);
    expect(low.leftWidth).toBe(MIN_LEFT_WIDTH);
    expect(low.rightWidth).toBe(MIN_RIGHT_WIDTH);
    const high = clampPaneWidths({ ...defaultPaneLayout(), leftWidth: 9999, rightWidth: 9999 }, 2000);
    expect(high.leftWidth).toBe(MAX_LEFT_WIDTH);
    expect(high.rightWidth).toBe(MAX_RIGHT_WIDTH);
  });

  it("protects the 320px viewer minimum by trimming pane widths", () => {
    const state = { leftWidth: 420, rightWidth: 460, leftCollapsed: false, rightCollapsed: false };
    const width = 1000;
    const next = clampPaneWidths(state, width);
    expect(next.leftWidth + next.rightWidth).toBeLessThanOrEqual(
      width - MIN_VIEWER_WIDTH - 2 * SPLITTER_WIDTH,
    );
    expect(next.leftWidth).toBeGreaterThanOrEqual(MIN_LEFT_WIDTH);
    expect(next.rightWidth).toBeGreaterThanOrEqual(MIN_RIGHT_WIDTH);
  });

  it("keeps viewer space while dragging either splitter", () => {
    const base = defaultPaneLayout();
    const left = applyPaneDrag(base, "left", base.leftWidth, 800, 1000);
    expect(viewerWidth(left, 1000)).toBeGreaterThanOrEqual(MIN_VIEWER_WIDTH);
    expect(left.rightWidth).toBe(base.rightWidth);
    const right = applyPaneDrag(base, "right", base.rightWidth, -800, 1000);
    expect(viewerWidth(right, 1000)).toBeGreaterThanOrEqual(MIN_VIEWER_WIDTH);
    expect(right.leftWidth).toBe(base.leftWidth);
  });

  it("ignores a collapsed pane when protecting viewer space", () => {
    const state = { ...defaultPaneLayout(), leftWidth: 420, leftCollapsed: true, rightWidth: 460 };
    const next = clampPaneWidths(state, 900);
    expect(next.leftCollapsed).toBe(true);
    expect(next.rightWidth).toBe(460);
    expect(viewerWidth(next, 900)).toBeGreaterThanOrEqual(MIN_VIEWER_WIDTH);
  });
});

describe("paneLayout collapse and resize controls", () => {
  it("toggles collapse state independently without losing stored widths", () => {
    const base = { ...defaultPaneLayout(), leftWidth: 333, rightWidth: 410 };
    const left = togglePaneCollapsed(base, "left");
    expect(left).toMatchObject({ leftCollapsed: true, rightCollapsed: false, leftWidth: 333, rightWidth: 410 });
    const both = togglePaneCollapsed(left, "right");
    expect(both).toMatchObject({ leftCollapsed: true, rightCollapsed: true, leftWidth: 333, rightWidth: 410 });
    expect(togglePaneCollapsed(both, "left").leftCollapsed).toBe(false);
  });

  it("resets one pane to its default width without changing the other", () => {
    const state = { ...defaultPaneLayout(), leftWidth: 400, rightWidth: 440 };
    const left = resetPaneWidth(state, "left", 1500);
    expect(left.leftWidth).toBe(DEFAULT_LEFT_WIDTH);
    expect(left.rightWidth).toBe(440);
    const right = adjustPaneByKeyboard(state, "right", "Home", false, 1500);
    expect(right?.rightWidth).toBe(DEFAULT_RIGHT_WIDTH);
    expect(right?.leftWidth).toBe(400);
  });

  it("resizes a focused splitter with arrows, Shift acceleration, and clamping", () => {
    const base = { ...defaultPaneLayout(), leftWidth: 260, rightWidth: 320 };
    expect(adjustPaneByKeyboard(base, "left", "ArrowRight", false, 1500)?.leftWidth).toBe(276);
    expect(adjustPaneByKeyboard(base, "left", "ArrowLeft", true, 1500)?.leftWidth).toBe(212);
    expect(adjustPaneByKeyboard(base, "right", "ArrowLeft", false, 1500)?.rightWidth).toBe(336);
    expect(adjustPaneByKeyboard(base, "right", "ArrowRight", true, 1500)?.rightWidth).toBe(272);
    expect(adjustPaneByKeyboard(base, "left", "Enter", false, 1500)).toBeNull();
    const maxed = { ...base, leftWidth: MAX_LEFT_WIDTH };
    expect(adjustPaneByKeyboard(maxed, "left", "ArrowRight", true, 1500)?.leftWidth).toBe(MAX_LEFT_WIDTH);
  });
});

describe("paneLayout shortcuts", () => {
  it("maps [ and ] to sidebars and honors dashboard, modal, and editable gates", () => {
    const open = { dashboard: false, modalOpen: false, editable: false };
    expect(paneShortcut("[", open)).toBe("left");
    expect(paneShortcut("]", open)).toBe("right");
    expect(paneShortcut("[", { ...open, dashboard: true })).toBeNull();
    expect(paneShortcut("]", { ...open, modalOpen: true })).toBeNull();
    expect(paneShortcut("[", { ...open, editable: true })).toBeNull();
    expect(paneShortcut("x", open)).toBeNull();
  });

  it("ignores editable targets and modifier combinations", () => {
    const ctx = { dashboard: false, modalOpen: false };
    expect(paneShortcutForEvent({ key: "[", target: { tagName: "INPUT" } }, ctx)).toBeNull();
    expect(paneShortcutForEvent({ key: "]", target: { tagName: "TEXTAREA" } }, ctx)).toBeNull();
    expect(paneShortcutForEvent({ key: "[", target: { tagName: "SELECT" } }, ctx)).toBeNull();
    const editableDiv = {
      tagName: "DIV",
      getAttribute: (name: string) => name === "contenteditable" ? "true" : null,
    };
    expect(paneShortcutForEvent({ key: "[", target: editableDiv }, ctx)).toBeNull();
    expect(paneShortcutForEvent({ key: "[", ctrlKey: true, target: { tagName: "BODY" } }, ctx)).toBeNull();
    expect(paneShortcutForEvent({ key: "[", target: { tagName: "BUTTON" } }, ctx)).toBe("left");
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "BODY" })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});

describe("paneLayout persistence", () => {
  it("round-trips layout state through storage", () => {
    const storage = memoryStorage();
    const state = { leftWidth: 312, rightWidth: 388, leftCollapsed: true, rightCollapsed: false };
    savePaneLayout(state, storage);
    expect(storage.values[PANE_LAYOUT_STORAGE_KEY]).toContain('"leftWidth":312');
    expect(loadPaneLayout(storage)).toEqual(state);
  });

  it("sanitizes corrupt and out-of-range persisted values", () => {
    expect(parseStoredPaneLayout("{not json")).toEqual(defaultPaneLayout());
    expect(parseStoredPaneLayout(null)).toEqual(defaultPaneLayout());
    expect(sanitizePaneLayout({
      leftWidth: -5, rightWidth: 9999, leftCollapsed: "yes", rightCollapsed: 1,
    })).toEqual({
      leftWidth: MIN_LEFT_WIDTH, rightWidth: MAX_RIGHT_WIDTH,
      leftCollapsed: false, rightCollapsed: false,
    });
    const partial = parseStoredPaneLayout(JSON.stringify({
      leftWidth: "wide", rightWidth: 300, leftCollapsed: true,
    }));
    expect(partial).toEqual({
      leftWidth: DEFAULT_LEFT_WIDTH, rightWidth: 300, leftCollapsed: true, rightCollapsed: false,
    });
  });

  it("recovers when storage is unavailable or throws", () => {
    expect(loadPaneLayout(null)).toEqual(defaultPaneLayout());
    const broken: PaneStorage = {
      getItem() { throw new Error("blocked"); },
      setItem() { throw new Error("blocked"); },
    };
    expect(loadPaneLayout(broken)).toEqual(defaultPaneLayout());
    expect(() => savePaneLayout({ ...defaultPaneLayout(), leftWidth: 300 }, broken)).not.toThrow();
  });
});
