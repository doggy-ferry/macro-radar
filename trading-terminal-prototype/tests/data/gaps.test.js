import test from "node:test";
import assert from "node:assert/strict";
import { BarStore, detectGaps } from "../../src/data/index.js";
import { MINUTE, T0, bar, bars, deepFreeze, times } from "./fixtures.js";

const at = (i) => T0 + i * MINUTE;

test("detectGaps: contiguous bars have no gaps", () => {
  assert.deepEqual(detectGaps(bars([0, 1, 2, 3]), MINUTE), []);
  assert.deepEqual(detectGaps([], MINUTE), []);
});

test("detectGaps: reports missing slots without creating bars", () => {
  const input = deepFreeze(bars([0, 1, 4, 5, 9]));
  const gaps = detectGaps(input, MINUTE);
  assert.deepEqual(gaps, [
    { afterTime: at(1), beforeTime: at(4), durationMs: 3 * MINUTE, missingBars: 2, aligned: true },
    { afterTime: at(5), beforeTime: at(9), durationMs: 4 * MINUTE, missingBars: 3, aligned: true },
  ]);
  assert.equal(input.length, 5);
});

test("detectGaps: flags misaligned spacing", () => {
  const input = [bar(0), { ...bar(0), time: at(0) + 2.5 * MINUTE }];
  assert.deepEqual(detectGaps(input, MINUTE), [
    { afterTime: at(0), beforeTime: at(2.5), durationMs: 2.5 * MINUTE, missingBars: 2, aligned: false },
  ]);
});

test("detectGaps: requires an explicit valid timeframe", () => {
  assert.throws(() => detectGaps(bars([0, 2])), (e) => e.code === "MISSING_TIMEFRAME");
  assert.throws(() => detectGaps(bars([0, 2]), -1), (e) => e.code === "INVALID_TIMEFRAME");
  assert.throws(() => detectGaps(bars([2, 0]), MINUTE), (e) => e.code === "INVALID_BARS");
});

test("store.gaps: uses the explicit timeframe and does not fill the store", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  store.merge(bars([0, 1, 5, 6]));
  assert.deepEqual(store.gaps().map((g) => g.missingBars), [3]);
  assert.deepEqual(times(store.slice()), [0, 1, 5, 6]);
  assert.equal(store.length, 4);
});

test("store.gaps: a coarser explicit timeframe overrides the store's", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  store.merge(bars([0, 1, 5, 6]));
  assert.deepEqual(store.gaps({ timeframeMs: 5 * MINUTE }), []);
});

test("store.gaps: without any timeframe throws instead of guessing", () => {
  const store = new BarStore();
  store.merge(bars([0, 5]));
  assert.throws(() => store.gaps(), (e) => e.code === "MISSING_TIMEFRAME");
  assert.equal(store.gaps({ timeframeMs: MINUTE }).length, 1);
});

test("store.gaps: honours asOf and range", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  store.merge(bars([0, 3, 4, 8]));
  assert.deepEqual(store.gaps({ asOf: at(4) }).map((g) => g.beforeTime), [at(3)]);
  assert.deepEqual(store.gaps({ from: at(3) }).map((g) => g.beforeTime), [at(8)]);
});

test("merge.gaps: null when the store has no timeframe", () => {
  const result = new BarStore().merge(bars([0, 5]));
  assert.equal(result.gaps, null);
});

test("merge.gaps: reports only gaps bordering newly added bars", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  const first = store.merge(bars([0, 1, 5, 6]));
  assert.deepEqual(first.gaps.map((g) => [g.afterTime, g.beforeTime]), [[at(1), at(5)]]);

  const appended = store.merge(bars([10]));
  assert.deepEqual(appended.gaps.map((g) => [g.afterTime, g.beforeTime]), [[at(6), at(10)]]);

  const filled = store.merge(bars([3]));
  assert.deepEqual(filled.gaps.map((g) => [g.afterTime, g.beforeTime]), [[at(1), at(3)], [at(3), at(5)]]);

  const replaced = store.merge([bar(0, 50)]);
  assert.deepEqual(replaced.gaps, []);
});

test("merge.gaps: a prepended page that does not connect reports the seam", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  store.merge(bars([20, 21]));
  const page = store.merge(bars([10, 11, 12]));
  assert.deepEqual(page.gaps, [
    { afterTime: at(12), beforeTime: at(20), durationMs: 8 * MINUTE, missingBars: 7, aligned: true },
  ]);
  assert.ok(Object.isFrozen(page.gaps) && Object.isFrozen(page.gaps[0]));
});
