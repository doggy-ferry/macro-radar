// Deliberately naive reference implementations (window recomputation and
// explicit recursion) used to cross-check the optimized library code.
import assert from "node:assert/strict";

export function refSma(values, length) {
  return values.map((_, i) => {
    if (i < length - 1) return null;
    let sum = 0;
    for (let j = i - length + 1; j <= i; j++) sum += values[j];
    return sum / length;
  });
}

/** Smoothing with SMA seed at index start + length - 1 of a series whose first valid index is `start`. */
function refSeeded(values, length, alpha) {
  const start = values.findIndex((v) => v !== null);
  const out = values.map(() => null);
  if (start === -1 || start + length > values.length) return out;
  let seed = 0;
  for (let j = start; j < start + length; j++) seed += values[j];
  out[start + length - 1] = seed / length;
  for (let i = start + length; i < values.length; i++) out[i] = alpha * values[i] + (1 - alpha) * out[i - 1];
  return out;
}

export const refEma = (values, length) => refSeeded(values, length, 2 / (length + 1));

export function refRsi(values, length) {
  const out = values.map(() => null);
  if (values.length <= length) return out;
  let up = 0, down = 0;
  for (let i = 1; i <= length; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) up += change; else down -= change;
  }
  up /= length; down /= length;
  const rsi = () => (down === 0 ? (up === 0 ? null : 100) : 100 - 100 / (1 + up / down));
  out[length] = rsi();
  for (let i = length + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    up = (up * (length - 1) + Math.max(change, 0)) / length;
    down = (down * (length - 1) + Math.max(-change, 0)) / length;
    out[i] = rsi();
  }
  return out;
}

export function refStdev(values, length) {
  return values.map((_, i) => {
    if (i < length - 1) return null;
    const window = values.slice(i - length + 1, i + 1);
    const mean = window.reduce((a, b) => a + b, 0) / length;
    return Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / length);
  });
}

/** Asserts two (number|null)[] series match: same nulls, numbers within tolerance. */
export function assertSeriesClose(actual, expected, tolerance = 1e-9, label = "series") {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] === null) {
      assert.equal(actual[i], null, `${label}[${i}] should be null`);
    } else {
      assert.equal(typeof actual[i], "number", `${label}[${i}] should be a number`);
      assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance, `${label}[${i}]: ${actual[i]} != ${expected[i]}`);
    }
  }
}

export function leadingNulls(values) {
  const index = values.findIndex((v) => v !== null);
  return index === -1 ? values.length : index;
}
