import { BarStoreError } from "./errors.js";

/**
 * @typedef {Object} GapReport
 * @property {number} afterTime  Time of the last bar before the gap.
 * @property {number} beforeTime Time of the first bar after the gap.
 * @property {number} durationMs beforeTime - afterTime.
 * @property {number} missingBars Grid slots strictly between the two bars.
 * @property {boolean} aligned   Whether durationMs is a whole multiple of timeframeMs.
 */

/**
 * @param {unknown} timeframeMs
 * @returns {number}
 */
export function normalizeTimeframeMs(timeframeMs) {
  if (timeframeMs === undefined || timeframeMs === null) {
    throw new BarStoreError("MISSING_TIMEFRAME", "gap detection requires an explicit timeframeMs");
  }
  if (!Number.isSafeInteger(timeframeMs) || timeframeMs <= 0) {
    throw new BarStoreError("INVALID_TIMEFRAME", "timeframeMs must be a positive safe integer", { timeframeMs });
  }
  return timeframeMs;
}

/**
 * Report for the interval between two consecutive bar times, or null when the
 * bars are adjacent. Gaps are reported only; no bars are ever synthesised.
 *
 * @param {number} afterTime
 * @param {number} beforeTime
 * @param {number} timeframeMs Normalized timeframe.
 * @returns {Readonly<GapReport>|null}
 */
export function gapBetween(afterTime, beforeTime, timeframeMs) {
  const durationMs = beforeTime - afterTime;
  if (durationMs <= timeframeMs) return null;
  return Object.freeze({
    afterTime,
    beforeTime,
    durationMs,
    missingBars: Math.ceil(durationMs / timeframeMs) - 1,
    aligned: durationMs % timeframeMs === 0,
  });
}

/**
 * Finds every gap larger than one timeframe between consecutive bars.
 * Exchange closures (nights, weekends, holidays) are reported like any other
 * gap; session-aware filtering is the caller's decision.
 *
 * @param {ReadonlyArray<{ time: number }>} bars Strictly ascending by time.
 * @param {number} timeframeMs
 * @returns {Readonly<GapReport>[]}
 */
export function detectGaps(bars, timeframeMs) {
  const tf = normalizeTimeframeMs(timeframeMs);
  if (!Array.isArray(bars)) throw new BarStoreError("INVALID_BARS", "bars must be an array");
  const gaps = [];
  for (let index = 1; index < bars.length; index++) {
    const previous = bars[index - 1]?.time;
    const current = bars[index]?.time;
    if (!Number.isFinite(previous) || !Number.isFinite(current) || current <= previous) {
      throw new BarStoreError("INVALID_BARS", `bar ${index} time is not strictly ascending`, { index });
    }
    const gap = gapBetween(previous, current, tf);
    if (gap) gaps.push(gap);
  }
  return gaps;
}
