import test from "node:test";
import assert from "node:assert/strict";
import { IndicatorError, computeIndicator, getIndicatorDefinition, listIndicators } from "../../src/indicators/index.js";
import { BARS_40, guardFuture, makeBars } from "./fixtures.js";

// One configuration per type, sized so that values exist before the asOf cut.
const CASES = [
  ["SMA", { length: 5 }],
  ["EMA", { length: 5 }],
  ["RSI", { length: 5 }],
  ["BB", { length: 5, multiplier: 2 }],
  ["MACD", { fast: 3, slow: 6, signal: 4 }],
  ["VOL", { maLength: 5 }],
  ["VWAP", { anchor: "session", timeZone: "America/New_York" }],
  ["VWAP", { anchor: "cumulative" }],
];

const prefix = (result, n) => result.plots.map((p) => ({ key: p.key, values: p.values.slice(0, n) }));

test("registry lists every required indicator with defaults", () => {
  assert.deepEqual(listIndicators().map((d) => d.type), ["SMA", "EMA", "RSI", "BB", "MACD", "VOL", "VWAP"]);
  assert.deepEqual(getIndicatorDefinition("MACD").defaults, { fast: 12, slow: 26, signal: 9, source: "close" });
  assert.equal(getIndicatorDefinition("nope"), null);
});

test("unknown types are rejected explicitly", () => {
  for (const type of ["sma", "", "__proto__", "toString", "constructor", undefined, 42]) {
    assert.throws(() => computeIndicator(type, {}, BARS_40), (error) => error instanceof IndicatorError && error.code === "UNKNOWN_TYPE", String(type));
  }
});

test("every plot has bars.length entries of finite numbers or null", () => {
  for (const [type, params] of CASES) {
    const result = computeIndicator(type, params, BARS_40);
    assert.ok(result.plots.length > 0, type);
    for (const p of result.plots) {
      assert.equal(p.values.length, BARS_40.length, `${type}.${p.key}`);
      for (const v of p.values) assert.ok(v === null || Number.isFinite(v), `${type}.${p.key}: ${v}`);
    }
    assert.equal(result.metadata.barsUsed, BARS_40.length);
  }
});

test("empty bars produce empty plots", () => {
  for (const [type, params] of CASES) {
    for (const p of computeIndicator(type, params, []).plots) assert.deepEqual(p.values, [], type);
  }
});

test("invalid params are rejected, never rounded or clamped", () => {
  const invalid = [
    ["SMA", { length: 0 }], ["SMA", { length: 1.5 }], ["SMA", { length: "20" }], ["SMA", { length: NaN }],
    ["SMA", { length: 5001 }], ["SMA", { length: Infinity }], ["SMA", { source: "vwap" }], ["SMA", { period: 20 }],
    ["EMA", { length: -3 }], ["RSI", { length: 0 }], ["BB", { multiplier: "2" }], ["BB", { multiplier: Infinity }],
    ["MACD", { signal: 0 }], ["SMA", []], ["SMA", "length=20"],
  ];
  for (const [type, params] of invalid) {
    assert.throws(() => computeIndicator(type, params, BARS_40), { code: "INVALID_PARAM" }, `${type} ${JSON.stringify(params)}`);
  }
});

test("missing params fall back to documented defaults", () => {
  const result = computeIndicator("SMA", undefined, BARS_40);
  assert.deepEqual(result.metadata.params, { length: 20, source: "close" });
  assert.equal(result.metadata.warmup, 19);
});

test("invalid bars are rejected explicitly", () => {
  const good = makeBars([1, 2, 3]);
  const invalid = [
    "not-an-array",
    [null],
    [{ ...good[0], close: NaN }],
    [{ ...good[0], high: "5" }],
    [{ ...good[0], volume: -1 }],
    [{ ...good[0], volume: undefined }],
    [{ ...good[0], time: "2026-01-01" }],
    [good[1], good[0]],
    [good[0], { ...good[1], time: good[0].time }],
  ];
  for (const bars of invalid) {
    assert.throws(() => computeIndicator("SMA", { length: 2 }, bars), { code: "INVALID_BARS" }, JSON.stringify(bars));
  }
});

test("invalid asOf is rejected; null/undefined mean no cut-off", () => {
  for (const asOf of [NaN, Infinity, "1793000000000", new Date(0)]) {
    assert.throws(() => computeIndicator("SMA", {}, BARS_40, { asOf }), { code: "INVALID_AS_OF" }, String(asOf));
  }
  const full = computeIndicator("SMA", {}, BARS_40);
  assert.deepEqual(computeIndicator("SMA", {}, BARS_40, { asOf: null }), full);
  assert.deepEqual(computeIndicator("SMA", {}, BARS_40, {}), full);
  assert.deepEqual(computeIndicator("SMA", {}, BARS_40, undefined), full);
});

test("asOf: future OHLCV is never read and output after asOf is null", () => {
  const cut = 29;
  for (const asOf of [BARS_40[cut].time, BARS_40[cut].time + 1]) {
    for (const [type, params] of CASES) {
      const { bars, futureTimeReads } = guardFuture(BARS_40, asOf);
      const result = computeIndicator(type, params, bars, { asOf });
      const expected = computeIndicator(type, params, BARS_40.slice(0, cut + 1));
      assert.deepEqual(prefix(result, cut + 1), expected.plots, `${type} prefix`);
      for (const p of result.plots) {
        assert.equal(p.values.length, BARS_40.length);
        assert.ok(p.values.slice(cut + 1).every((v) => v === null), `${type}.${p.key} tail`);
      }
      assert.equal(result.metadata.barsUsed, cut + 1);
      // Only the boundary bar's timestamp may be inspected.
      assert.deepEqual(futureTimeReads, [cut + 1]);
    }
  }
});

test("asOf before the first bar yields all nulls; after the last bar equals full history", () => {
  for (const [type, params] of CASES) {
    const before = computeIndicator(type, params, guardFuture(BARS_40, BARS_40[0].time - 1).bars, { asOf: BARS_40[0].time - 1 });
    for (const p of before.plots) assert.ok(p.values.every((v) => v === null), type);
    assert.equal(before.metadata.barsUsed, 0);
    const after = computeIndicator(type, params, BARS_40, { asOf: BARS_40.at(-1).time + 1 });
    assert.deepEqual(after, computeIndicator(type, params, BARS_40), type);
  }
});

test("causality: changing future bars never changes past values", () => {
  const altered = BARS_40.map((bar, i) => (i < 25 ? bar : { ...bar, close: bar.close * 3, high: bar.high * 3, volume: bar.volume * 7 }));
  for (const [type, params] of CASES) {
    assert.deepEqual(prefix(computeIndicator(type, params, altered), 25), prefix(computeIndicator(type, params, BARS_40), 25), type);
  }
});

test("determinism: repeated calls are identical and inputs are not mutated", () => {
  for (const [type, params] of CASES) {
    const paramsCopy = structuredClone(params);
    const first = computeIndicator(type, params, BARS_40); // BARS_40 is deep-frozen: any write would throw
    const second = computeIndicator(type, params, BARS_40);
    assert.deepEqual(first, second, type);
    assert.equal(JSON.stringify(first), JSON.stringify(second), type);
    assert.deepEqual(params, paramsCopy, type);
    assert.notEqual(first.plots[0].values, second.plots[0].values, "fresh arrays per call");
  }
});

test("instances of the same type with different params are independent", () => {
  const a = computeIndicator("SMA", { length: 3 }, BARS_40);
  const b = computeIndicator("SMA", { length: 10 }, BARS_40);
  assert.equal(a.metadata.warmup, 2);
  assert.equal(b.metadata.warmup, 9);
  assert.ok(Object.isFrozen(a.metadata.params));
  a.plots[0].values[5] = -1;
  assert.notEqual(computeIndicator("SMA", { length: 3 }, BARS_40).plots[0].values[5], -1);
});
