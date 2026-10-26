import test from "node:test";
import assert from "node:assert/strict";
import { seriesKey } from "../../src/data/index.js";

test("seriesKey: follows symbol|timeframe|session|adjust|dataVersion", () => {
  assert.equal(seriesKey("BINANCE:BTCUSDT", "1m", "regular", "none", 3), "BINANCE:BTCUSDT|1m|regular|none|3");
  assert.equal(seriesKey("AAPL", 60000, "extended", "split", "v2"), "AAPL|60000|extended|split|v2");
});

test("seriesKey: is stable across calls", () => {
  const args = ["ES1!", "5m", "regular", "back-adjusted", 7];
  assert.equal(seriesKey(...args), seriesKey(...args));
});

test("seriesKey: every component distinguishes the key", () => {
  const base = ["AAPL", "1m", "regular", "none", 1];
  const keys = new Set([seriesKey(...base)]);
  const variants = ["MSFT", "5m", "extended", "split", 2];
  for (let i = 0; i < base.length; i++) {
    const args = [...base];
    args[i] = variants[i];
    keys.add(seriesKey(...args));
  }
  assert.equal(keys.size, base.length + 1);
});

test("seriesKey: separator characters cannot cause collisions", () => {
  const a = seriesKey("A|B", "1m", "s", "a", 1);
  const b = seriesKey("A", "B|1m", "s", "a", 1);
  assert.notEqual(a, b);
  assert.equal(a.split("|").length, 5);
  assert.notEqual(seriesKey("A%7C", "1m", "s", "a", 1), seriesKey("A|", "1m", "s", "a", 1));
});

test("seriesKey: rejects empty or mistyped parts", () => {
  for (const args of [
    ["", "1m", "s", "a", 1],
    ["A", null, "s", "a", 1],
    ["A", "1m", undefined, "a", 1],
    ["A", "1m", "s", {}, 1],
    ["A", "1m", "s", "a", -1],
    ["A", "1m", "s", "a", 1.5],
  ]) {
    assert.throws(() => seriesKey(...args), (e) => e.code === "INVALID_KEY_PART");
  }
});
