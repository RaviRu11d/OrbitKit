import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW_STATE,
  decodeViewStateHash,
  encodeViewStateHash,
  parseViewStateJson,
  serializeViewStateJson,
  viewStateFromHash,
  type OrbitKitViewState,
  type ViewRoute,
  type ViewTheme,
} from "../src/utils/viewState";

const ROUTES: readonly ViewRoute[] = [
  "#/", "#/fits", "#/tables", "#/parquet", "#/votable", "#/geotiff", "#/hdf5", "#/netcdf",
];
const THEMES: readonly ViewTheme[] = ["dark", "light"];

describe("view-state hash encoding", () => {
  it("always encodes the exact theme alongside the route", () => {
    expect(encodeViewStateHash({ version: 1, route: "#/", theme: "dark" })).toBe(
      "#/?theme=dark",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/fits", theme: "light" })).toBe(
      "#/fits?theme=light",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/tables", theme: "dark" })).toBe(
      "#/tables?theme=dark",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/parquet", theme: "light" })).toBe(
      "#/parquet?theme=light",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/votable", theme: "dark" })).toBe(
      "#/votable?theme=dark",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/geotiff", theme: "light" })).toBe(
      "#/geotiff?theme=light",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/hdf5", theme: "dark" })).toBe(
      "#/hdf5?theme=dark",
    );
    expect(encodeViewStateHash({ version: 1, route: "#/netcdf", theme: "light" })).toBe(
      "#/netcdf?theme=light",
    );
  });

  it("round-trips every route and theme through hash encode/decode", () => {
    for (const route of ROUTES) {
      for (const theme of THEMES) {
        const state: OrbitKitViewState = { version: 1, route, theme };
        expect(decodeViewStateHash(encodeViewStateHash(state))).toEqual({ route, theme });
        expect(viewStateFromHash(encodeViewStateHash(state), theme)).toEqual(state);
      }
    }
  });

  it("reports no theme override unless ?theme= is explicitly valid", () => {
    expect(decodeViewStateHash("#/")).toEqual({ route: "#/" });
    expect(decodeViewStateHash("#/fits")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("#/tables/")).toEqual({ route: "#/tables" });
    expect(decodeViewStateHash("#/parquet/")).toEqual({ route: "#/parquet" });
    expect(decodeViewStateHash("#/geotiff")).toEqual({ route: "#/geotiff" });
    expect(decodeViewStateHash("#/hdf5/")).toEqual({ route: "#/hdf5" });
    expect(decodeViewStateHash("#/netcdf")).toEqual({ route: "#/netcdf" });
    expect(decodeViewStateHash("#/votable?theme=light")).toEqual({
      route: "#/votable",
      theme: "light",
    });
    expect(decodeViewStateHash("#/fits?theme=dark")).toEqual({
      route: "#/fits",
      theme: "dark",
    });
    expect(decodeViewStateHash("#/fits?theme=light")).toEqual({
      route: "#/fits",
      theme: "light",
    });
  });

  it("ignores unknown, invalid, malformed, and duplicate params without throwing", () => {
    expect(decodeViewStateHash("#/fits?theme=neon")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("#/fits?theme=")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("#/fits?x=1&theme=light")).toEqual({
      route: "#/fits",
      theme: "light",
    });
    expect(decodeViewStateHash("#/fits?theme=neon&theme=light")).toEqual({
      route: "#/fits",
      theme: "light",
    });
    expect(decodeViewStateHash("#/fits?theme=%E0%A4%A")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("#/fits?theme=light%20")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("#/unknown?theme=light")).toEqual({
      route: "#/",
      theme: "light",
    });
    expect(decodeViewStateHash("#/fits?THEME=light")).toEqual({ route: "#/fits" });
    expect(decodeViewStateHash("")).toEqual({ route: "#/" });
    expect(decodeViewStateHash("#/fits?theme")).toEqual({ route: "#/fits" });
  });

  it("keeps the fallback theme when the hash has no explicit theme", () => {
    expect(viewStateFromHash("#/fits", "light")).toEqual({
      version: 1,
      route: "#/fits",
      theme: "light",
    });
    expect(viewStateFromHash("#/fits?theme=dark", "light")).toEqual({
      version: 1,
      route: "#/fits",
      theme: "dark",
    });
  });
});

describe("view-state JSON serialize/parse", () => {
  it("serializes only the three allowed fields and round-trips", () => {
    const state: OrbitKitViewState = { version: 1, route: "#/tables", theme: "light" };
    const json = serializeViewStateJson(state);
    expect(JSON.parse(json)).toEqual({ version: 1, route: "#/tables", theme: "light" });
    expect(parseViewStateJson(json)).toEqual({ ok: true, state });
  });

  it("accepts the newer tool routes", () => {
    for (const route of ["#/parquet", "#/votable", "#/geotiff", "#/hdf5", "#/netcdf", "#/tables"] as const) {
      const state: OrbitKitViewState = { version: 1, route, theme: "dark" };
      expect(parseViewStateJson(serializeViewStateJson(state))).toEqual({ ok: true, state });
    }
  });

  it("accepts whitespace around valid JSON", () => {
    const raw = ' \n { "version": 1, "route": "#/fits", "theme": "dark" } \n ';
    expect(parseViewStateJson(raw)).toEqual({
      ok: true,
      state: { version: 1, route: "#/fits", theme: "dark" },
    });
  });

  it("rejects malformed JSON with a plain-language error", () => {
    const result = parseViewStateJson("{not json");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/not valid JSON/i);
  });

  it("rejects non-objects, arrays, null, and data-carrying extra fields", () => {
    const cases: Array<[string, RegExp]> = [
      ["[]", /JSON object/i],
      ["null", /JSON object/i],
      ['"#/fits"', /JSON object/i],
      ["42", /JSON object/i],
      ['{"version":1,"route":"#/fits","theme":"dark","fileName":"secret.fits"}', /unsupported field/i],
      ['{"version":1,"route":"#/fits","theme":"dark","contents":"AAAA"}', /unsupported field/i],
      ['{"version":1,"route":"#/fits","theme":"dark","__proto__":{}}', /unsupported field/i],
    ];
    for (const [raw, pattern] of cases) {
      const result = parseViewStateJson(raw);
      expect(result.ok, raw).toBe(false);
      if (!result.ok) expect(result.error).toMatch(pattern);
    }
  });

  it("validates version, route, and theme strictly with plain-language errors", () => {
    const cases: Array<[string, RegExp]> = [
      ['{"version":2,"route":"#/fits","theme":"dark"}', /version must be 1/i],
      ['{"route":"#/fits","theme":"dark"}', /version must be 1/i],
      ['{"version":"1","route":"#/fits","theme":"dark"}', /version must be 1/i],
      ['{"version":1,"route":"#/unknown","theme":"dark"}', /Route must be/i],
      ['{"version":1,"route":"fits","theme":"dark"}', /Route must be/i],
      ['{"version":1,"theme":"dark"}', /Route must be/i],
      ['{"version":1,"route":"#/fits","theme":"blue"}', /Theme must be/i],
      ['{"version":1,"route":"#/fits"}', /Theme must be/i],
    ];
    for (const [raw, pattern] of cases) {
      const result = parseViewStateJson(raw);
      expect(result.ok, raw).toBe(false);
      if (!result.ok) expect(result.error).toMatch(pattern);
    }
  });

  it("has safe default state independent of the encoding format", () => {
    expect(DEFAULT_VIEW_STATE).toEqual({ version: 1, route: "#/", theme: "dark" });
  });
});
