/**
 * DOM-free numeric column summaries and equal-width histogram binning.
 * Non-finite values (NaN, +/-Infinity) are treated as missing. Standard
 * deviation is the population value (divide by N), computed with a
 * two-pass, scaled sum so high-offset columns avoid cancellation.
 */

export interface HistogramBin {
  start: number;
  end: number;
  count: number;
}

export interface NumericStats {
  totalCount: number;
  finiteCount: number;
  nullCount: number;
  min: number | null;
  max: number | null;
  mean: number | null;
  std: number | null;
  median: number | null;
  p25: number | null;
  p75: number | null;
  bins: HistogramBin[];
}

const DEFAULT_BINS = 20;
const MAX_BINS = 1_000;

function normalizeBinCount(binCount: number): number {
  if (!Number.isFinite(binCount) || binCount <= 0) return DEFAULT_BINS;
  return Math.min(MAX_BINS, Math.max(1, Math.floor(binCount)));
}

/** Linear-interpolated percentile (R-7) over an ascending finite sample. */
function percentile(sorted: Float64Array, fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.min(sorted.length - 1, lower + 1);
  const weight = position - lower;
  return sorted[lower] * (1 - weight) + sorted[upper] * weight;
}

/** Positive-width single bin for a constant column, safe near +/-MAX_VALUE. */
function constantBin(value: number, count: number): HistogramBin {
  const width = Math.max(1, Math.abs(value) * 1e-6);
  if (value === 0) return { start: 0, end: 1, count };
  if (value > 0) {
    const end = value + width;
    return Number.isFinite(end)
      ? { start: value, end, count }
      : { start: value - width, end: value, count };
  }
  const start = value - width;
  return Number.isFinite(start)
    ? { start, end: value, count }
    : { start: value, end: value + width, count };
}

/** Convex combination that stays finite for opposite-sign extreme bounds. */
function boundary(min: number, max: number, t: number): number {
  if (t <= 0) return min;
  if (t >= 1) return max;
  return min * (1 - t) + max * t;
}

/** Fraction of x inside [min, max], avoiding overflow when max - min does. */
function fractionInRange(x: number, min: number, max: number): number {
  const span = max - min;
  if (Number.isFinite(span)) return (x - min) / span;
  return (x / 2 - min / 2) / (max / 2 - min / 2);
}

export function computeNumericStats(values: ArrayLike<number>, binCount = DEFAULT_BINS): NumericStats {
  const totalCount = values.length;
  let finiteCount = 0;
  let maxAbs = 0;
  for (let i = 0; i < totalCount; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    finiteCount += 1;
    const magnitude = Math.abs(value);
    if (magnitude > maxAbs) maxAbs = magnitude;
  }
  const base = { totalCount, finiteCount, nullCount: totalCount - finiteCount };
  if (finiteCount === 0) {
    return { ...base, min: null, max: null, mean: null, std: null, median: null, p25: null, p75: null, bins: [] };
  }

  const finite = new Float64Array(finiteCount);
  let offset = 0;
  let scaledSum = 0;
  for (let i = 0; i < totalCount; i++) {
    const value = values[i];
    if (!Number.isFinite(value)) continue;
    finite[offset++] = value;
    scaledSum += maxAbs === 0 ? 0 : value / maxAbs;
  }
  const mean = maxAbs === 0 ? 0 : maxAbs * (scaledSum / finiteCount);
  finite.sort();

  // Two-pass variance: sum squared deviations, scaled to prevent overflow.
  let scale = 0;
  let scaledSquares = 0;
  for (let i = 0; i < finiteCount; i++) {
    const deviation = Math.abs(finite[i] - mean);
    if (deviation === 0) continue;
    if (scale < deviation) {
      const ratio = scale / deviation;
      scaledSquares = scaledSquares * ratio * ratio + 1;
      scale = deviation;
    } else {
      const ratio = deviation / scale;
      scaledSquares += ratio * ratio;
    }
  }
  const std = scale * Math.sqrt(scaledSquares / finiteCount);

  const min = finite[0];
  const max = finite[finiteCount - 1];
  const k = normalizeBinCount(binCount);
  let bins: HistogramBin[];
  if (min === max) {
    bins = [constantBin(min, finiteCount)];
  } else {
    const edges = new Array<number>(k + 1);
    for (let i = 0; i <= k; i++) edges[i] = boundary(min, max, i / k);
    edges[0] = min;
    edges[k] = max;
    bins = [];
    for (let i = 0; i < k; i++) bins.push({ start: edges[i], end: edges[i + 1], count: 0 });
    for (let i = 0; i < finiteCount; i++) {
      let bucket = Math.floor(fractionInRange(finite[i], min, max) * k);
      if (!Number.isFinite(bucket) || bucket < 0) bucket = 0;
      if (bucket >= k) bucket = k - 1;
      bins[bucket].count += 1;
    }
  }

  return {
    ...base,
    min,
    max,
    mean,
    std,
    median: percentile(finite, 0.5),
    p25: percentile(finite, 0.25),
    p75: percentile(finite, 0.75),
    bins,
  };
}
