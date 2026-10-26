import assert from "node:assert/strict";
import test from "node:test";

import { captureViewportAnchor, restoreViewportAnchor } from "../../src/chart/viewport-anchor.js";

const bars = (...times) => times.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 }));

test("prepended history keeps the same first visible candle and width", () => {
  const before = bars(300, 400, 500, 600);
  const anchor = captureViewportAnchor(before, { start: 1.25, end: 4.25 });
  const restored = restoreViewportAnchor(bars(100, 200, 300, 400, 500, 600), anchor);
  assert.deepEqual(restored, { start: 3.25, end: 6.25 });
});

test("appended live bars do not move a historical viewport", () => {
  const before = bars(100, 200, 300, 400);
  const anchor = captureViewportAnchor(before, { start: 1, end: 3 });
  assert.deepEqual(restoreViewportAnchor(bars(100, 200, 300, 400, 500), anchor), { start: 1, end: 3 });
});

test("a replaced forming candle keeps the viewport stable", () => {
  const before = bars(100, 200, 300, 400);
  const anchor = captureViewportAnchor(before, { start: 2.5, end: 5.5 });
  assert.deepEqual(restoreViewportAnchor(bars(100, 200, 300, 400), anchor), { start: 2.5, end: 5.5 });
});

test("a missing anchor candle falls forward deterministically", () => {
  const anchor = captureViewportAnchor(bars(100, 200, 300), { start: 1, end: 3 });
  assert.deepEqual(restoreViewportAnchor(bars(100, 250, 300), anchor), { start: 1, end: 3 });
});

test("Date bars are supported without mutating input", () => {
  const source = bars(new Date(100), new Date(200), new Date(300));
  const anchor = captureViewportAnchor(source, { start: 1.5, end: 3.5 });
  assert.deepEqual(anchor, { time: 200, offset: 0.5, width: 2 });
  assert.equal(source[1].time.getTime(), 200);
});

test("empty or invalid input returns null", () => {
  assert.equal(captureViewportAnchor([], { start: 0, end: 1 }), null);
  assert.equal(restoreViewportAnchor([], { time: 1, offset: 0, width: 1 }), null);
  assert.equal(captureViewportAnchor(bars(100), { start: NaN, end: 1 }), null);
});

