import { BarStoreError } from "./errors.js";
import { gapBetween, detectGaps, normalizeTimeframeMs } from "./gaps.js";
import { sameBar, validateBar } from "./validate.js";

/**
 * @typedef {import("../model/types.js").Bar} Bar
 * @typedef {import("./gaps.js").GapReport} GapReport
 *
 * @typedef {Object} RejectedBar
 * @property {number} index  Position in the merge input array.
 * @property {string} reason One of REJECT_REASONS.
 * @property {string} [field]
 * @property {number} [time] Present when the time itself was valid.
 *
 * @typedef {Object} MergeResult
 * @property {number} version     Store version after the merge.
 * @property {number} added       New timestamps inserted.
 * @property {number} replaced    Existing timestamps whose values changed.
 * @property {number} unchanged   Existing timestamps re-sent with identical values.
 * @property {number} duplicates  Input bars superseded by a later bar with the same time in the same batch.
 * @property {ReadonlyArray<Readonly<RejectedBar>>} rejected
 * @property {ReadonlyArray<Readonly<GapReport>>|null} gaps Gaps bordering an added bar; null when the store has no timeframeMs.
 */

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {number|undefined}
 */
function optionalTime(value, name) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new BarStoreError("INVALID_RANGE", `${name} must be a finite epoch-millisecond number`, { [name]: value });
  }
  return value;
}

/** First index whose time is >= target. */
function lowerBound(bars, target) {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose time is > target. */
function upperBound(bars, target) {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * In-memory OHLCV series for one series key. Bars are kept as frozen copies in
 * strictly ascending time order. The store only holds bars it was given: it
 * never synthesises, interpolates, or fills missing bars. Gaps are reported.
 *
 * Every returned array is a fresh array of frozen bars, so callers cannot
 * mutate internal state, and later merges never change previously returned data.
 */
export class BarStore {
  /** @type {Bar[]} */
  #bars = [];
  #version = 0;
  /** @type {number|null} */
  #timeframeMs = null;

  /**
   * @param {{ timeframeMs?: number|null }} [options] Explicit bar spacing used for gap reports.
   */
  constructor(options = {}) {
    if (options === null || typeof options !== "object") {
      throw new BarStoreError("INVALID_OPTION", "options must be an object");
    }
    if (options.timeframeMs !== undefined && options.timeframeMs !== null) {
      this.#timeframeMs = normalizeTimeframeMs(options.timeframeMs);
    }
  }

  /** Increments once for every merge that changes stored data. */
  get version() {
    return this.#version;
  }

  get length() {
    return this.#bars.length;
  }

  /** @returns {number|null} */
  get timeframeMs() {
    return this.#timeframeMs;
  }

  /** @returns {Readonly<{ from: number, to: number }>|null} */
  range() {
    const bars = this.#bars;
    if (bars.length === 0) return null;
    return Object.freeze({ from: bars[0].time, to: bars[bars.length - 1].time });
  }

  /**
   * Validates and merges bars in any order (older pages, newer pages, or
   * overlapping updates). Within one batch the last bar for a timestamp wins;
   * against stored data a valid incoming bar replaces the stored one. Invalid
   * bars are rejected and never replace stored bars. The input array and its
   * bars are not modified. The merge is atomic: on a thrown error nothing changes.
   *
   * @param {ReadonlyArray<unknown>} bars
   * @returns {Readonly<MergeResult>}
   */
  merge(bars) {
    if (!Array.isArray(bars)) throw new BarStoreError("INVALID_BARS", "bars must be an array");
    const rejected = [];
    /** @type {Map<number, Bar>} */
    const incoming = new Map();
    let duplicates = 0;
    for (let index = 0; index < bars.length; index++) {
      const result = validateBar(bars[index]);
      if (!result.ok) {
        const report = { index, reason: result.reason };
        if (result.field !== undefined) report.field = result.field;
        if (result.time !== undefined) report.time = result.time;
        rejected.push(Object.freeze(report));
        continue;
      }
      if (incoming.has(result.bar.time)) duplicates++;
      incoming.set(result.bar.time, result.bar);
    }
    const batch = [...incoming.values()].sort((a, b) => a.time - b.time);

    const { merged, addedIndexes, replaced, unchanged } = this.#mergeSorted(batch);
    const added = addedIndexes.length;
    if (added > 0 || replaced > 0) {
      this.#bars = merged;
      this.#version++;
    }

    let gaps = null;
    if (this.#timeframeMs !== null) gaps = Object.freeze(this.#gapsAround(addedIndexes));

    return Object.freeze({
      version: this.#version,
      added,
      replaced,
      unchanged,
      duplicates,
      rejected: Object.freeze(rejected),
      gaps,
    });
  }

  /**
   * Bars with from <= time <= min(to, asOf). All bounds are inclusive and
   * optional. Bars after `asOf` are never included.
   *
   * @param {{ from?: number|null, to?: number|null, asOf?: number|null }} [options]
   * @returns {Readonly<Bar>[]}
   */
  slice(options = {}) {
    const [lo, hi] = this.#bounds(options);
    return this.#bars.slice(lo, hi);
  }

  /**
   * Gaps between consecutive bars inside the same window as `slice`. Uses
   * `options.timeframeMs`, else the store's timeframe; throws MISSING_TIMEFRAME
   * when neither is given. Gaps are reports only; no bars are created.
   *
   * @param {{ from?: number|null, to?: number|null, asOf?: number|null, timeframeMs?: number|null }} [options]
   * @returns {Readonly<GapReport>[]}
   */
  gaps(options = {}) {
    const [lo, hi] = this.#bounds(options);
    const timeframeMs = options.timeframeMs ?? this.#timeframeMs;
    return detectGaps(this.#bars.slice(lo, hi), timeframeMs);
  }

  #bounds(options) {
    if (options === null || typeof options !== "object") {
      throw new BarStoreError("INVALID_OPTION", "options must be an object");
    }
    const from = optionalTime(options.from, "from");
    const to = optionalTime(options.to, "to");
    const asOf = optionalTime(options.asOf, "asOf");
    const upper = Math.min(to ?? Infinity, asOf ?? Infinity);
    const lo = from === undefined ? 0 : lowerBound(this.#bars, from);
    const hi = upper === Infinity ? this.#bars.length : upperBound(this.#bars, upper);
    return [lo, Math.max(lo, hi)];
  }

  /**
   * @param {Bar[]} batch Validated, deduplicated, ascending.
   */
  #mergeSorted(batch) {
    const current = this.#bars;
    const addedIndexes = [];
    let replaced = 0;
    let unchanged = 0;
    if (batch.length === 0) return { merged: current, addedIndexes, replaced, unchanged };

    // Append / live-update fast path. Mutating in place is safe because the
    // internal array is never handed out; slice() always returns a copy.
    const lastIndex = current.length - 1;
    if (lastIndex < 0 || batch[0].time >= current[lastIndex].time) {
      let j = 0;
      if (lastIndex >= 0 && batch[0].time === current[lastIndex].time) {
        if (sameBar(current[lastIndex], batch[0])) unchanged++;
        else {
          current[lastIndex] = batch[0];
          replaced++;
        }
        j = 1;
      }
      for (; j < batch.length; j++) {
        addedIndexes.push(current.length);
        current.push(batch[j]);
      }
      return { merged: current, addedIndexes, replaced, unchanged };
    }

    const merged = [];
    let i = 0;
    let j = 0;
    while (i < current.length || j < batch.length) {
      if (j >= batch.length || (i < current.length && current[i].time < batch[j].time)) {
        merged.push(current[i++]);
      } else if (i >= current.length || batch[j].time < current[i].time) {
        addedIndexes.push(merged.length);
        merged.push(batch[j++]);
      } else {
        if (sameBar(current[i], batch[j])) {
          merged.push(current[i]);
          unchanged++;
        } else {
          merged.push(batch[j]);
          replaced++;
        }
        i++;
        j++;
      }
    }
    return { merged, addedIndexes, replaced, unchanged };
  }

  /**
   * Gaps whose either boundary is a newly added bar, ascending, deduplicated.
   * @param {number[]} addedIndexes Ascending indexes into the current bars.
   */
  #gapsAround(addedIndexes) {
    const bars = this.#bars;
    const timeframeMs = /** @type {number} */ (this.#timeframeMs);
    const gaps = [];
    let lastLeft = -1;
    for (const index of addedIndexes) {
      for (const left of [index - 1, index]) {
        if (left < 0 || left + 1 >= bars.length || left <= lastLeft) continue;
        lastLeft = left;
        const gap = gapBetween(bars[left].time, bars[left + 1].time, timeframeMs);
        if (gap) gaps.push(gap);
      }
    }
    return gaps;
  }
}
