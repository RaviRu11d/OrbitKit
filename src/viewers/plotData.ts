/**
 * Table plot data controller: lazy column/error fetching with stale-request
 * token guards, caching, histogram stats, log-safe bounds and stride.
 */
import type { TableColumnMeta, TableDataSource } from "../core/tableTypes";
import { computeNumericStats, type HistogramBin } from "../utils/tableStats";
import { computeRenderStride, type PlotBounds } from "../utils/plotMath";
import {
  computeScaledBounds, countValidPairs, padRange, type AxisScale,
} from "../utils/plotScale";
import type { PlotMode } from "./plotRenderer";

export interface PlotDataConfig {
  xCol: TableColumnMeta;
  yCol: TableColumnMeta;
  mode: PlotMode;
  xScale: AxisScale;
  yScale: AxisScale;
  errCol: TableColumnMeta | null;
  binCount: number;
}
export interface PlotDataState {
  xs: Float64Array | null; ys: Float64Array | null; errs: Float64Array | null;
  bins: HistogramBin[];
  bounds: PlotBounds | null; initialBounds: PlotBounds | null;
  finiteCount: number; skippedLog: number; stride: number;
  loading: boolean; errLoading: boolean;
  statusError: string | null; loadError: string | null;
}
export interface PlotDataCallbacks {
  onChange(): void;
  onErrColumnFailed(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function computeHistogramPlot(
  xs: Float64Array, binCount: number, yScale: AxisScale,
): { bins: HistogramBin[]; bounds: PlotBounds | null; finiteCount: number } {
  const stats = computeNumericStats(xs, binCount);
  if (stats.finiteCount === 0 || stats.bins.length === 0) {
    return { bins: [], bounds: null, finiteCount: stats.finiteCount };
  }
  const bins = stats.bins, first = bins[0], last = bins[bins.length - 1];
  const xRange = padRange(first.start, last.end, "linear", 0.03);
  let maxCount = 1;
  for (const bin of bins) if (bin.count > maxCount) maxCount = bin.count;
  const yRange = yScale === "log" ? padRange(0.5, maxCount, "log", 0.05) : null;
  const yMin = yRange === null ? 0 : yRange[0];
  const yMax = yRange === null ? maxCount * 1.05 : yRange[1];
  if (xRange === null) return { bins, bounds: null, finiteCount: stats.finiteCount };
  return { bins, bounds: { xMin: xRange[0], xMax: xRange[1], yMin, yMax }, finiteCount: stats.finiteCount };
}

export class PlotDataController {
  readonly state: PlotDataState = {
    xs: null, ys: null, errs: null, bins: [], bounds: null, initialBounds: null,
    finiteCount: 0, skippedLog: 0, stride: 1,
    loading: false, errLoading: false, statusError: null, loadError: null,
  };
  private readonly source: TableDataSource;
  private readonly callbacks: PlotDataCallbacks;
  private readonly cache = new Map<number, Float64Array>();
  private config: PlotDataConfig | null = null;
  private requestSeq = 0;
  private errSeq = 0;

  constructor(source: TableDataSource, callbacks: PlotDataCallbacks) {
    this.source = source;
    this.callbacks = callbacks;
  }

  setConfig(config: PlotDataConfig): void {
    this.config = config;
  }

  setStatusError(message: string | null): void {
    this.state.statusError = message;
  }

  cancel(): void {
    this.requestSeq += 1;
    this.errSeq += 1;
    this.state.loading = false;
    this.state.errLoading = false;
  }

  clearErrorLoad(): void {
    this.errSeq += 1;
    this.state.errs = null;
    this.state.errLoading = false;
  }

  /** Loads the base X (+Y for scatter/line) columns, then optional error column. */
  load(): void {
    const config = this.config;
    if (config === null) return;
    const seq = ++this.requestSeq;
    this.errSeq += 1;
    const state = this.state;
    state.loading = true; state.errLoading = false;
    state.statusError = null; state.loadError = null;
    state.xs = null; state.ys = null; state.errs = null; state.bins = [];
    state.bounds = null; state.initialBounds = null;
    state.finiteCount = 0; state.skippedLog = 0; state.stride = 1;
    this.callbacks.onChange();
    const needY = config.mode !== "histogram";
    const jobs: Array<Promise<Float64Array>> = [this.getColumn(config.xCol.index)];
    if (needY) jobs.push(this.getColumn(config.yCol.index));
    Promise.all(jobs).then(
      ([xValues, yValues]) => {
        if (seq !== this.requestSeq) return;
        state.xs = xValues;
        state.ys = needY ? yValues : null;
        state.loading = false;
        const current = this.config;
        if (current === null) return;
        this.recompute();
        this.callbacks.onChange();
        if (current.mode !== "histogram" && current.errCol !== null) this.loadErrors();
      },
      (error: unknown) => {
        if (seq !== this.requestSeq) return;
        state.loading = false;
        const message = messageOf(error);
        if (message !== "superseded") state.loadError = `Could not load columns: ${message}`;
        this.callbacks.onChange();
      },
    );
  }

  /** Recomputes bounds/stats from cached columns with the current config. */
  refresh(): void {
    if (this.config === null) return;
    this.state.statusError = null;
    this.recompute();
    this.callbacks.onChange();
  }

  /** Lazily fetches only the selected Y error column with a stale-request guard. */
  loadErrors(): void {
    const config = this.config;
    if (config === null || config.mode === "histogram" || config.errCol === null) return;
    const seq = ++this.errSeq;
    const state = this.state;
    state.errs = null;
    state.errLoading = true;
    state.statusError = null;
    this.callbacks.onChange();
    this.getColumn(config.errCol.index).then(
      (values) => {
        if (seq !== this.errSeq) return;
        state.errs = values;
        state.errLoading = false;
        this.recompute();
        this.callbacks.onChange();
      },
      (error: unknown) => {
        if (seq !== this.errSeq) return;
        state.errs = null;
        state.errLoading = false;
        state.statusError = `Could not load error column: ${messageOf(error)}`;
        this.callbacks.onErrColumnFailed();
        this.recompute();
        this.callbacks.onChange();
      },
    );
  }

  private getColumn(index: number): Promise<Float64Array> {
    const cached = this.cache.get(index);
    if (cached !== undefined) return Promise.resolve(cached);
    return this.source.getColumn(index).then((values) => {
      this.cache.set(index, values);
      return values;
    });
  }

  private recompute(): void {
    const config = this.config;
    if (config === null) return;
    const state = this.state;
    if (config.mode === "histogram" || config.errCol === null) state.errs = null;
    if (config.mode === "histogram") {
      state.stride = 1;
      state.skippedLog = 0;
      if (state.xs === null) {
        state.bins = []; state.bounds = null; state.initialBounds = null; state.finiteCount = 0;
        return;
      }
      const result = computeHistogramPlot(state.xs, config.binCount, config.yScale);
      state.bins = result.bins;
      state.bounds = result.bounds;
      state.finiteCount = result.finiteCount;
      state.initialBounds = result.bounds === null ? null : { ...result.bounds };
      return;
    }
    state.bins = [];
    if (state.xs === null || state.ys === null) {
      state.bounds = null; state.initialBounds = null;
      state.finiteCount = 0; state.skippedLog = 0; state.stride = 1;
      return;
    }
    const counts = countValidPairs(state.xs, state.ys, config.xScale, config.yScale);
    state.finiteCount = counts.valid;
    state.skippedLog = counts.skippedLog;
    state.stride = computeRenderStride(Math.min(state.xs.length, state.ys.length));
    state.bounds = computeScaledBounds(state.xs, state.ys, {
      xScale: config.xScale, yScale: config.yScale,
      errs: config.errCol !== null ? state.errs : null,
    });
    state.initialBounds = state.bounds === null ? null : { ...state.bounds };
  }
}
