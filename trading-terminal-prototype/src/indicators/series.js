/**
 * Series primitives over `(number|null)[]`. A `null` input means "no value";
 * outputs are `null` until a full window of consecutive values is available.
 * A `null` after values have started resets the window (no gap bridging).
 * All functions are pure and return new arrays of the same length.
 */

/**
 * Simple moving average using a compensated (Neumaier) rolling sum so long
 * histories do not accumulate drift.
 * @param {(number|null)[]} values
 * @param {number} length Integer >= 1.
 * @returns {(number|null)[]}
 */
export function sma(values, length) {
  const out = new Array(values.length).fill(null);
  let run = 0, sum = 0, compensation = 0;
  const add = (value) => {
    const next = sum + value;
    compensation += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum;
    sum = next;
  };
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null) { run = 0; sum = 0; compensation = 0; continue; }
    add(value);
    run++;
    if (run > length) add(-values[i - length]);
    if (run >= length) out[i] = (sum + compensation) / length;
  }
  return out;
}

/**
 * Exponential smoothing seeded with the SMA of the first `length` consecutive
 * values: out[seed] = SMA, then out[i] = alpha * v + (1 - alpha) * out[i - 1].
 * @param {(number|null)[]} values
 * @param {number} length
 * @param {number} alpha
 * @returns {(number|null)[]}
 */
function seededSmoothing(values, length, alpha) {
  const out = new Array(values.length).fill(null);
  let run = 0, seedSum = 0, previous = null;
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null) { run = 0; seedSum = 0; previous = null; continue; }
    if (previous !== null) {
      previous = alpha * value + (1 - alpha) * previous;
      out[i] = previous;
      continue;
    }
    run++;
    seedSum += value;
    if (run === length) {
      previous = seedSum / length;
      out[i] = previous;
    }
  }
  return out;
}

/** EMA with alpha = 2 / (length + 1), SMA seed. */
export function ema(values, length) {
  return seededSmoothing(values, length, 2 / (length + 1));
}

/** Wilder's RMA with alpha = 1 / length, SMA seed. */
export function rma(values, length) {
  return seededSmoothing(values, length, 1 / length);
}

/**
 * Population standard deviation over a rolling window, computed two-pass per
 * window around the supplied means for numerical stability.
 * @param {(number|null)[]} values
 * @param {number} length
 * @param {(number|null)[]} means Output of `sma(values, length)`.
 * @returns {(number|null)[]}
 */
export function stdev(values, length, means) {
  const out = new Array(values.length).fill(null);
  for (let i = 0; i < values.length; i++) {
    const mean = means[i];
    if (mean === null) continue;
    let squares = 0;
    for (let j = i - length + 1; j <= i; j++) {
      const deviation = values[j] - mean;
      squares += deviation * deviation;
    }
    out[i] = Math.sqrt(squares / length);
  }
  return out;
}

/**
 * Pads a computed series of `count` values with trailing nulls up to `length`
 * (bars after `asOf`).
 * @param {(number|null)[]} values
 * @param {number} length
 */
export function padTo(values, length) {
  const out = values.slice();
  while (out.length < length) out.push(null);
  return out;
}
