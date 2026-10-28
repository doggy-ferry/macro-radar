/**
 * Pure, deterministic series functions for Northstar Script (`ta.*`-style).
 *
 * Inputs:
 * - Numeric series: arrays whose items are finite numbers or `null` ("na").
 * - Condition series: arrays whose items are booleans or `null`.
 * - `length`: integer >= 1; `occurrence`: integer >= 0. Neither is rounded
 *   nor clamped.
 *
 * Every function validates all arguments before computing (series type, then
 * equal lengths, then scalar parameters, then items), returns a new array with
 * the same length as its inputs, never mutates inputs, and reads only bars at
 * or before the bar being computed.
 *
 * Gap rule: a `null` resets every rolling numeric window, so an output needs
 * `length` consecutive values ending at the current bar; `mom`/`roc` never
 * compare across a gap.
 *
 * Complexity: O(n) for everything except `wma` and `variance`, which are
 * O(n * length) (each full window is re-summed for numerical stability).
 */

import { rma as seededRma } from "../indicators/series.js";

/**
 * Codes:
 * - INVALID_SERIES      an argument expected to be a series is not an array
 * - INVALID_VALUE       a series item has the wrong type, is non-finite, or a bar has high < low
 * - LENGTH_MISMATCH     series passed to one call have different lengths
 * - INVALID_LENGTH      `length` is not an integer >= 1
 * - INVALID_OCCURRENCE  `occurrence` is not an integer >= 0
 * - INVALID_REPLACEMENT `nz` replacement is not a finite number
 */
export class SeriesFunctionError extends Error {
  /**
   * @param {"INVALID_SERIES"|"INVALID_VALUE"|"LENGTH_MISMATCH"|"INVALID_LENGTH"|"INVALID_OCCURRENCE"|"INVALID_REPLACEMENT"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "SeriesFunctionError";
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => { throw new SeriesFunctionError(code, message, details); };

function requireSeries(series, argument) {
  if (!Array.isArray(series)) fail("INVALID_SERIES", `${argument} must be an array.`, { argument });
}

function requireSameLength(entries) {
  const expected = entries[0][0].length;
  for (const [series, argument] of entries) {
    if (series.length !== expected) {
      fail("LENGTH_MISMATCH", `${argument} has length ${series.length}; expected ${expected}.`, { argument, length: series.length, expected });
    }
  }
}

function requireLength(length) {
  if (typeof length !== "number" || !Number.isInteger(length) || length < 1) {
    fail("INVALID_LENGTH", "length must be an integer >= 1.", { argument: "length", value: length });
  }
}

// Plain index loop so sparse holes are read as `undefined` and rejected.
function requireNumericItems(series, argument) {
  for (let i = 0; i < series.length; i++) {
    const value = series[i];
    if (value !== null && !(typeof value === "number" && Number.isFinite(value))) {
      fail("INVALID_VALUE", `${argument}[${i}] must be a finite number or null.`, { argument, index: i });
    }
  }
}

function requireConditionItems(series, argument) {
  for (let i = 0; i < series.length; i++) {
    const value = series[i];
    if (value !== null && typeof value !== "boolean") {
      fail("INVALID_VALUE", `${argument}[${i}] must be a boolean or null.`, { argument, index: i });
    }
  }
}

function numericWithLength(source, length) {
  requireSeries(source, "source");
  requireLength(length);
  requireNumericItems(source, "source");
}

/** Rolling sum with a compensated (Neumaier) running total; O(n). */
export function sum(source, length) {
  numericWithLength(source, length);
  const out = new Array(source.length).fill(null);
  let run = 0, total = 0, compensation = 0;
  const add = (value) => {
    const next = total + value;
    compensation += Math.abs(total) >= Math.abs(value) ? (total - next) + value : (value - next) + total;
    total = next;
  };
  for (let i = 0; i < source.length; i++) {
    const value = source[i];
    if (value === null) { run = 0; total = 0; compensation = 0; continue; }
    add(value);
    run++;
    if (run > length) add(-source[i - length]);
    if (run >= length) out[i] = total + compensation;
  }
  return out;
}

/** Linearly weighted moving average; newest bar weight `length`, oldest 1. O(n * length). */
export function wma(source, length) {
  numericWithLength(source, length);
  const out = new Array(source.length).fill(null);
  const denominator = length * (length + 1) / 2;
  let run = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === null) { run = 0; continue; }
    run++;
    if (run < length) continue;
    let weighted = 0;
    for (let k = 0; k < length; k++) weighted += (length - k) * source[i - k];
    out[i] = weighted / denominator;
  }
  return out;
}

/** Wilder's RMA (alpha = 1 / length) seeded with the SMA of the first full window; O(n). */
export function rma(source, length) {
  numericWithLength(source, length);
  return seededRma(source, length);
}

/** Population variance over a rolling window, two-pass per window. O(n * length). */
export function variance(source, length) {
  numericWithLength(source, length);
  const out = new Array(source.length).fill(null);
  let run = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === null) { run = 0; continue; }
    run++;
    if (run < length) continue;
    let total = 0;
    for (let j = i - length + 1; j <= i; j++) total += source[j];
    const mean = total / length;
    let squares = 0;
    for (let j = i - length + 1; j <= i; j++) {
      const deviation = source[j] - mean;
      squares += deviation * deviation;
    }
    out[i] = squares / length;
  }
  return out;
}

/** Calls `compare(current, past)` only when bars i - length .. i are all non-null; O(n). */
function lagged(source, length, compare) {
  numericWithLength(source, length);
  const out = new Array(source.length).fill(null);
  let run = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === null) { run = 0; continue; }
    run++;
    if (run > length) out[i] = compare(source[i], source[i - length]);
  }
  return out;
}

/** source - source[length]. */
export function mom(source, length) {
  return lagged(source, length, (current, past) => current - past);
}

/** 100 * (source - source[length]) / source[length]; null when the past value is 0. */
export function roc(source, length) {
  return lagged(source, length, (current, past) => past === 0 ? null : 100 * (current - past) / past);
}

/**
 * max(high - low, |high - prevClose|, |low - prevClose|). A bar with any null
 * input outputs null and breaks the previous-close chain; the first complete
 * bar after a break (or at the start) is high - low. `close` may lie outside
 * [low, high]. Throws INVALID_VALUE when a complete bar has high < low. O(n).
 */
export function trueRange(high, low, close) {
  requireSeries(high, "high");
  requireSeries(low, "low");
  requireSeries(close, "close");
  requireSameLength([[high, "high"], [low, "low"], [close, "close"]]);
  requireNumericItems(high, "high");
  requireNumericItems(low, "low");
  requireNumericItems(close, "close");
  for (let i = 0; i < high.length; i++) {
    if (high[i] !== null && low[i] !== null && high[i] < low[i]) {
      fail("INVALID_VALUE", `high[${i}] is below low[${i}].`, { argument: "high", index: i });
    }
  }
  const out = new Array(high.length).fill(null);
  let previousClose = null;
  for (let i = 0; i < high.length; i++) {
    const h = high[i], l = low[i], c = close[i];
    if (h === null || l === null || c === null) { previousClose = null; continue; }
    out[i] = previousClose === null
      ? h - l
      : Math.max(h - l, Math.abs(h - previousClose), Math.abs(l - previousClose));
    previousClose = c;
  }
  return out;
}

/** Wilder RMA of trueRange; gaps in the bars reset the average. O(n). */
export function atr(high, low, close, length) {
  requireSeries(high, "high");
  requireSeries(low, "low");
  requireSeries(close, "close");
  requireSameLength([[high, "high"], [low, "low"], [close, "close"]]);
  requireLength(length);
  return seededRma(trueRange(high, low, close), length);
}

/**
 * Bars since the most recent true condition: true => 0, otherwise previous + 1;
 * null before the first true. A null condition counts as false. O(n).
 */
export function barsSince(condition) {
  requireSeries(condition, "condition");
  requireConditionItems(condition, "condition");
  const out = new Array(condition.length).fill(null);
  let count = null;
  for (let i = 0; i < condition.length; i++) {
    if (condition[i] === true) count = 0;
    else if (count !== null) count++;
    out[i] = count;
  }
  return out;
}

/**
 * Source value at the `occurrence`-th most recent bar (0 = latest) at or before
 * the current bar where the condition was true. A null condition counts as
 * false; a true condition may record a null source. `occurrence` defaults to 0
 * when omitted. O(n) time and memory.
 */
export function valueWhen(condition, source, occurrence = 0) {
  requireSeries(condition, "condition");
  requireSeries(source, "source");
  requireSameLength([[condition, "condition"], [source, "source"]]);
  if (typeof occurrence !== "number" || !Number.isInteger(occurrence) || occurrence < 0) {
    fail("INVALID_OCCURRENCE", "occurrence must be an integer >= 0.", { argument: "occurrence", value: occurrence });
  }
  requireConditionItems(condition, "condition");
  requireNumericItems(source, "source");
  const out = new Array(source.length).fill(null);
  const recorded = [];
  for (let i = 0; i < source.length; i++) {
    if (condition[i] === true) recorded.push(source[i]);
    if (recorded.length > occurrence) out[i] = recorded[recorded.length - 1 - occurrence];
  }
  return out;
}

/** Replaces null with `replacement` (finite number, default 0); finite values, including 0 and -0, pass through. O(n). */
export function nz(source, replacement = 0) {
  requireSeries(source, "source");
  if (typeof replacement !== "number" || !Number.isFinite(replacement)) {
    fail("INVALID_REPLACEMENT", "replacement must be a finite number.", { argument: "replacement", value: replacement });
  }
  requireNumericItems(source, "source");
  const out = new Array(source.length);
  for (let i = 0; i < source.length; i++) out[i] = source[i] === null ? replacement : source[i];
  return out;
}
