import { describe, expect, it } from "vitest";
import { buildPlotSvg, escapeXml } from "../src/utils/plotSvgExport";
import type { PlotSvgOptions } from "../src/utils/plotSvgExport";
import { computePlotRect, computeRenderStride, dataToCanvas } from "../src/utils/plotMath";
import type { PlotBounds, PlotRect } from "../src/utils/plotMath";

const bounds: PlotBounds = { xMin: 0, xMax: 10, yMin: 0, yMax: 10 };
const rect: PlotRect = computePlotRect(1200, 750);

function options(overrides: Partial<PlotSvgOptions> = {}): PlotSvgOptions {
  return {
    mode: "scatter", bounds, xLabel: "X", yLabel: "Y",
    xs: [], ys: [], ...overrides,
  };
}

/** Mirrors num() in plotSvgExport so expected path data matches rendered output. */
function fmt(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function pathData(svg: string, className: string): string {
  const match = svg.match(new RegExp(`class="${className}" d="([^"]*)"`));
  return match ? match[1] : "";
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const TAG_RE = /<(\/)?([A-Za-z][A-Za-z0-9-]*)((?:\s+[A-Za-z0-9._:-]+="[^"]*")*)\s*(\/)?>/g;
const RAW_AMP_RE = /&(?![A-Za-z][A-Za-z0-9]*;|#\d+;|#x[0-9a-fA-F]+;)/;

/** Lightweight well-formedness check: balanced tags, no raw < or unescaped & outside entities. */
function assertWellFormedXml(svg: string): void {
  const stack: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(svg)) !== null) {
    const between = svg.slice(cursor, match.index);
    cursor = TAG_RE.lastIndex;
    expect(between).not.toContain("<");
    expect(between).not.toMatch(RAW_AMP_RE);
    const [, closing, name, attrs, selfClose] = match;
    expect(attrs).not.toContain("<");
    expect(attrs).not.toMatch(RAW_AMP_RE);
    if (closing) {
      expect(stack.pop(), `closing tag </${name}> does not match open tag`).toBe(name);
    } else if (selfClose !== "/") {
      stack.push(name);
    }
  }
  expect(stack, "unclosed tags remain").toEqual([]);
  const tail = svg.slice(cursor);
  expect(tail).not.toContain("<");
  expect(tail).not.toMatch(RAW_AMP_RE);
}

describe("buildPlotSvg document structure", () => {
  it("emits a standalone svg document with default 1200x750 dimensions", () => {
    const svg = buildPlotSvg(options());
    expect(svg.startsWith(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 750" width="1200" height="750">',
    )).toBe(true);
    expect(svg.trimEnd().endsWith("</svg>")).toBe(true);
    assertWellFormedXml(svg);
  });

  it("honours custom dimensions and falls back on invalid ones", () => {
    const svg = buildPlotSvg(options({ width: 800, height: 600 }));
    expect(svg).toContain('viewBox="0 0 800 600"');
    expect(svg).toContain('width="800" height="600"');
    const bad = buildPlotSvg(options({ width: 0, height: Number.NaN }));
    expect(bad).toContain('viewBox="0 0 1200 750"');
  });

  it("includes axis labels, escaped title, and a clip path for plotted geometry", () => {
    const svg = buildPlotSvg(options({
      title: 'Rate & <count> "raw"', xLabel: "time (s)", yLabel: "flux",
      xs: [1, 2], ys: [3, 4],
    }));
    expect(svg).toContain("time (s)");
    expect(svg).toContain("flux");
    expect(svg).toContain("Rate &amp; &lt;count&gt; &quot;raw&quot;");
    expect(svg).not.toContain("Rate & <count>");
    const clip = `<rect x="${fmt(rect.x)}" y="${fmt(rect.y)}" width="${fmt(rect.w)}" height="${fmt(rect.h)}" />`;
    expect(svg).toContain(`<clipPath id="plot-clip">${clip}</clipPath>`);
    expect(svg).toContain('<g clip-path="url(#plot-clip)">');
    assertWellFormedXml(svg);
  });
});

describe("buildPlotSvg geometry", () => {
  it("places scatter markers at data-to-canvas positions", () => {
    const svg = buildPlotSvg(options({ xs: [2, 8], ys: [3, 7] }));
    const d = pathData(svg, "plot-points");
    for (const [x, y] of [[2, 3], [8, 7]] as const) {
      const { px, py } = dataToCanvas(x, y, bounds, rect);
      expect(d).toContain(`M${fmt(px - 2)} ${fmt(py - 2)}h4v4h-4Z`);
    }
  });

  it("skips non-finite scatter points", () => {
    const svg = buildPlotSvg(options({ xs: [1, NaN, 3], ys: [1, 2, NaN] }));
    expect(countOccurrences(pathData(svg, "plot-points"), "h4v4h-4Z")).toBe(1);
  });

  it("filters non-positive values on log axes", () => {
    const svg = buildPlotSvg(options({
      xScale: "log", yScale: "log",
      bounds: { xMin: 1, xMax: 100, yMin: 1, yMax: 100 },
      xs: [1, -5, 10], ys: [1, 1, 0],
    }));
    expect(countOccurrences(pathData(svg, "plot-points"), "h4v4h-4Z")).toBe(1);
  });

  it("breaks line paths at invalid points", () => {
    const svg = buildPlotSvg(options({
      mode: "line", xs: [0, 1, 2, 3], ys: [0, NaN, 2, 3],
    }));
    const d = pathData(svg, "plot-series");
    expect(d.startsWith("M")).toBe(true);
    expect(countOccurrences(d, "M")).toBe(2);
    expect(countOccurrences(d, "L")).toBe(1);
  });

  it("breaks line paths at non-positive values on log axes", () => {
    const svg = buildPlotSvg(options({
      mode: "line", xScale: "log", yScale: "log",
      bounds: { xMin: 1, xMax: 10, yMin: 1, yMax: 100 },
      xs: [1, 2, 3], ys: [10, -5, 100],
    }));
    const d = pathData(svg, "plot-series");
    expect(countOccurrences(d, "M")).toBe(2);
    expect(countOccurrences(d, "L")).toBe(0);
  });

  it("draws error bars with caps when errors are supplied", () => {
    const svg = buildPlotSvg(options({ xs: [5], ys: [5], errs: [2] }));
    const d = pathData(svg, "plot-error-bars");
    expect(d).not.toBe("");
    const top = dataToCanvas(5, 7, bounds, rect);
    const bottom = dataToCanvas(5, 3, bounds, rect);
    expect(d).toContain(`M${fmt(top.px)} ${fmt(top.py)}L${fmt(bottom.px)} ${fmt(bottom.py)}`);
    expect(d).toContain(`M${fmt(bottom.px - 3)} ${fmt(bottom.py)}h6M${fmt(top.px - 3)} ${fmt(top.py)}h6`);
  });

  it("omits error bars when errors are null", () => {
    const svg = buildPlotSvg(options({ xs: [5], ys: [5], errs: null }));
    expect(svg).not.toContain("plot-error-bars");
  });

  it("draws one bar per non-empty histogram bin", () => {
    const svg = buildPlotSvg(options({
      mode: "histogram",
      bins: [
        { start: 0, end: 1, count: 2 },
        { start: 1, end: 2, count: 0 },
        { start: 2, end: 3, count: 1 },
      ],
    }));
    const d = pathData(svg, "plot-bars");
    expect(countOccurrences(d, "Z")).toBe(2);
    expect(d).toContain(`V${fmt(rect.y + rect.h)}`);
  });

  it("draws histogram bars down to the log baseline", () => {
    const svg = buildPlotSvg(options({
      mode: "histogram", yScale: "log",
      bounds: { xMin: 1, xMax: 3, yMin: 0.5, yMax: 10 },
      bins: [{ start: 1, end: 2, count: 5 }],
    }));
    const d = pathData(svg, "plot-bars");
    expect(countOccurrences(d, "Z")).toBe(1);
    expect(d).toContain(`V${fmt(rect.y + rect.h)}`);
  });

  it("skips histogram bars when the log y axis has no positive floor", () => {
    const svg = buildPlotSvg(options({
      mode: "histogram", yScale: "log",
      bounds: { xMin: 0, xMax: 3, yMin: 0, yMax: 2 },
      bins: [{ start: 0, end: 1, count: 2 }],
    }));
    expect(svg).not.toContain("plot-bars");
  });
});

describe("buildPlotSvg large-table stride", () => {
  it("samples points with computeRenderStride instead of drawing every row", () => {
    const n = 100001;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      xs[i] = (i % 100) + 0.5;
      ys[i] = (i % 100) + 0.5;
    }
    const svg = buildPlotSvg(options({
      bounds: { xMin: 0, xMax: 100, yMin: 0, yMax: 100 },
      xs, ys,
    }));
    const stride = computeRenderStride(n);
    const expectedMarkers = Math.ceil(n / stride);
    expect(stride).toBe(3);
    expect(countOccurrences(pathData(svg, "plot-points"), "h4v4h-4Z")).toBe(expectedMarkers);
    expect(expectedMarkers).toBeLessThan(n / 2);
  });
});