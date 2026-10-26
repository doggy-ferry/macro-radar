import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, CLOSES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, leadingNulls, refEma, refSma } from "./reference.js";

test("EMA: SMA seed then recursive smoothing (hand-computed)", () => {
  // length 3 -> alpha 0.5; seed = (2 + 4 + 6) / 3 = 4; then 0.5*8+0.5*4 = 6; 0.5*4+0.5*6 = 5
  const result = computeIndicator("EMA", { length: 3 }, makeBars([2, 4, 6, 8, 4]));
  assert.deepEqual(plot(result, "value"), [null, null, 4, 6, 5]);
  assert.equal(result.metadata.warmup, 2);
});

test("EMA: first value equals the SMA of the first window", () => {
  const values = plot(computeIndicator("EMA", { length: 10 }, BARS_40), "value");
  assert.equal(leadingNulls(values), 9);
  assert.ok(Math.abs(values[9] - refSma([...CLOSES_40], 10)[9]) < 1e-12);
});

test("EMA: matches naive reference over the 40-bar fixture", () => {
  for (const length of [1, 2, 12, 26, 40]) {
    assertSeriesClose(plot(computeIndicator("EMA", { length }, BARS_40), "value"), refEma([...CLOSES_40], length), 1e-9, `EMA(${length})`);
  }
});

test("EMA: fewer bars than length stays entirely null", () => {
  assert.deepEqual(plot(computeIndicator("EMA", { length: 3 }, makeBars([1, 2])), "value"), [null, null]);
});
