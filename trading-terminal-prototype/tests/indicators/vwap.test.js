import test from "node:test";
import assert from "node:assert/strict";
import { computeIndicator } from "../../src/indicators/index.js";
import { BARS_40, plot } from "./fixtures.js";
import { assertSeriesClose } from "./reference.js";

/** Bars where high = low = close so hlc3 equals the given price. */
const flatBars = (rows) => rows.map(([iso, price, volume]) => ({
  time: typeof iso === "number" ? iso : Date.parse(iso), open: price, high: price, low: price, close: price, volume,
}));
const vwap = (params, rows) => plot(computeIndicator("VWAP", params, flatBars(rows)), "value");

test("VWAP cumulative: running sum(price*volume)/sum(volume) over full history", () => {
  const values = vwap({ anchor: "cumulative" }, [
    ["2026-01-05T14:30:00Z", 10, 1], ["2026-01-06T14:30:00Z", 20, 2], ["2026-01-07T14:30:00Z", 30, 3],
  ]);
  assertSeriesClose(values, [10, 50 / 3, 70 / 3]);
});

test("VWAP cumulative: matches manual hlc3 computation on the 40-bar fixture", () => {
  let pv = 0, v = 0;
  const expected = BARS_40.map((b) => {
    pv += ((b.high + b.low + b.close) / 3) * b.volume; v += b.volume;
    return v > 0 ? pv / v : null;
  });
  assertSeriesClose(plot(computeIndicator("VWAP", { anchor: "cumulative" }, BARS_40), "value"), expected);
});

test("VWAP session: resets at UTC midnight by default", () => {
  const values = vwap({}, [
    ["2026-01-05T23:58:00Z", 10, 1], ["2026-01-05T23:59:00Z", 20, 1],
    ["2026-01-06T00:00:00Z", 30, 1], ["2026-01-06T00:01:00Z", 40, 3],
  ]);
  assertSeriesClose(values, [10, 15, 30, 37.5]);
});

test("VWAP session: America/New_York across DST start (2026-03-08)", () => {
  const values = vwap({ timeZone: "America/New_York" }, [
    ["2026-03-07T16:00:00Z", 10, 1], // 11:00 EST Mar 7
    ["2026-03-08T04:30:00Z", 20, 1], // 23:30 EST Mar 7
    ["2026-03-08T05:30:00Z", 30, 1], // 00:30 EST Mar 8 -> new session
    ["2026-03-08T07:30:00Z", 40, 1], // 03:30 EDT Mar 8
    ["2026-03-09T03:30:00Z", 50, 1], // 23:30 EDT Mar 8
    ["2026-03-09T04:30:00Z", 60, 1], // 00:30 EDT Mar 9 -> new session (fixed -5h offset would miss this)
  ]);
  assertSeriesClose(values, [10, 15, 30, 35, 40, 60]);
});

test("VWAP session: America/New_York across DST end (2026-11-01)", () => {
  const values = vwap({ timeZone: "America/New_York" }, [
    ["2026-11-01T03:30:00Z", 10, 1], // 23:30 EDT Oct 31
    ["2026-11-01T04:30:00Z", 20, 1], // 00:30 EDT Nov 1 -> new session
    ["2026-11-01T05:30:00Z", 30, 1], // 01:30 EDT
    ["2026-11-01T06:30:00Z", 40, 1], // 01:30 EST (repeated wall-clock hour)
    ["2026-11-02T04:30:00Z", 50, 1], // 23:30 EST Nov 1 (fixed -4h offset would start a new session)
    ["2026-11-02T05:30:00Z", 60, 1], // 00:30 EST Nov 2 -> new session
  ]);
  assertSeriesClose(values, [10, 20, 25, 30, 35, 60]);
});

test("VWAP session: custom session start (18:00 New York futures day)", () => {
  const values = vwap({ timeZone: "America/New_York", sessionStartMinute: 18 * 60 }, [
    ["2026-01-05T22:59:00Z", 10, 1], // 17:59 EST
    ["2026-01-05T23:00:00Z", 20, 1], // 18:00 EST -> new session
    ["2026-01-06T15:00:00Z", 30, 1], // 10:00 EST next day, same session
    ["2026-01-06T23:00:00Z", 40, 1], // 18:00 EST -> new session
  ]);
  assertSeriesClose(values, [10, 20, 25, 40]);
});

test("VWAP: zero cumulative volume is null, not a fabricated price", () => {
  assert.deepEqual(vwap({ anchor: "cumulative" }, [
    ["2026-01-05T14:30:00Z", 10, 0], ["2026-01-05T14:31:00Z", 20, 0], ["2026-01-05T14:32:00Z", 30, 2],
  ]), [null, null, 30]);
  // a new session that opens with zero volume is null until volume trades
  assert.deepEqual(vwap({}, [
    ["2026-01-05T23:59:00Z", 10, 5], ["2026-01-06T00:00:00Z", 20, 0], ["2026-01-06T00:01:00Z", 30, 1],
  ]), [10, null, 30]);
});

test("VWAP: other price sources", () => {
  const bars = [{ time: Date.parse("2026-01-05T14:30:00Z"), open: 1, high: 4, low: 2, close: 3, volume: 1 }];
  assert.deepEqual(plot(computeIndicator("VWAP", { source: "close" }, bars), "value"), [3]);
  assert.deepEqual(plot(computeIndicator("VWAP", { source: "ohlc4" }, bars), "value"), [2.5]);
});

test("VWAP: invalid params are rejected", () => {
  for (const params of [
    { timeZone: "Mars/Olympus_Mons" }, { timeZone: 5 }, { anchor: "week" },
    { sessionStartMinute: 1440 }, { sessionStartMinute: -1 }, { sessionStartMinute: 30.5 },
  ]) {
    assert.throws(() => computeIndicator("VWAP", params, BARS_40), { code: "INVALID_PARAM" }, JSON.stringify(params));
  }
});
