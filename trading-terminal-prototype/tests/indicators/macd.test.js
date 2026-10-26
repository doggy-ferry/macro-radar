import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, CLOSES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, leadingNulls, refEma } from "./reference.js";

test("MACD: hand-computed exact fractions", () => {
  // EMA2: 3/2, 19/6, 103/18 ; EMA3: 7/3, 14/3 ; MACD: 5/6, 19/18 ; signal(EMA2 seed) 17/18
  const result = computeIndicator("MACD", { fast: 2, slow: 3, signal: 2 }, makeBars([1, 2, 4, 7]));
  assertSeriesClose(plot(result, "macd"), [null, null, 5 / 6, 19 / 18], 1e-12, "macd");
  assertSeriesClose(plot(result, "signal"), [null, null, null, 17 / 18], 1e-12, "signal");
  assertSeriesClose(plot(result, "histogram"), [null, null, null, 1 / 9], 1e-12, "histogram");
  assert.deepEqual(result.metadata.plotWarmup, { macd: 2, signal: 3, histogram: 3 });
  assert.equal(result.metadata.warmup, 3);
});

test("MACD: default 12/26/9 matches EMA reference and warm-up", () => {
  const closes = [...CLOSES_40];
  const result = computeIndicator("MACD", {}, BARS_40);
  const fast = refEma(closes, 12), slow = refEma(closes, 26);
  const macd = slow.map((s, i) => (s === null ? null : fast[i] - s));
  const signal = refEma(macd, 9);
  assertSeriesClose(plot(result, "macd"), macd, 1e-9, "macd");
  assertSeriesClose(plot(result, "signal"), signal, 1e-9, "signal");
  assertSeriesClose(plot(result, "histogram"), signal.map((s, i) => (s === null ? null : macd[i] - s)), 1e-9, "histogram");
  assert.equal(leadingNulls(plot(result, "macd")), 25);
  assert.equal(leadingNulls(plot(result, "signal")), 33);
  assert.equal(result.metadata.warmup, 33);
});

test("MACD: fast must be less than slow", () => {
  assert.throws(() => computeIndicator("MACD", { fast: 26, slow: 26 }, BARS_40), { code: "INVALID_PARAM" });
  assert.throws(() => computeIndicator("MACD", { fast: 30, slow: 26 }, BARS_40), { code: "INVALID_PARAM" });
});

test("MACD: too little history keeps every plot null", () => {
  const result = computeIndicator("MACD", {}, BARS_40.slice(0, 25));
  for (const p of result.plots) assert.ok(p.values.every((v) => v === null), p.key);
});
