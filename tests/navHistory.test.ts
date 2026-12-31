import { describe, expect, it } from "vitest";
import {
  commitNavHistory,
  createTabMru,
  homeHistoryState,
  isResolutionActive,
  navHistoryStateEquals,
  parseNavHistoryState,
  resolveNavigation,
  tabHistoryState,
  toolHistoryState,
  type HistoryLike,
  type OpenTabNavInfo,
} from "../src/core/navHistory";

function makeHistory(initialState: unknown = null, initialHash = "#/"): HistoryLike & {
  entries: Array<{ state: unknown; url: string }>;
  hash: string;
} {
  const entries = [{ state: initialState, url: initialHash }];
  return {
    entries,
    hash: initialHash,
    get state(): unknown {
      return entries[entries.length - 1]?.state ?? null;
    },
    pushState(data: unknown, _unused: string, url = ""): void {
      entries.push({ state: data, url });
      this.hash = url;
    },
    replaceState(data: unknown, _unused: string, url = ""): void {
      entries[entries.length - 1] = { state: data, url };
      this.hash = url;
    },
  };
}

describe("navHistory", () => {
  it("tracks MRU activation order and prunes closed tabs", () => {
    const mru = createTabMru();
    mru.touch("tab-1");
    mru.touch("tab-2");
    mru.touch("tab-3");
    mru.touch("tab-1");
    expect(mru.order()).toEqual(["tab-1", "tab-3", "tab-2"]);

    mru.remove("tab-3");
    expect(mru.order()).toEqual(["tab-1", "tab-2"]);
  });

  it("validates structured history state and compares tabId for same-format tabs", () => {
    expect(parseNavHistoryState(null)).toBeNull();
    expect(parseNavHistoryState({ kind: "tab", tabId: "", route: "#/fits" })).toBeNull();
    expect(parseNavHistoryState({ kind: "tab", tabId: "tab-1", route: "#/fits" })).toEqual({
      kind: "tab", tabId: "tab-1", route: "#/fits",
    });

    const fits1 = tabHistoryState("tab-1", "#/fits");
    const fits2 = tabHistoryState("tab-2", "#/fits");
    expect(navHistoryStateEquals(fits1, tabHistoryState("tab-1", "#/fits"))).toBe(true);
    expect(navHistoryStateEquals(fits1, fits2)).toBe(false);
    expect(navHistoryStateEquals(homeHistoryState(), homeHistoryState())).toBe(true);
    expect(navHistoryStateEquals(toolHistoryState("#/fits"), fits1)).toBe(false);
  });

  it("suppresses duplicate pushState entries while pushing distinct same-format tabs", () => {
    const hist = makeHistory(homeHistoryState(), "#/");
    expect(commitNavHistory(hist, "push", homeHistoryState(), hist.hash)).toBe(false);
    expect(hist.entries).toHaveLength(1);

    expect(commitNavHistory(hist, "push", tabHistoryState("tab-1", "#/fits"), hist.hash)).toBe(true);
    expect(commitNavHistory(hist, "push", tabHistoryState("tab-1", "#/fits"), hist.hash)).toBe(false);
    expect(commitNavHistory(hist, "push", tabHistoryState("tab-2", "#/fits"), hist.hash)).toBe(true);
    expect(hist.entries).toHaveLength(3);
    expect(hist.entries.map((entry) => entry.state)).toEqual([
      homeHistoryState(),
      tabHistoryState("tab-1", "#/fits"),
      tabHistoryState("tab-2", "#/fits"),
    ]);
  });

  it("restores recent open tabs on Back from Dashboard in exact MRU sequence", () => {
    const openTabs: OpenTabNavInfo[] = [
      { id: "tab-1", route: "#/fits" },
      { id: "tab-2", route: "#/geotiff" },
      { id: "tab-3", route: "#/tables" },
    ];
    const mru = ["tab-3", "tab-2", "tab-1"];

    expect(resolveNavigation({ state: tabHistoryState("tab-3", "#/tables"), hash: "#/tables", openTabs, mruOrder: mru }))
      .toEqual({ action: "tab", tabId: "tab-3" });
    expect(resolveNavigation({ state: tabHistoryState("tab-2", "#/geotiff"), hash: "#/geotiff", openTabs, mruOrder: mru }))
      .toEqual({ action: "tab", tabId: "tab-2" });
    expect(resolveNavigation({ state: tabHistoryState("tab-1", "#/fits"), hash: "#/fits", openTabs, mruOrder: mru }))
      .toEqual({ action: "tab", tabId: "tab-1" });
    expect(resolveNavigation({ state: homeHistoryState(), hash: "#/", openTabs, mruOrder: mru }))
      .toEqual({ action: "home" });
  });

  it("falls back to matching-route or MRU open tab when target tab was closed, else tool launch", () => {
    const openTabs: OpenTabNavInfo[] = [
      { id: "tab-1", route: "#/fits" },
      { id: "tab-4", route: "#/fits" },
      { id: "tab-3", route: "#/tables" },
    ];
    expect(resolveNavigation({
      state: tabHistoryState("tab-2", "#/fits"), hash: "#/fits",
      openTabs, mruOrder: ["tab-4", "tab-3", "tab-1"],
    })).toEqual({ action: "tab", tabId: "tab-4" });

    expect(resolveNavigation({
      state: tabHistoryState("tab-2", "#/geotiff"), hash: "#/geotiff",
      openTabs, mruOrder: ["tab-3", "tab-4", "tab-1"],
    })).toEqual({ action: "tab", tabId: "tab-3" });

    expect(resolveNavigation({
      state: tabHistoryState("tab-2", "#/geotiff"), hash: "#/geotiff",
      openTabs: [], mruOrder: [],
    })).toEqual({ action: "tool", toolId: "geotiff", route: "#/geotiff" });
  });

  it("distinguishes explicit tool launch state from null-state hash fallback", () => {
    const openTabs: OpenTabNavInfo[] = [{ id: "tab-3", route: "#/tables" }];
    expect(resolveNavigation({
      state: toolHistoryState("#/tables"), hash: "#/tables",
      openTabs, mruOrder: ["tab-3"], preferOpenTabOnNullState: true,
    })).toEqual({ action: "tool", toolId: "ecsv", route: "#/tables" });

    expect(resolveNavigation({
      state: null, hash: "#/tables", openTabs, mruOrder: ["tab-3"], preferOpenTabOnNullState: false,
    })).toEqual({ action: "tab", tabId: "tab-3" });

    expect(resolveNavigation({
      state: null, hash: "#/geotiff", openTabs, mruOrder: ["tab-3"], preferOpenTabOnNullState: true,
    })).toEqual({ action: "tab", tabId: "tab-3" });

    expect(resolveNavigation({
      state: null, hash: "#/geotiff", openTabs, mruOrder: ["tab-3"], preferOpenTabOnNullState: false,
    })).toEqual({ action: "tool", toolId: "geotiff", route: "#/geotiff" });
  });

  it("treats matching active views as idempotent for trailing hashchange events", () => {
    expect(isResolutionActive({ action: "home" }, null, { kind: "dashboard" })).toBe(true);
    expect(isResolutionActive({ action: "home" }, "tab-1", { kind: "tool", toolId: "fits" })).toBe(false);
    expect(isResolutionActive({ action: "tab", tabId: "tab-2" }, "tab-2", { kind: "tool", toolId: "geotiff" })).toBe(true);
    expect(isResolutionActive({ action: "tab", tabId: "tab-2" }, "tab-1", { kind: "tool", toolId: "fits" })).toBe(false);
    expect(isResolutionActive({ action: "tool", toolId: "fits", route: "#/fits" }, null, { kind: "tool", toolId: "fits" })).toBe(true);
    expect(isResolutionActive({ action: "tool", toolId: "fits", route: "#/fits" }, "tab-1", { kind: "tool", toolId: "fits" })).toBe(false);
  });
});
