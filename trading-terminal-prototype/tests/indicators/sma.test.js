import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, CLOSES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, leadingNulls, refSma } from "./reference.js";

test("SMA: hand-computed values with null warm-up", () => {
  const result = computeIndicator("SMA", { length: 3 }, makeBars([1, 2, 3, 4, 5]));
  assert.deepEqual(plot(result, "value"), [null, null, 2, 3, 4]);
  assert.equal(result.metadata.warmup, 2);
});

test("SMA: matches naive reference over the 40-bar fixture", () => {
  for (const length of [1, 5, 20, 40]) {
    const values = plot(computeIndicator("SMA", { length }, BARS_40), "value");
    assertSeriesClose(values, refSma([...CLOSES_40], length), 1e-9, `SMA(${length})`);
    assert.equal(leadingNulls(values), length - 1);
  }
});

test("SMA: length 1 equals the source", () => {
  assertSeriesClose(plot(computeIndicator("SMA", { length: 1 }, BARS_40), "value"), [...CLOSES_40], 1e-12, "SMA(1)");
});

test("SMA: non-close sources", () => {
  const bars = BARS_40;
  const hl2 = bars.map((b) => (b.high + b.low) / 2);
  assertSeriesClose(plot(computeIndicator("SMA", { length: 4, source: "hl2" }, bars), "value"), refSma(hl2, 4));
  const ohlc4 = bars.map((b) => (b.open + b.high + b.low + b.close) / 4);
  assertSeriesClose(plot(computeIndicator("SMA", { length: 4, source: "ohlc4" }, bars), "value"), refSma(ohlc4, 4));
});

test("SMA: fewer bars than length stays entirely null", () => {
  assert.deepEqual(plot(computeIndicator("SMA", { length: 5 }, makeBars([1, 2, 3, 4])), "value"), [null, null, null, null]);
});

test("SMA: compensated rolling sum does not drift over long history", () => {
  const closes = Array.from({ length: 5000 }, (_, i) => 1e6 + (i % 7) * 0.01);
  const values = plot(computeIndicator("SMA", { length: 7 }, makeBars(closes)), "value");
  assertSeriesClose(values.slice(-50), refSma(closes, 7).slice(-50), 1e-7, "SMA long");
});
