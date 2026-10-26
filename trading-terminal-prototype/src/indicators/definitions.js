import { PRICE_SOURCES, sourceSeries } from "./bars.js";
import { IndicatorError } from "./errors.js";
import { enumParam, intParam, numberParam, timeZoneParam } from "./params.js";
import { createSessionKeyFn } from "./session.js";
import { ema, rma, sma, stdev } from "./series.js";

/**
 * @typedef {ReturnType<typeof import("./bars.js").readBarsAsOf>} Columns
 * @typedef {Object} IndicatorDefinition
 * @property {string} type
 * @property {string} name
 * @property {boolean} overlay Drawn on the price pane.
 * @property {Record<string, import("./params.js").ParamSpec>} params
 * @property {(params: Record<string, any>) => string[]} plotKeys
 * @property {(params: Record<string, any>) => Record<string, number>} warmup
 *   Nominal count of leading nulls per plot, derived from params only.
 * @property {(params: Record<string, any>) => void} [check] Cross-parameter validation.
 * @property {(columns: Columns, params: Record<string, any>) => Record<string, (number|null)[]>} compute
 */

const source = (defaultValue = "close") => enumParam(defaultValue, PRICE_SOURCES);

/** @type {IndicatorDefinition} */
const SMA = {
  type: "SMA",
  name: "Simple Moving Average",
  overlay: true,
  params: { length: intParam(20), source: source() },
  plotKeys: () => ["value"],
  warmup: (p) => ({ value: p.length - 1 }),
  compute: (columns, p) => ({ value: sma(sourceSeries(columns, p.source), p.length) }),
};

/** @type {IndicatorDefinition} */
const EMA = {
  type: "EMA",
  name: "Exponential Moving Average",
  overlay: true,
  params: { length: intParam(20), source: source() },
  plotKeys: () => ["value"],
  warmup: (p) => ({ value: p.length - 1 }),
  compute: (columns, p) => ({ value: ema(sourceSeries(columns, p.source), p.length) }),
};

/** @type {IndicatorDefinition} */
const RSI = {
  type: "RSI",
  name: "Relative Strength Index",
  overlay: false,
  params: { length: intParam(14), source: source() },
  plotKeys: () => ["value"],
  warmup: (p) => ({ value: p.length }),
  compute: (columns, p) => {
    const values = sourceSeries(columns, p.source);
    const gains = values.map((v, i) => (i === 0 ? null : Math.max(v - values[i - 1], 0)));
    const losses = values.map((v, i) => (i === 0 ? null : Math.max(values[i - 1] - v, 0)));
    const up = rma(gains, p.length);
    const down = rma(losses, p.length);
    // 0/0 (no movement in the whole smoothing window) is undefined, so it stays null.
    const value = up.map((u, i) => {
      const d = down[i];
      if (u === null || d === null) return null;
      if (d === 0) return u === 0 ? null : 100;
      if (u === 0) return 0;
      return 100 - 100 / (1 + u / d);
    });
    return { value };
  },
};

/** @type {IndicatorDefinition} */
const BB = {
  type: "BB",
  name: "Bollinger Bands",
  overlay: true,
  params: { length: intParam(20), multiplier: numberParam(2, 0, 100), source: source() },
  plotKeys: () => ["basis", "upper", "lower"],
  warmup: (p) => ({ basis: p.length - 1, upper: p.length - 1, lower: p.length - 1 }),
  compute: (columns, p) => {
    const values = sourceSeries(columns, p.source);
    const basis = sma(values, p.length);
    const deviation = stdev(values, p.length, basis);
    return {
      basis,
      upper: basis.map((b, i) => (b === null ? null : b + p.multiplier * deviation[i])),
      lower: basis.map((b, i) => (b === null ? null : b - p.multiplier * deviation[i])),
    };
  },
};

/** @type {IndicatorDefinition} */
const MACD = {
  type: "MACD",
  name: "Moving Average Convergence Divergence",
  overlay: false,
  params: { fast: intParam(12), slow: intParam(26), signal: intParam(9), source: source() },
  plotKeys: () => ["macd", "signal", "histogram"],
  warmup: (p) => ({ macd: p.slow - 1, signal: p.slow + p.signal - 2, histogram: p.slow + p.signal - 2 }),
  check: (p) => {
    if (p.fast >= p.slow) {
      throw new IndicatorError("INVALID_PARAM", "fast: must be less than slow", { param: "fast", value: p.fast });
    }
  },
  compute: (columns, p) => {
    const values = sourceSeries(columns, p.source);
    const fast = ema(values, p.fast);
    const slow = ema(values, p.slow);
    const macd = slow.map((s, i) => (s === null || fast[i] === null ? null : fast[i] - s));
    const signal = ema(macd, p.signal);
    const histogram = signal.map((s, i) => (s === null ? null : macd[i] - s));
    return { macd, signal, histogram };
  },
};

/** @type {IndicatorDefinition} */
const VOL = {
  type: "VOL",
  name: "Volume",
  overlay: false,
  // maLength 0 disables the moving-average plot.
  params: { maLength: intParam(20, 0) },
  plotKeys: (p) => (p.maLength > 0 ? ["value", "direction", "ma"] : ["value", "direction"]),
  warmup: (p) => (p.maLength > 0 ? { value: 0, direction: 0, ma: p.maLength - 1 } : { value: 0, direction: 0 }),
  compute: (columns, p) => {
    const value = columns.volume.slice();
    // +1 when the bar closed at or above its open, -1 otherwise.
    const direction = columns.close.map((c, i) => (c >= columns.open[i] ? 1 : -1));
    return p.maLength > 0 ? { value, direction, ma: sma(value, p.maLength) } : { value, direction };
  },
};

/** @type {IndicatorDefinition} */
const VWAP = {
  type: "VWAP",
  name: "Volume Weighted Average Price",
  overlay: true,
  params: {
    anchor: enumParam("session", ["session", "cumulative"]),
    source: source("hlc3"),
    timeZone: timeZoneParam("UTC"),
    sessionStartMinute: intParam(0, 0, 1439),
  },
  plotKeys: () => ["value"],
  warmup: () => ({ value: 0 }),
  compute: (columns, p) => {
    const prices = sourceSeries(columns, p.source);
    const sessionKey = p.anchor === "session" ? createSessionKeyFn(p.timeZone, p.sessionStartMinute) : null;
    const value = new Array(columns.count).fill(null);
    let currentKey = null, priceVolume = 0, volume = 0;
    for (let i = 0; i < columns.count; i++) {
      if (sessionKey) {
        const key = sessionKey(columns.time[i]);
        if (key !== currentKey) { currentKey = key; priceVolume = 0; volume = 0; }
      }
      priceVolume += prices[i] * columns.volume[i];
      volume += columns.volume[i];
      // No traded volume yet in this anchor period: VWAP is undefined.
      value[i] = volume > 0 ? priceVolume / volume : null;
    }
    return { value };
  },
};

export const DEFINITIONS = Object.freeze({ SMA, EMA, RSI, BB, MACD, VOL, VWAP });
