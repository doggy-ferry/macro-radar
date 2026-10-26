import { IndicatorError } from "./errors.js";

const PRICE_FIELDS = ["open", "high", "low", "close"];

/**
 * Validates `asOf`. `undefined` and `null` mean "no cut-off".
 * @param {unknown} asOf
 * @returns {number} Inclusive cut-off in epoch milliseconds.
 */
export function normalizeAsOf(asOf) {
  if (asOf === undefined || asOf === null) return Infinity;
  if (typeof asOf !== "number" || !Number.isFinite(asOf)) {
    throw new IndicatorError("INVALID_AS_OF", "asOf must be a finite epoch-millisecond number", { asOf });
  }
  return asOf;
}

/**
 * Copies the bars at or before `asOf` into column arrays.
 *
 * Read guarantee: OHLCV fields of bars after `asOf` are never read. To locate
 * the boundary the scan reads `time` of the first bar after `asOf` and stops;
 * no later bar is touched at all.
 *
 * @param {unknown} bars
 * @param {number} asOf Normalized inclusive cut-off.
 * @returns {{ length: number, count: number, time: number[], open: number[], high: number[], low: number[], close: number[], volume: number[] }}
 */
export function readBarsAsOf(bars, asOf) {
  if (!Array.isArray(bars)) throw new IndicatorError("INVALID_BARS", "bars must be an array");
  const columns = { length: bars.length, count: 0, time: [], open: [], high: [], low: [], close: [], volume: [] };
  let previousTime = -Infinity;
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index];
    if (bar === null || typeof bar !== "object") {
      throw new IndicatorError("INVALID_BARS", `bar ${index} is not an object`, { index });
    }
    const time = bar.time;
    if (typeof time !== "number" || !Number.isFinite(time)) {
      throw new IndicatorError("INVALID_BARS", `bar ${index} has a non-finite time`, { index });
    }
    if (time <= previousTime) {
      throw new IndicatorError("INVALID_BARS", `bar ${index} time is not strictly ascending`, { index });
    }
    if (time > asOf) break;
    previousTime = time;
    for (const field of PRICE_FIELDS) {
      const value = bar[field];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new IndicatorError("INVALID_BARS", `bar ${index} has a non-finite ${field}`, { index, field });
      }
      columns[field].push(value);
    }
    const volume = bar.volume;
    if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0) {
      throw new IndicatorError("INVALID_BARS", `bar ${index} has an invalid volume`, { index, field: "volume" });
    }
    columns.volume.push(volume);
    columns.time.push(time);
    columns.count++;
  }
  return columns;
}

/**
 * Builds a price source series from column arrays.
 * @param {ReturnType<typeof readBarsAsOf>} columns
 * @param {string} source
 * @returns {number[]}
 */
export function sourceSeries(columns, source) {
  const { open, high, low, close, count } = columns;
  switch (source) {
    case "open": case "high": case "low": case "close": case "volume":
      return columns[source];
    case "hl2": return Array.from({ length: count }, (_, i) => (high[i] + low[i]) / 2);
    case "hlc3": return Array.from({ length: count }, (_, i) => (high[i] + low[i] + close[i]) / 3);
    case "ohlc4": return Array.from({ length: count }, (_, i) => (open[i] + high[i] + low[i] + close[i]) / 4);
    default: throw new IndicatorError("INVALID_PARAM", `unknown source "${source}"`, { param: "source" });
  }
}

export const PRICE_SOURCES = Object.freeze(["open", "high", "low", "close", "hl2", "hlc3", "ohlc4"]);
