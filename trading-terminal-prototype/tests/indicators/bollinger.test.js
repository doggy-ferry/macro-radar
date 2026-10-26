import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, CLOSES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, refSma, refStdev } from "./reference.js";

test("BB: hand-computed population standard deviation", () => {
  const result = computeIndicator("BB", { length: 3, multiplier: 2 }, makeBars([1, 2, 3, 4]));
  const sd = Math.sqrt(2 / 3);
  assertSeriesClose(plot(result, "basis"), [null, null, 2, 3]);
  assertSeriesClose(plot(result, "upper"), [null, null, 2 + 2 * sd, 3 + 2 * sd]);
  assertSeriesClose(plot(result, "lower"), [null, null, 2 - 2 * sd, 3 - 2 * sd]);
  assert.deepEqual(result.plots.map((p) => p.key), ["basis", "upper", "lower"]);
  assert.equal(result.metadata.warmup, 2);
});

test("BB: matches naive reference over the 40-bar fixture", () => {
  const closes = [...CLOSES_40];
  const result = computeIndicator("BB", { length: 20, multiplier: 2.5 }, BARS_40);
  const basis = refSma(closes, 20), sd = refStdev(closes, 20);
  assertSeriesClose(plot(result, "basis"), basis);
  assertSeriesClose(plot(result, "upper"), basis.map((b, i) => (b === null ? null : b + 2.5 * sd[i])));
  assertSeriesClose(plot(result, "lower"), basis.map((b, i) => (b === null ? null : b - 2.5 * sd[i])));
});

test("BB: flat prices collapse bands onto the basis", () => {
  const result = computeIndicator("BB", { length: 3 }, makeBars([7, 7, 7, 7]));
  assert.deepEqual(plot(result, "upper"), [null, null, 7, 7]);
  assert.deepEqual(plot(result, "lower"), [null, null, 7, 7]);
});

test("BB: multiplier 0 is allowed, negative is rejected", () => {
  const result = computeIndicator("BB", { length: 3, multiplier: 0 }, makeBars([1, 2, 3]));
  assert.deepEqual(plot(result, "upper"), plot(result, "basis"));
  assert.throws(() => computeIndicator("BB", { multiplier: -1 }, BARS_40), { code: "INVALID_PARAM" });
});
