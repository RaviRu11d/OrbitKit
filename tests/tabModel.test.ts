import { describe, expect, it } from "vitest";
import {
  MAX_OPEN_TABS,
  createTabModel,
  shortenFileName,
  type TabModel,
} from "../src/core/tabModel";

function openNamed(model: TabModel, name: string): string {
  const result = model.open({ fileName: name });
  if (!result.ok) throw new Error(result.notice);
  return result.tab.id;
}

describe("tabModel open/switch ordering", () => {
  it("appends tabs in open order and activates the newest one", () => {
    const model = createTabModel();
    const a = openNamed(model, "a.fits");
    const b = openNamed(model, "b.csv");
    const c = openNamed(model, "c.ecsv");

    expect(model.tabs().map((tab) => tab.fileName)).toEqual([
      "a.fits",
      "b.csv",
      "c.ecsv",
    ]);
    expect(model.tabs().map((tab) => tab.id)).toEqual([a, b, c]);
    expect(model.activeId()).toBe(c);
    expect(model.active()?.fileName).toBe("c.ecsv");

    expect(model.activate(a)).toBe(true);
    expect(model.activeId()).toBe(a);
    expect(model.activate("missing")).toBe(false);
    expect(model.activeId()).toBe(a);

    expect(model.activate(null)).toBe(true);
    expect(model.activeId()).toBeNull();
    expect(model.tabs()).toHaveLength(3);
  });

  it("uses plain-language metadata defaults while a tab loads", () => {
    const model = createTabModel();
    const result = model.open({ fileName: "m31.fits" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tab).toMatchObject({
      label: "m31.fits",
      toolId: null,
      formatLabel: "",
      summary: "",
      status: "loading",
    });
  });
});

describe("tabModel close rules", () => {
  it("keeps the active tab unchanged when closing an inactive tab", () => {
    const model = createTabModel();
    const a = openNamed(model, "a.fits");
    const b = openNamed(model, "b.fits");
    const c = openNamed(model, "c.fits");
    model.activate(b);

    const result = model.close(a);
    expect(result?.closed.id).toBe(a);
    expect(result?.nextActiveId).toBe(b);
    expect(model.activeId()).toBe(b);
    expect(model.tabs().map((tab) => tab.id)).toEqual([b, c]);
  });

  it("selects the right neighbor, else the left neighbor, when closing the active tab", () => {
    const model = createTabModel();
    const a = openNamed(model, "a.fits");
    const b = openNamed(model, "b.fits");
    const c = openNamed(model, "c.fits");
    model.activate(b);

    expect(model.close(b)?.nextActiveId).toBe(c);
    expect(model.activeId()).toBe(c);

    expect(model.close(c)?.nextActiveId).toBe(a);
    expect(model.activeId()).toBe(a);
  });

  it("returns cleanly to no active tab when the last tab closes", () => {
    const model = createTabModel();
    const only = openNamed(model, "solo.fits");
    const result = model.close(only);
    expect(result?.nextActiveId).toBeNull();
    expect(model.activeId()).toBeNull();
    expect(model.active()).toBeNull();
    expect(model.tabs()).toEqual([]);
    expect(model.close("missing")).toBeNull();
  });
});

describe("tabModel limits", () => {
  it("rejects the ninth open with a clear notice and keeps existing tabs", () => {
    const model = createTabModel();
    for (let i = 0; i < MAX_OPEN_TABS; i++) openNamed(model, `file-${i}.fits`);
    expect(model.tabs()).toHaveLength(MAX_OPEN_TABS);
    const activeBefore = model.activeId();

    const ninth = model.open({ fileName: "file-9.fits" });
    expect(ninth.ok).toBe(false);
    if (ninth.ok) return;
    expect(ninth.notice).toContain(String(MAX_OPEN_TABS));
    expect(ninth.notice.toLowerCase()).toContain("close a tab");
    expect(model.tabs()).toHaveLength(MAX_OPEN_TABS);
    expect(model.activeId()).toBe(activeBefore);

    model.close(model.tabs()[0].id);
    expect(model.open({ fileName: "file-9.fits" }).ok).toBe(true);
    expect(model.tabs()).toHaveLength(MAX_OPEN_TABS);
  });
});

describe("tabModel updates and duplicate names", () => {
  it("updates status, format, summary, and tool metadata per tab", () => {
    const model = createTabModel();
    const id = openNamed(model, "kepler.fits");
    expect(model.update(id, {
      status: "ready",
      toolId: "fits",
      formatLabel: "FITS",
      summary: "3 HDUs · 12.4 KB",
    })).toBe(true);
    expect(model.active()).toMatchObject({
      status: "ready",
      toolId: "fits",
      formatLabel: "FITS",
      summary: "3 HDUs · 12.4 KB",
    });
    expect(model.update(id, { status: "error" })).toBe(true);
    expect(model.active()?.status).toBe("error");
    expect(model.update("missing", { status: "ready" })).toBe(false);
  });

  it("keeps two distinct files with the same name as separate tabs", () => {
    const model = createTabModel();
    const first = openNamed(model, "starfield_wcs.fits");
    const second = openNamed(model, "starfield_wcs.fits");
    expect(first).not.toBe(second);
    expect(model.tabs()).toHaveLength(2);
    expect(model.tabs().map((tab) => tab.fileName)).toEqual([
      "starfield_wcs.fits",
      "starfield_wcs.fits",
    ]);
    model.update(first, { summary: "first" });
    model.update(second, { summary: "second" });
    expect(model.tabs().map((tab) => tab.summary)).toEqual(["first", "second"]);
    expect(model.close(second)?.nextActiveId).toBe(first);
  });
});

describe("shortenFileName", () => {
  it("keeps short names and preserves extensions for long ones", () => {
    expect(shortenFileName("tiny.csv")).toBe("tiny.csv");
    const long = shortenFileName("very_long_survey_catalog_2026_ecsv_export.ecsv");
    expect(long.length).toBeLessThanOrEqual(26);
    expect(long.endsWith(".ecsv")).toBe(true);
    expect(long).toContain("…");
  });
});
