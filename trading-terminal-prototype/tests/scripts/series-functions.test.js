import test from "node:test";
import assert from "node:assert/strict";
import {
  SeriesFunctionError, sum, wma, rma, variance, mom, roc, trueRange, atr, barsSince, valueWhen, nz,
} from "../../src/scripts/series-functions.js";

const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof SeriesFunctionError && error.code === code);
const close = (actual, expected, epsilon = 1e-12) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => {
    if (expected[i] === null) assert.equal(value, null, `index ${i}`);
    else assert.ok(Math.abs(value - expected[i]) <= epsilon, `index ${i}: ${value} vs ${expected[i]}`);
  });
};

// Deterministic LCG fixture with occasional gaps; no time or randomness sources.
function fixture(count, seed = 7) {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  const high = [], low = [], closes = [], source = [], condition = [];
  for (let i = 0; i < count; i++) {
    const gap = next() < 0.05;
    const base = 100 + Math.round(next() * 200) / 4;
    const lo = base - Math.round(next() * 20) / 4;
    const hi = base + Math.round(next() * 20) / 4;
    high.push(gap ? null : hi);
    low.push(gap ? null : lo);
    closes.push(gap ? null : lo + (hi - lo) * next());
    source.push(gap ? null : Math.round(next() * 1000) - 500);
    const roll = next();
    condition.push(roll < 0.1 ? null : roll < 0.4);
  }
  return { high, low, close: closes, source, condition };
}

const ALL = [
  ["sum", (d) => sum(d.source, 4)],
  ["wma", (d) => wma(d.source, 4)],
  ["rma", (d) => rma(d.source, 4)],
  ["variance", (d) => variance(d.source, 4)],
  ["mom", (d) => mom(d.source, 3)],
  ["roc", (d) => roc(d.source, 3)],
  ["trueRange", (d) => trueRange(d.high, d.low, d.close)],
  ["atr", (d) => atr(d.high, d.low, d.close, 5)],
  ["barsSince", (d) => barsSince(d.condition)],
  ["valueWhen", (d) => valueWhen(d.condition, d.source, 1)],
  ["nz", (d) => nz(d.source, -1)],
];

test("sum: hand example, warm-up, and gap reset", () => {
  assert.deepEqual(sum([1, 2, 3, 4, 5], 3), [null, null, 6, 9, 12]);
  assert.deepEqual(sum([1, 2, null, 3, 4, 5], 2), [null, 3, null, null, 7, 9]);
  assert.deepEqual(sum([1, 2], 3), [null, null]);
  assert.deepEqual(sum([4, -4, 0], 1), [4, -4, 0]);
});

test("sum matches a naive window sum on a long gapped series", () => {
  const { source } = fixture(3000);
  const out = sum(source, 7);
  for (let i = 0; i < source.length; i++) {
    const window = source.slice(Math.max(0, i - 6), i + 1);
    const expected = i >= 6 && window.every((v) => v !== null) ? window.reduce((a, b) => a + b, 0) : null;
    assert.equal(out[i], expected, `index ${i}`);
  }
});

test("wma: weights newest bar by length and resets on gaps", () => {
  close(wma([1, 2, 3, 4], 3), [null, null, 14 / 6, 20 / 6]);
  close(wma([1, 2, null, 3, 4, 5], 2), [null, 5 / 3, null, null, 11 / 3, 14 / 3]);
  assert.deepEqual(wma([7, null, 8], 1), [7, null, 8]);
});

test("rma: Wilder smoothing seeded with SMA, reset on gaps", () => {
  assert.deepEqual(rma([1, 2, 3, 4, 5], 2), [null, 1.5, 2.25, 3.125, 4.0625]);
  assert.deepEqual(rma([1, 2, null, 4, 6, 8], 2), [null, 1.5, null, null, 5, 6.5]);
  assert.deepEqual(rma([3, 5], 1), [3, 5]);
  assert.deepEqual(rma([1, 2], 3), [null, null]);
});

test("variance: population variance over full consecutive windows", () => {
  assert.deepEqual(variance([2, 4, 4, 4, 5, 5, 7, 9], 8), [null, null, null, null, null, null, null, 4]);
  assert.deepEqual(variance([1, 3, 6], 2), [null, 1, 2.25]);
  assert.deepEqual(variance([1, 3, null, 6, 6], 2), [null, 1, null, null, 0]);
  assert.deepEqual(variance([5, -2], 1), [0, 0]);
});

test("mom: difference over length bars, never across a gap", () => {
  assert.deepEqual(mom([1, 2, 4, 7, 11], 2), [null, null, 3, 5, 7]);
  assert.deepEqual(mom([1, 2, null, 4, 5, 6], 1), [null, 1, null, null, 1, 1]);
  assert.deepEqual(mom([1, 2, null, 4, 5, 6], 2), [null, null, null, null, null, 2]);
  // Both compared bars are present but a gap lies between them.
  assert.deepEqual(mom([1, null, 3], 2), [null, null, null]);
});

test("roc: percent change, zero denominator yields null, gaps are not bridged", () => {
  assert.deepEqual(roc([100, 110, 99, 0, 5], 1), [null, 10, -10, -100, null]);
  assert.deepEqual(roc([0, 0, 1], 1), [null, null, null]);
  assert.deepEqual(roc([50, null, 100, 150], 1), [null, null, null, 50]);
  assert.deepEqual(roc([50, null, 100], 2), [null, null, null]);
});

test("trueRange: first bar, previous-close ranges, close outside range, gap reset", () => {
  const high = [10, 12, 11, null, 15, 14, 16];
  const low = [8, 9, 7, null, 13, 10, 15];
  const closes = [9, 11, 8, null, 14, 30, 15];
  assert.deepEqual(trueRange(high, low, closes), [2, 3, 4, null, 2, 4, 15]);
});

test("trueRange: a null close alone nulls the bar and breaks the close chain", () => {
  assert.deepEqual(trueRange([10, 20, 21], [9, 19, 20], [9.5, null, 20.5]), [1, null, 1]);
  assert.deepEqual(trueRange([10, 20], [9, null], [9.5, 19]), [1, null]);
  assert.deepEqual(trueRange([5], [5], [5]), [0]);
});

test("trueRange rejects high < low and non-finite prices", () => {
  throwsCode(() => trueRange([10, 8], [9, 9], [9, 9]), "INVALID_VALUE");
  throwsCode(() => trueRange([10], [9], [Number.NaN]), "INVALID_VALUE");
  throwsCode(() => trueRange([Infinity], [9], [9]), "INVALID_VALUE");
  try { trueRange([10, 8], [9, 9], [9, 9]); } catch (error) { assert.deepEqual(error.details, { argument: "high", index: 1 }); }
});

test("atr: Wilder RMA of trueRange with gap reset", () => {
  const high = [10, 12, 11, null, 15, 14, 16];
  const low = [8, 9, 7, null, 13, 10, 15];
  const closes = [9, 11, 8, null, 14, 30, 15];
  assert.deepEqual(atr(high, low, closes, 2), [null, 2.5, 3.25, null, null, 3, 9]);
  assert.deepEqual(atr(high, low, closes, 1), [2, 3, 4, null, 2, 4, 15]);
  assert.deepEqual(atr([10, 11], [9, 10], [9, 10], 3), [null, null]);
});

test("barsSince: true resets to 0, null/false increment, nothing before first true", () => {
  assert.deepEqual(barsSince([false, null, true, false, null, true, false]), [null, null, 0, 1, 2, 0, 1]);
  assert.deepEqual(barsSince([null, null]), [null, null]);
  assert.deepEqual(barsSince([true, true]), [0, 0]);
});

test("valueWhen: occurrence-th most recent true, null condition keeps history, null source recordable", () => {
  const condition = [false, true, null, true, false, true];
  const source = [10, 20, 30, null, 50, 60];
  assert.deepEqual(valueWhen(condition, source, 0), [null, 20, 20, null, null, 60]);
  assert.deepEqual(valueWhen(condition, source, 1), [null, null, null, 20, 20, null]);
  assert.deepEqual(valueWhen(condition, source, 2), [null, null, null, null, null, 20]);
  assert.deepEqual(valueWhen(condition, source, 3), [null, null, null, null, null, null]);
  assert.deepEqual(valueWhen([true, null, null], [0, 1, 2], 0), [0, 0, 0]);
});

test("valueWhen never reads future values", () => {
  const condition = [true, false, true, null, true];
  const source = [1, 2, 3, 4, 5];
  const full = valueWhen(condition, source, 0);
  for (let k = 0; k <= source.length; k++) {
    assert.deepEqual(valueWhen(condition.slice(0, k), source.slice(0, k), 0), full.slice(0, k));
    const alteredCondition = condition.map((v, i) => i < k ? v : !v);
    const alteredSource = source.map((v, i) => i < k ? v : v * 100);
    assert.deepEqual(valueWhen(alteredCondition, alteredSource, 0).slice(0, k), full.slice(0, k));
  }
});

test("every function is causal: prefixes and altered futures do not change past output", () => {
  const data = fixture(160, 11);
  const keys = Object.keys(data);
  for (const [name, run] of ALL) {
    const full = run(data);
    for (const k of [0, 1, 5, 37, 80, 159]) {
      const prefix = Object.fromEntries(keys.map((key) => [key, data[key].slice(0, k)]));
      assert.deepEqual(run(prefix), full.slice(0, k), `${name} prefix ${k}`);
    }
  }
});

test("nz replaces only null and preserves finite zero", () => {
  assert.deepEqual(nz([null, 0, 3, null]), [0, 0, 3, 0]);
  assert.deepEqual(nz([null, 0, 3], 5), [5, 0, 3]);
  assert.ok(Object.is(nz([-0], 9)[0], -0));
  assert.deepEqual(nz([null], -2.5), [-2.5]);
  for (const bad of [Number.NaN, Infinity, "1", null, [1], {}]) throwsCode(() => nz([null], bad), "INVALID_REPLACEMENT");
});

test("series arguments must be arrays", () => {
  for (const bad of [null, undefined, "1,2", 3, { length: 0 }]) {
    throwsCode(() => sum(bad, 2), "INVALID_SERIES");
    throwsCode(() => barsSince(bad), "INVALID_SERIES");
    throwsCode(() => nz(bad), "INVALID_SERIES");
    throwsCode(() => trueRange([1], [1], bad), "INVALID_SERIES");
    throwsCode(() => valueWhen(bad, [1], 0), "INVALID_SERIES");
  }
});

test("numeric and condition items are validated explicitly", () => {
  for (const bad of [Number.NaN, Infinity, -Infinity, "1", undefined, true, {}]) {
    throwsCode(() => sum([1, bad], 1), "INVALID_VALUE");
    throwsCode(() => mom([1, bad], 1), "INVALID_VALUE");
    throwsCode(() => valueWhen([true, true], [1, bad], 0), "INVALID_VALUE");
  }
  // eslint-disable-next-line no-sparse-arrays
  throwsCode(() => nz([1, , 3]), "INVALID_VALUE");
  for (const bad of [1, 0, "true", undefined]) {
    throwsCode(() => barsSince([true, bad]), "INVALID_VALUE");
    throwsCode(() => valueWhen([bad], [1], 0), "INVALID_VALUE");
  }
  try { variance([1, 2, "x"], 1); } catch (error) { assert.deepEqual(error.details, { argument: "source", index: 2 }); }
});

test("mismatched series lengths are rejected", () => {
  throwsCode(() => trueRange([1, 2], [1], [1, 2]), "LENGTH_MISMATCH");
  throwsCode(() => trueRange([1], [1], [1, 2]), "LENGTH_MISMATCH");
  throwsCode(() => atr([1, 2], [1, 2], [1], 2), "LENGTH_MISMATCH");
  throwsCode(() => valueWhen([true], [1, 2], 0), "LENGTH_MISMATCH");
});

test("length must be a strict integer >= 1 without rounding or clamping", () => {
  const lengthFns = [sum, wma, rma, variance, mom, roc];
  for (const bad of [0, -1, 1.5, 2.0000001, "2", Number.NaN, Infinity, null, undefined]) {
    for (const fn of lengthFns) throwsCode(() => fn([1, 2, 3], bad), "INVALID_LENGTH");
    throwsCode(() => atr([2], [1], [1], bad), "INVALID_LENGTH");
  }
  assert.deepEqual(sum([1, 2, 3], 2.0), [null, 3, 5]);
});

test("occurrence must be a strict integer >= 0", () => {
  for (const bad of [-1, 0.5, "0", Number.NaN, Infinity, null]) {
    throwsCode(() => valueWhen([true], [1], bad), "INVALID_OCCURRENCE");
  }
  assert.deepEqual(valueWhen([true], [1], 0), [1]);
  const condition = [false, true, null, true, false, true];
  const source = [10, 20, 30, null, 50, 60];
  assert.deepEqual(valueWhen(condition, source), valueWhen(condition, source, 0));
});

test("inputs are not mutated and outputs are new arrays", () => {
  const data = fixture(60, 3);
  const frozen = Object.fromEntries(Object.entries(data).map(([key, values]) => [key, Object.freeze(values.slice())]));
  for (const [name, run] of ALL) {
    const out = run(frozen);
    assert.equal(out.length, 60, name);
    for (const values of Object.values(frozen)) assert.notEqual(out, values, name);
  }
  assert.deepEqual(frozen, data);
  const clean = [1, 2, 3];
  assert.notEqual(nz(clean), clean);
});

test("results are deterministic across repeated runs", () => {
  for (const [name, run] of ALL) assert.deepEqual(run(fixture(500, 5)), run(fixture(500, 5)), name);
});

test("empty inputs return empty arrays", () => {
  const empty = { high: [], low: [], close: [], source: [], condition: [] };
  for (const [name, run] of ALL) assert.deepEqual(run(empty), [], name);
  assert.deepEqual(valueWhen([], [], 4), []);
});

test("SeriesFunctionError carries a stable code and details", () => {
  try { sum([1], 0); assert.fail("expected throw"); } catch (error) {
    assert.ok(error instanceof SeriesFunctionError);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "SeriesFunctionError");
    assert.equal(error.code, "INVALID_LENGTH");
    assert.deepEqual(error.details, { argument: "length", value: 0 });
  }
});
