import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, CLOSES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, leadingNulls, refRsi } from "./reference.js";

const rsi = (closes, length) => plot(computeIndicator("RSI", { length }, makeBars(closes)), "value");

test("RSI: Wilder RMA hand-computed values", () => {
  // changes +1 -1 +2 0 -3; seed up=0.5 down=0.5 -> 50 (computed, not a placeholder)
  // then up=1.25 down=0.25 -> 83.33; up=0.625 down=0.125 -> 83.33; up=0.3125 down=1.5625 -> 16.67
  const values = rsi([10, 11, 10, 12, 12, 9], 2);
  assertSeriesClose(values, [null, null, 50, 250 / 3, 250 / 3, 50 / 3], 1e-9, "RSI(2)");
});

test("RSI: warm-up is length bars and never filled with 50", () => {
  const values = plot(computeIndicator("RSI", { length: 14 }, BARS_40), "value");
  assert.equal(leadingNulls(values), 14);
  assert.ok(values.slice(0, 14).every((v) => v === null));
});

test("RSI: matches naive Wilder reference over the 40-bar fixture", () => {
  for (const length of [2, 5, 14]) {
    assertSeriesClose(plot(computeIndicator("RSI", { length }, BARS_40), "value"), refRsi([...CLOSES_40], length), 1e-9, `RSI(${length})`);
  }
});

test("RSI: one-sided and flat movement", () => {
  assert.deepEqual(rsi([1, 2, 3, 4], 2), [null, null, 100, 100]);
  assert.deepEqual(rsi([4, 3, 2, 1], 2), [null, null, 0, 0]);
  // 0/0 is undefined: stays null instead of an invented 50
  assert.deepEqual(rsi([5, 5, 5, 5], 2), [null, null, null, null]);
  // movement after a flat window becomes defined again
  assert.deepEqual(rsi([5, 5, 5, 6], 2), [null, null, null, 100]);
});

test("RSI: values stay within [0, 100]", () => {
  for (const v of plot(computeIndicator("RSI", { length: 3 }, BARS_40), "value")) {
    if (v !== null) assert.ok(v >= 0 && v <= 100, String(v));
  }
});

test("RSI: exactly length bars is still all null (needs length changes)", () => {
  assert.deepEqual(rsi([1, 2, 3], 3), [null, null, null]);
});
