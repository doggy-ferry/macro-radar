import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, VOLUMES_40, makeBars, plot } from "./fixtures.js";
import { assertSeriesClose, refSma } from "./reference.js";

test("VOL: raw volume, direction, and moving average", () => {
  const result = computeIndicator("VOL", { maLength: 20 }, BARS_40);
  assert.deepEqual(plot(result, "value"), [...VOLUMES_40]);
  assert.deepEqual(plot(result, "direction"), BARS_40.map((b) => (b.close >= b.open ? 1 : -1)));
  assertSeriesClose(plot(result, "ma"), refSma([...VOLUMES_40], 20));
  assert.deepEqual(result.metadata.plotWarmup, { value: 0, direction: 0, ma: 19 });
});

test("VOL: zero volume is reported as 0 (real data), not null", () => {
  assert.equal(plot(computeIndicator("VOL", {}, BARS_40), "value")[13], 0);
});

test("VOL: maLength 0 omits the average plot", () => {
  const result = computeIndicator("VOL", { maLength: 0 }, BARS_40);
  assert.deepEqual(result.plots.map((p) => p.key), ["value", "direction"]);
  assert.equal(result.metadata.warmup, 0);
});

test("VOL: hand-computed direction", () => {
  const bars = makeBars([10, 11, 11, 9], { volumes: [5, 6, 7, 8] });
  const result = computeIndicator("VOL", { maLength: 2 }, bars);
  assert.deepEqual(plot(result, "direction"), [1, 1, 1, -1]);
  assert.deepEqual(plot(result, "ma"), [null, 5.5, 6.5, 7.5]);
});

test("VOL: negative maLength rejected", () => {
  assert.throws(() => computeIndicator("VOL", { maLength: -1 }, BARS_40), { code: "INVALID_PARAM" });
});
