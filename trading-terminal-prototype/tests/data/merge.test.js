import test from "node:test";
import assert from "node:assert/strict";
import { BarStore, BarStoreError } from "../../src/data/index.js";
import { MINUTE, T0, bar, bars, deepFreeze, times } from "./fixtures.js";

test("merge: out-of-order input is stored strictly ascending", () => {
  const store = new BarStore();
  const result = store.merge(bars([3, 0, 4, 1, 2]));
  assert.deepEqual(times(store.slice()), [0, 1, 2, 3, 4]);
  assert.equal(result.added, 5);
  assert.equal(result.replaced, 0);
  assert.equal(result.version, 1);
  assert.equal(store.version, 1);
});

test("merge: duplicates within one batch keep the last valid bar", () => {
  const store = new BarStore();
  const result = store.merge([bar(1, 10), bar(0), bar(1, 20), bar(1, 30)]);
  assert.equal(result.added, 2);
  assert.equal(result.duplicates, 2);
  assert.equal(store.slice()[1].close, 30);
  assert.equal(store.length, 2);
});

test("merge: an invalid later duplicate does not displace a valid earlier one", () => {
  const store = new BarStore();
  const result = store.merge([bar(0, 10), { ...bar(0, 99), high: NaN }]);
  assert.equal(store.slice()[0].close, 10);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.duplicates, 0);
});

test("merge: same timestamp replaces the stored bar with the new valid bar", () => {
  const store = new BarStore();
  store.merge(bars([0, 1, 2]));
  const result = store.merge([bar(1, 500)]);
  assert.deepEqual({ added: result.added, replaced: result.replaced, version: result.version }, { added: 0, replaced: 1, version: 2 });
  assert.equal(store.slice()[1].close, 500);
  assert.equal(store.length, 3);
});

test("merge: live update of the last bar replaces in place", () => {
  const store = new BarStore();
  store.merge(bars([0, 1, 2]));
  const result = store.merge([bar(2, 77), bar(3)]);
  assert.equal(result.replaced, 1);
  assert.equal(result.added, 1);
  assert.deepEqual(times(store.slice()), [0, 1, 2, 3]);
  assert.equal(store.slice()[2].close, 77);
});

test("merge: identical re-sent bars are unchanged and do not bump version", () => {
  const store = new BarStore();
  store.merge(bars([0, 1, 2]));
  const result = store.merge(bars([1, 2]));
  assert.deepEqual({ added: result.added, replaced: result.replaced, unchanged: result.unchanged }, { added: 0, replaced: 0, unchanged: 2 });
  assert.equal(result.version, 1);
  assert.equal(store.merge([]).version, 1);
});

test("merge: invalid bars are rejected with reasons and never stored", () => {
  const store = new BarStore();
  const input = [
    null,
    "bar",
    { ...bar(0), time: "x" },
    { ...bar(1), time: T0 + 0.5 },
    { ...bar(2), open: Infinity },
    { ...bar(3), close: undefined },
    { ...bar(4), volume: -1 },
    { ...bar(5), volume: NaN },
    { ...bar(6), high: 90, low: 95 },
    { ...bar(7), close: 200 },
    { ...bar(8), low: 120 },
    bar(9),
  ];
  const result = store.merge(input);
  assert.equal(result.added, 1);
  assert.deepEqual(times(store.slice()), [9]);
  assert.deepEqual(result.rejected.map((r) => [r.index, r.reason, r.field]), [
    [0, "NOT_OBJECT", undefined],
    [1, "NOT_OBJECT", undefined],
    [2, "INVALID_TIME", "time"],
    [3, "INVALID_TIME", "time"],
    [4, "INVALID_PRICE", "open"],
    [5, "INVALID_PRICE", "close"],
    [6, "INVALID_VOLUME", "volume"],
    [7, "INVALID_VOLUME", "volume"],
    [8, "INCONSISTENT_OHLC", undefined],
    [9, "INCONSISTENT_OHLC", undefined],
    [10, "INCONSISTENT_OHLC", undefined],
  ]);
  assert.equal(result.rejected[4].time, T0 + 2 * MINUTE);
  assert.equal(result.rejected[0].time, undefined);
});

test("merge: an invalid bar never replaces a stored valid bar", () => {
  const store = new BarStore();
  store.merge([bar(0, 10)]);
  const result = store.merge([{ ...bar(0, 10), close: NaN }]);
  assert.equal(result.replaced, 0);
  assert.equal(result.version, 1);
  assert.equal(store.slice()[0].close, 10);
});

test("merge: an all-invalid batch leaves the store empty instead of fabricating bars", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  const result = store.merge([{ time: T0 }, { time: T0 + MINUTE * 5 }]);
  assert.equal(store.length, 0);
  assert.equal(result.version, 0);
  assert.deepEqual(result.gaps, []);
  assert.equal(store.range(), null);
});

test("merge: non-array input throws an explicit error", () => {
  const store = new BarStore();
  assert.throws(() => store.merge({}), (e) => e instanceof BarStoreError && e.code === "INVALID_BARS");
  assert.throws(() => store.merge(null), (e) => e.code === "INVALID_BARS");
});

test("merge: extra fields are dropped from stored bars", () => {
  const store = new BarStore();
  store.merge([{ ...bar(0), symbol: "X", extra: { deep: 1 } }]);
  assert.deepEqual(Object.keys(store.slice()[0]).sort(), ["close", "high", "low", "open", "time", "volume"]);
});

test("pagination: prepend older pages and append newer pages", () => {
  const store = new BarStore({ timeframeMs: MINUTE });
  store.merge(bars([10, 11, 12]));
  const older = store.merge(bars([5, 6, 7, 8, 9, 10]));
  assert.equal(older.added, 5);
  assert.equal(older.unchanged, 1);
  assert.deepEqual(older.gaps, []);
  const newer = store.merge(bars([13, 14]));
  assert.equal(newer.added, 2);
  assert.deepEqual(times(store.slice()), [5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  assert.deepEqual(store.range(), { from: T0 + 5 * MINUTE, to: T0 + 14 * MINUTE });
  assert.equal(store.version, 3);
});

test("pagination: overlapping middle page merges and replaces correctly", () => {
  const store = new BarStore();
  store.merge(bars([0, 2, 4, 6]));
  const result = store.merge([bar(1), bar(2, 300), bar(3), bar(5), bar(8)]);
  assert.deepEqual({ added: result.added, replaced: result.replaced }, { added: 4, replaced: 1 });
  assert.deepEqual(times(store.slice()), [0, 1, 2, 3, 4, 5, 6, 8]);
  assert.equal(store.slice()[2].close, 300);
});

test("input immutability: merge never modifies the caller's array or bars", () => {
  const input = [bar(3), bar(1), { ...bar(2), high: NaN }, bar(1, 50)];
  const snapshot = structuredClone(input);
  const frozen = deepFreeze(structuredClone(input));
  new BarStore().merge(input);
  new BarStore({ timeframeMs: MINUTE }).merge(frozen);
  assert.deepEqual(input, snapshot);
});

test("isolation: mutating the caller's bars after merge does not change the store", () => {
  const input = bars([0, 1]);
  const store = new BarStore();
  store.merge(input);
  input[0].close = -1;
  input.length = 0;
  assert.equal(store.slice()[0].close, 100);
  assert.equal(store.length, 2);
});

test("isolation: returned arrays and bars cannot alter internal state", () => {
  const store = new BarStore();
  store.merge(bars([0, 1, 2]));
  const view = store.slice();
  view.pop();
  view.reverse();
  assert.throws(() => { "use strict"; view[0].close = 1; }, TypeError);
  assert.deepEqual(times(store.slice()), [0, 1, 2]);
  const result = store.merge([bar(0, 5)]);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.rejected));
});

test("isolation: earlier slices are not changed by later merges", () => {
  const store = new BarStore();
  store.merge(bars([0, 1, 2]));
  const before = store.slice();
  store.merge([bar(2, 999), bar(3)]);
  assert.deepEqual(times(before), [0, 1, 2]);
  assert.equal(before[2].close, 102);
});

test("isolation: separate stores share no state", () => {
  const a = new BarStore();
  const b = new BarStore();
  a.merge(bars([0, 1]));
  assert.equal(b.length, 0);
  assert.equal(b.version, 0);
});

test("determinism: same data in different orders yields identical state", () => {
  const offsets = [7, 2, 9, 0, 4, 1, 8, 3, 6, 5];
  const a = new BarStore({ timeframeMs: MINUTE });
  const b = new BarStore({ timeframeMs: MINUTE });
  a.merge(bars(offsets));
  b.merge(bars([...offsets].reverse()));
  assert.deepEqual(a.slice(), b.slice());
  assert.deepEqual(a.gaps(), b.gaps());
});

test("determinism: replaying the same merge sequence yields identical results", () => {
  const run = () => {
    const store = new BarStore({ timeframeMs: MINUTE });
    const results = [
      store.merge(bars([10, 12, 13])),
      store.merge([bar(1), bar(12, 7), { time: 0 }]),
      store.merge(bars([13, 14, 20])),
    ];
    return { results, bars: store.slice(), version: store.version };
  };
  assert.deepEqual(run(), run());
});

test("constructor: validates options", () => {
  assert.throws(() => new BarStore(null), (e) => e.code === "INVALID_OPTION");
  assert.throws(() => new BarStore({ timeframeMs: 0 }), (e) => e.code === "INVALID_TIMEFRAME");
  assert.throws(() => new BarStore({ timeframeMs: 1.5 }), (e) => e.code === "INVALID_TIMEFRAME");
  assert.equal(new BarStore({ timeframeMs: null }).timeframeMs, null);
  assert.equal(new BarStore({ timeframeMs: MINUTE }).timeframeMs, MINUTE);
});
