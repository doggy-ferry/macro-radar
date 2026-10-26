import test from "node:test";
import assert from "node:assert/strict";
import { BarStoreError, MarketSeriesError, MarketSeriesRegistry, seriesKey } from "../../src/data/index.js";
import { MINUTE, T0, bar, bars, times } from "./fixtures.js";

const ID = Object.freeze({ symbol: "AAPL", timeframe: "1m", session: "regular", adjust: "none", dataVersion: 1 });

function setup(identity = ID) {
  const registry = new MarketSeriesRegistry();
  const key = registry.ensureSeries(identity, { timeframeMs: MINUTE });
  return { registry, key };
}

const split = (i, ratio = 4) => ({ type: "split", time: T0 + i * MINUTE, ratio });
const dividend = (i, amount = 0.25) => ({ type: "dividend", time: T0 + i * MINUTE, amount });

test("identity: key uses seriesKey and every identity part isolates series", () => {
  const registry = new MarketSeriesRegistry();
  const base = registry.ensureSeries(ID, { timeframeMs: MINUTE });
  assert.equal(base, seriesKey("AAPL", "1m", "regular", "none", 1));
  assert.equal(registry.ensureSeries({ ...ID }, { timeframeMs: MINUTE }), base);

  const variants = [
    { symbol: "MSFT" }, { timeframe: "5m" }, { session: "extended" }, { adjust: "split" }, { dataVersion: 2 },
  ].map((change) => registry.ensureSeries({ ...ID, ...change }, { timeframeMs: MINUTE }));
  assert.equal(new Set([base, ...variants]).size, 6);

  registry.merge(base, { mode: "history", bars: bars([0, 1]) });
  for (const key of variants) assert.equal(registry.snapshot(key).bars.length, 0);
  assert.equal(registry.snapshot(base).bars.length, 2);
  assert.deepEqual(registry.keys(), [base, ...variants].sort());
});

test("identity: explicit timeframeMs is required and must match an existing series", () => {
  const registry = new MarketSeriesRegistry();
  assert.throws(() => registry.ensureSeries(ID, {}), (e) => e instanceof BarStoreError && e.code === "MISSING_TIMEFRAME");
  assert.throws(() => registry.ensureSeries(ID, { timeframeMs: 0 }), (e) => e.code === "INVALID_TIMEFRAME");
  registry.ensureSeries(ID, { timeframeMs: MINUTE });
  assert.throws(() => registry.ensureSeries(ID, { timeframeMs: 5 * MINUTE }),
    (e) => e instanceof MarketSeriesError && e.code === "TIMEFRAME_MISMATCH");
});

test("merge: history then overlapping refresh replaces equal timestamps deterministically", () => {
  const { registry, key } = setup();
  const first = registry.merge(key, { mode: "history", bars: bars([0, 1, 2, 3]) });
  assert.equal(first.version, 1);
  const refresh = registry.merge(key, { mode: "refresh", bars: [bar(2), bar(3, 500), bar(4)] });
  assert.deepEqual(
    { added: refresh.bars.added, replaced: refresh.bars.replaced, unchanged: refresh.bars.unchanged, version: refresh.version },
    { added: 1, replaced: 1, unchanged: 1, version: 2 },
  );
  const snap = registry.snapshot(key);
  assert.deepEqual(times(snap.bars), [0, 1, 2, 3, 4]);
  assert.equal(snap.bars[3].close, 500);

  const noop = registry.merge(key, { mode: "refresh", bars: [bar(4)] });
  assert.equal(noop.changed, false);
  assert.equal(noop.version, 2);
});

test("merge: prepend pagination adds older bars and reports gaps without filling them", () => {
  const { registry, key } = setup();
  registry.merge(key, { mode: "history", bars: bars([10, 11, 12]) });
  const page = registry.merge(key, { mode: "prepend", bars: bars([5, 6, 7, 10]) });
  assert.equal(page.bars.added, 3);
  assert.equal(page.bars.unchanged, 1);
  const snap = registry.snapshot(key);
  assert.deepEqual(times(snap.bars), [5, 6, 7, 10, 11, 12]);
  assert.deepEqual(snap.range, { from: T0 + 5 * MINUTE, to: T0 + 12 * MINUTE });
  assert.equal(snap.gaps.length, 1);
  assert.equal(snap.gaps[0].missingBars, 2);
});

test("merge: invalid bars are reported, never stored", () => {
  const { registry, key } = setup();
  const result = registry.merge(key, { mode: "history", bars: [bar(0), { ...bar(1), close: NaN }] });
  assert.equal(result.bars.rejected.length, 1);
  assert.deepEqual(times(registry.snapshot(key).bars), [0]);
});

test("metadata: shallow-merged, stored apart from bars, and change-detected", () => {
  const { registry, key } = setup();
  registry.merge(key, { mode: "history", bars: [], metadata: { source: "yahoo", delayed: true, tz: "America/New_York" } });
  const same = registry.merge(key, { mode: "refresh", bars: [], metadata: { delayed: true } });
  assert.equal(same.metadataChanged, false);
  assert.equal(same.version, 1);
  const next = registry.merge(key, { mode: "refresh", bars: [], metadata: { delayed: false } });
  assert.equal(next.metadataChanged, true);
  const snap = registry.snapshot(key);
  assert.deepEqual(snap.metadata, { source: "yahoo", delayed: false, tz: "America/New_York" });
  assert.equal(snap.bars.length, 0);
  assert.equal(snap.barsVersion, 0);
});

test("events: deduped by stable identity, ascending, last valid wins", () => {
  const { registry, key } = setup();
  registry.merge(key, { mode: "history", bars: [], events: [dividend(30), split(10), { id: "x1", type: "dividend", time: T0, amount: 1 }] });
  const result = registry.merge(key, {
    mode: "refresh",
    bars: [],
    events: [split(10), dividend(30, 0.5), dividend(30, 0.75), { id: "x1", type: "dividend", time: T0, amount: 2 }, { type: "", time: T0 }],
  });
  assert.deepEqual(
    { added: result.events.added, replaced: result.events.replaced, unchanged: result.events.unchanged, duplicates: result.events.duplicates },
    { added: 0, replaced: 2, unchanged: 1, duplicates: 1 },
  );
  assert.deepEqual(result.events.rejected, [{ index: 4, reason: "INVALID_TYPE", field: "type" }]);
  const { events } = registry.snapshot(key);
  assert.deepEqual(events.map((e) => [e.type, (e.time - T0) / MINUTE]), [["dividend", 0], ["split", 10], ["dividend", 30]]);
  assert.equal(events[0].amount, 2);
  assert.equal(events[2].amount, 0.75);
});

test("events: same-time events order by type independent of arrival", () => {
  const a = setup();
  const b = setup();
  a.registry.merge(a.key, { mode: "history", bars: [], events: [split(5), dividend(5)] });
  b.registry.merge(b.key, { mode: "history", bars: [], events: [dividend(5), split(5)] });
  assert.deepEqual(a.registry.snapshot(a.key).events, b.registry.snapshot(b.key).events);
  assert.equal(a.registry.snapshot(a.key).events[0].type, "dividend");
});

test("snapshot: frozen, detached, and unaffected by later merges or input mutation", () => {
  const { registry, key } = setup();
  const input = { mode: "history", bars: bars([0, 1]), events: [split(1)], metadata: { source: "fixture", tags: ["a"] } };
  registry.merge(key, input);
  input.bars[0].close = -1;
  input.events[0].ratio = 99;
  input.metadata.tags.push("b");

  const snap = registry.snapshot(key);
  for (const value of [snap, snap.bars, snap.bars[0], snap.events, snap.events[0], snap.metadata, snap.metadata.tags, snap.identity, snap.range, snap.gaps]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.throws(() => { snap.bars.push(bar(9)); }, TypeError);
  assert.equal(snap.bars[0].close, 100);
  assert.equal(snap.events[0].ratio, 4);
  assert.deepEqual(snap.metadata.tags, ["a"]);

  registry.merge(key, { mode: "refresh", bars: [bar(1, 300), bar(2)], events: [split(1, 2)], metadata: { source: "other" } });
  assert.deepEqual(times(snap.bars), [0, 1]);
  assert.equal(snap.bars[1].close, 101);
  assert.equal(snap.events[0].ratio, 4);
  assert.equal(snap.metadata.source, "fixture");
  assert.equal(snap.version, 1);
  assert.equal(registry.snapshot(key).version, 2);
});

test("snapshot: asOf/from/to hide later bars, events, gaps, and range", () => {
  const { registry, key } = setup();
  registry.merge(key, { mode: "history", bars: bars([0, 1, 2, 5, 6, 10]), events: [split(1), dividend(6)] });
  const asOf = registry.snapshot(key, { asOf: T0 + 2 * MINUTE });
  assert.deepEqual(times(asOf.bars), [0, 1, 2]);
  assert.deepEqual(asOf.range, { from: T0, to: T0 + 2 * MINUTE });
  assert.deepEqual(asOf.gaps, []);
  assert.deepEqual(asOf.events.map((e) => e.type), ["split"]);

  const window = registry.snapshot(key, { from: T0 + MINUTE, to: T0 + 9 * MINUTE, asOf: T0 + 6 * MINUTE });
  assert.deepEqual(times(window.bars), [1, 2, 5, 6]);
  assert.equal(window.gaps.length, 1);
  assert.deepEqual(window.events.map((e) => e.type), ["split", "dividend"]);

  const empty = registry.snapshot(key, { asOf: T0 - 1 });
  assert.deepEqual([empty.bars.length, empty.events.length, empty.range], [0, 0, null]);
});

test("requests: a superseded response is rejected without mutating the series", () => {
  const { registry, key } = setup();
  const older = registry.beginRequest(key, "refresh");
  const newer = registry.beginRequest(key, "refresh");
  assert.deepEqual([older.generation, newer.generation], [1, 2]);
  assert.equal(registry.isCurrent(older), false);

  const stale = registry.applyResponse(older, { mode: "refresh", bars: bars([0]), events: [split(0)], metadata: { a: 1 } });
  assert.deepEqual({ accepted: stale.accepted, reason: stale.reason }, { accepted: false, reason: "SUPERSEDED" });
  const untouched = registry.snapshot(key);
  assert.deepEqual([untouched.version, untouched.bars.length, untouched.events.length, untouched.metadata], [0, 0, 0, {}]);

  const fresh = registry.applyResponse(newer, { mode: "refresh", bars: bars([0, 1]) });
  assert.equal(fresh.accepted, true);
  assert.equal(fresh.generation, 2);
  assert.equal(registry.applyResponse(newer, { mode: "refresh", bars: [bar(1, 900)] }).reason, "SETTLED");
  assert.equal(registry.snapshot(key).bars[1].close, 101);
});

test("requests: channels are independent; invalidate and remove make tokens stale", () => {
  const { registry, key } = setup();
  const page = registry.beginRequest(key, "prepend");
  registry.beginRequest(key, "refresh");
  assert.equal(registry.isCurrent(page), true);

  assert.equal(registry.invalidateRequests(key), 2);
  assert.equal(registry.applyResponse(page, { mode: "prepend", bars: bars([0]) }).reason, "INVALIDATED");

  const pending = registry.beginRequest(key, "history");
  assert.equal(registry.remove(key), true);
  registry.ensureSeries(ID, { timeframeMs: MINUTE });
  assert.equal(registry.applyResponse(pending, { mode: "history", bars: bars([0]) }).reason, "SERIES_REMOVED");
  assert.equal(registry.snapshot(key).bars.length, 0);
});

test("requests: invalid payload on a current token throws and keeps the token pending", () => {
  const { registry, key } = setup();
  const token = registry.beginRequest(key, "history");
  assert.throws(() => registry.applyResponse(token, { mode: "history", bars: "nope" }), (e) => e.code === "INVALID_PAYLOAD");
  assert.equal(registry.isCurrent(token), true);
  assert.throws(() => registry.applyResponse(token, { mode: "refresh", bars: [] }), (e) => e.code === "INVALID_TOKEN");
  assert.equal(registry.applyResponse(token, { mode: "history", bars: bars([0]) }).accepted, true);
});

test("invalid inputs: explicit error codes and no partial mutation", () => {
  const { registry, key } = setup();
  const other = new MarketSeriesRegistry();
  const foreign = other.beginRequest(other.ensureSeries(ID, { timeframeMs: MINUTE }), "history");
  const cases = [
    [() => registry.ensureSeries(null, { timeframeMs: MINUTE }), "INVALID_IDENTITY"],
    [() => registry.ensureSeries({ ...ID, symbol: "" }, { timeframeMs: MINUTE }), "INVALID_KEY_PART"],
    [() => registry.ensureSeries(ID, null), "INVALID_PAYLOAD"],
    [() => registry.snapshot("missing"), "UNKNOWN_SERIES"],
    [() => registry.beginRequest(key, "live"), "INVALID_MODE"],
    [() => registry.merge(key, { mode: "append", bars: [] }), "INVALID_MODE"],
    [() => registry.merge(key, null), "INVALID_PAYLOAD"],
    [() => registry.merge(key, { mode: "history", bars: bars([0]), events: {} }), "INVALID_PAYLOAD"],
    [() => registry.merge(key, { mode: "history", bars: bars([0]), metadata: { bad: NaN } }), "INVALID_PAYLOAD"],
    [() => registry.merge(key, { mode: "history", bars: bars([0]), metadata: [] }), "INVALID_PAYLOAD"],
    [() => registry.applyResponse({ key, mode: "history", generation: 1 }, { mode: "history", bars: [] }), "INVALID_TOKEN"],
    [() => registry.applyResponse(foreign, { mode: "history", bars: [] }), "INVALID_TOKEN"],
    [() => registry.snapshot(key, { asOf: "later" }), "INVALID_RANGE"],
  ];
  for (const [run, code] of cases) assert.throws(run, (e) => e.code === code, code);
  assert.equal(registry.snapshot(key).version, 0);
  assert.equal(registry.snapshot(key).bars.length, 0);
});

test("events: invalid entries are reported with reasons and prototype keys stay inert", () => {
  const { registry, key } = setup();
  const result = registry.merge(key, {
    mode: "history",
    bars: [],
    events: [null, { type: "split", time: 1.5 }, { type: "split", time: T0, id: "" }, { type: "split", time: T0, ratio: () => 1 },
      JSON.parse(`{"type":"split","time":${T0},"__proto__":{"polluted":true}}`)],
  });
  assert.deepEqual(result.events.rejected.map((r) => r.reason), ["NOT_OBJECT", "INVALID_TIME", "INVALID_ID", "INVALID_FIELD"]);
  const [event] = registry.snapshot(key).events;
  assert.equal(Object.getPrototypeOf(event), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual(Object.keys(event), ["type", "time", "__proto__"]);
});
