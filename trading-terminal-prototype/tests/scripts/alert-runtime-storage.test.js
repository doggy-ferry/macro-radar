import test from "node:test";
import assert from "node:assert/strict";
import {
  ALERT_RUNTIME_STORAGE_KEY, ALERT_RUNTIME_STORAGE_VERSION, ALERT_RUNTIME_STORAGE_LIMIT, ALERT_RUNTIME_STORAGE_MAX_CHARS,
  ALERT_RUNTIME_STORAGE_MAX_INPUT, ALERT_RUNTIME_STORAGE_MAX_WARNINGS, ALERT_RUNTIME_STORAGE_ERRORS,
  loadAlertRuntime, saveAlertRuntime,
} from "../../src/scripts/alert-runtime-storage.js";
import { createAlertState, ALERT_LIMITS } from "../../src/scripts/alert-policy.js";

const KEY = ALERT_RUNTIME_STORAGE_KEY;
const T0 = 1_793_000_000_000;
const fresh = () => ({ version: 1, previousCondition: false, lastEvaluatedBarTime: null, lastTriggeredBarTime: null, triggeredOnce: false, sequence: 0 });
const fired = (sequence = 1, at = T0) => ({ version: 1, previousCondition: true, lastEvaluatedBarTime: at, lastTriggeredBarTime: at, triggeredOnce: true, sequence });
const broken = () => ({ ...fresh(), sequence: 2 }); // triggeredOnce/sequence inconsistent

function memoryStorage(initial) {
  const data = new Map();
  if (initial !== undefined) data.set(KEY, initial);
  const writes = [];
  return {
    data, writes,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { writes.push(key); data.set(key, String(value)); },
  };
}
const envelope = (entries) => JSON.stringify({ version: 1, entries });
const loadRaw = (raw, options) => loadAlertRuntime(memoryStorage(raw), options);
const keysOf = (map) => [...map.keys()];

test("exports stable constants and a frozen error table", () => {
  assert.equal(KEY, "northstar.scriptAlertRuntime.v1");
  assert.equal(ALERT_RUNTIME_STORAGE_VERSION, 1);
  assert.equal(ALERT_RUNTIME_STORAGE_LIMIT, 1000);
  assert.ok(Number.isSafeInteger(ALERT_RUNTIME_STORAGE_MAX_CHARS) && ALERT_RUNTIME_STORAGE_MAX_CHARS > 0);
  assert.ok(Object.isFrozen(ALERT_RUNTIME_STORAGE_ERRORS));
  assert.ok(Object.isFrozen(loadAlertRuntime) && Object.isFrozen(saveAlertRuntime));
  for (const [name, code] of Object.entries(ALERT_RUNTIME_STORAGE_ERRORS)) assert.equal(name, code);
});

test("missing key loads an empty fresh Map with source missing", () => {
  const a = loadAlertRuntime(memoryStorage());
  const b = loadAlertRuntime(memoryStorage());
  assert.equal(a.source, "missing");
  assert.equal(a.states.size, 0);
  assert.deepEqual(a.warnings, []);
  assert.notEqual(a.states, b.states);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.warnings));
  assert.ok(!Object.isFrozen(a.states));
});

test("save writes the exact canonical envelope and load round-trips it in order", () => {
  const storage = memoryStorage();
  const states = new Map([["b|BTC|1m|0", fired(2)], ["a|ETH|5m|1", fresh()], ["10", fired(1, T0 + 60_000)]]);
  const result = saveAlertRuntime(storage, states);
  assert.deepEqual({ ok: result.ok, count: result.count, dropped: result.dropped, error: result.error }, { ok: true, count: 3, dropped: 0, error: null });
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.warnings));
  assert.equal(storage.data.get(KEY),
    '{"version":1,"entries":['
    + '["b|BTC|1m|0",{"version":1,"previousCondition":true,"lastEvaluatedBarTime":1793000000000,"lastTriggeredBarTime":1793000000000,"triggeredOnce":true,"sequence":2}],'
    + '["a|ETH|5m|1",{"version":1,"previousCondition":false,"lastEvaluatedBarTime":null,"lastTriggeredBarTime":null,"triggeredOnce":false,"sequence":0}],'
    + '["10",{"version":1,"previousCondition":true,"lastEvaluatedBarTime":1793000060000,"lastTriggeredBarTime":1793000060000,"triggeredOnce":true,"sequence":1}]]}');

  const loaded = loadAlertRuntime(storage);
  assert.equal(loaded.source, "v1");
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(keysOf(loaded.states), ["b|BTC|1m|0", "a|ETH|5m|1", "10"]); // integer-like key keeps its position
  assert.deepEqual(loaded.states.get("b|BTC|1m|0"), fired(2));
  for (const state of loaded.states.values()) assert.ok(Object.isFrozen(state));
});

test("output is deterministic across repeated saves and a JSON refresh cycle", () => {
  const states = new Map([["x", fired(5)], ["y", createAlertState()]]);
  const first = memoryStorage();
  saveAlertRuntime(first, states);
  const second = memoryStorage();
  saveAlertRuntime(second, new Map(states));
  assert.equal(first.data.get(KEY), second.data.get(KEY));

  // Simulated page refresh: storage contents survive only as a string.
  const refreshed = memoryStorage(JSON.stringify(JSON.parse(first.data.get(KEY))));
  const loaded = loadAlertRuntime(refreshed);
  saveAlertRuntime(refreshed, loaded.states);
  assert.equal(refreshed.data.get(KEY), first.data.get(KEY));
});

test("legacy plain-object format loads and is rewritten canonically", () => {
  const storage = memoryStorage(JSON.stringify({ "a|BTC": fired(3), "b|ETH": fresh() }));
  const loaded = loadAlertRuntime(storage);
  assert.equal(loaded.source, "legacy");
  assert.deepEqual(keysOf(loaded.states), ["a|BTC", "b|ETH"]);
  assert.deepEqual(loaded.states.get("a|BTC"), fired(3));
  saveAlertRuntime(storage, loaded.states);
  assert.equal(loadAlertRuntime(storage).source, "v1");
  assert.equal(JSON.parse(storage.data.get(KEY)).entries.length, 2);
});

test("legacy keys named version or entries with object values stay legacy", () => {
  const loaded = loadRaw(JSON.stringify({ version: fresh(), entries: fired() }));
  assert.equal(loaded.source, "legacy");
  assert.deepEqual(keysOf(loaded.states), ["version", "entries"]);
});

test("corrupt, unknown, and unsupported payloads load as invalid with a warning", () => {
  const cases = [
    "{not json", "", "null", "42", '"text"', "[]", "[[\"a\",{}]]",
    JSON.stringify({ version: 2, entries: [] }),
    JSON.stringify({ version: "1", entries: [] }),
    JSON.stringify({ version: 1 }),
    JSON.stringify({ version: 1, entries: {} }),
    JSON.stringify({ version: 1, entries: [], extra: true }),
    '{"version":1,"entries":[],"__proto__":{"polluted":true}}',
  ];
  for (const raw of cases) {
    const loaded = loadRaw(raw);
    assert.equal(loaded.source, "invalid", raw);
    assert.equal(loaded.states.size, 0, raw);
    assert.equal(loaded.warnings.length, 1, raw);
  }
  assert.match(loadRaw(JSON.stringify({ version: 2, entries: [] })).warnings[0], /不支持的告警状态存储版本 2/);
  assert.equal({}.polluted, undefined);
});

test("oversized payloads are rejected before parsing", () => {
  const raw = `{"version":1,"entries":[${" ".repeat(ALERT_RUNTIME_STORAGE_MAX_CHARS)}]}`;
  const loaded = loadRaw(raw);
  assert.equal(loaded.source, "invalid");
  assert.match(loaded.warnings[0], /超过/);
});

test("unusable or hostile storage never throws on load", () => {
  let getterCalls = 0;
  const accessorStorage = Object.defineProperty({}, "getItem", { get() { getterCalls += 1; return () => null; } });
  const cases = [
    undefined, null, 42, "storage", {}, { getItem: "nope" }, accessorStorage,
    { getItem() { throw new Error("SecurityError"); } },
    { getItem: () => 42 },
    { getItem: () => ({ toString() { throw new Error("hostile"); } }) },
    new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("trap"); } }),
  ];
  for (const storage of cases) {
    const loaded = loadAlertRuntime(storage);
    assert.equal(loaded.source, "invalid");
    assert.equal(loaded.states.size, 0);
    assert.equal(loaded.warnings.length, 1);
  }
  assert.equal(getterCalls, 0);
});

test("getItem inherited through a prototype (like Storage.prototype) is supported", () => {
  class FakeStorage { constructor(raw) { this.raw = raw; } getItem() { return this.raw; } setItem(_, value) { this.raw = value; } }
  const storage = new FakeStorage(envelope([["a", fresh()]]));
  assert.equal(loadAlertRuntime(storage).source, "v1");
  assert.equal(saveAlertRuntime(storage, new Map([["b", fresh()]])).ok, true);
  assert.deepEqual(keysOf(loadAlertRuntime(storage).states), ["b"]);
});

test("invalid entries are dropped individually with indexed or keyed warnings", () => {
  const loaded = loadRaw(envelope([
    ["ok1", fresh()],
    ["bad-state", broken()],
    "not-a-pair",
    ["only-key"],
    ["", fresh()],
    ["   ", fresh()],
    ["x".repeat(ALERT_LIMITS.maxIdLength + 1), fresh()],
    ["ctrl\u0007", fresh()],
    ["lone\ud800", fresh()],
    [7, fresh()],
    ["extra", { ...fresh(), extra: 1 }],
    ["ok2", fired()],
    ["x".repeat(ALERT_LIMITS.maxIdLength), fresh()],
  ]));
  assert.equal(loaded.source, "v1");
  assert.deepEqual(keysOf(loaded.states), ["ok1", "ok2", "x".repeat(ALERT_LIMITS.maxIdLength)]);
  assert.equal(loaded.dropped, 10);
  assert.equal(loaded.warnings.length, 10);
  assert.match(loaded.warnings[0], /^告警状态 "bad-state" 无效（.+），已丢弃$/);
  assert.match(loaded.warnings[1], /^第 3 条告警状态必须是 \[键, 状态\] 数组，已丢弃$/);
  assert.match(loaded.warnings[3], /^第 5 条告警状态的键无效/);
});

test("legacy entries are validated individually too", () => {
  const loaded = loadRaw(JSON.stringify({ good: fired(), bad: broken(), "": fresh(), nil: null }));
  assert.equal(loaded.source, "legacy");
  assert.deepEqual(keysOf(loaded.states), ["good"]);
  assert.equal(loaded.dropped, 3);
});

test("__proto__ and other prototype keys are inert data in both formats", () => {
  for (const raw of [envelope([["__proto__", fired()], ["constructor", fresh()]]), `{"__proto__":${JSON.stringify(fired())},"constructor":${JSON.stringify(fresh())}}`]) {
    const loaded = loadRaw(raw);
    assert.deepEqual(keysOf(loaded.states), ["__proto__", "constructor"]);
    assert.deepEqual(loaded.states.get("__proto__"), fired());
    const storage = memoryStorage();
    saveAlertRuntime(storage, loaded.states);
    assert.deepEqual(keysOf(loadAlertRuntime(storage).states), ["__proto__", "constructor"]);
  }
  assert.equal(Object.prototype.version, undefined);
  assert.equal({}.triggeredOnce, undefined);
});

test("duplicate keys keep the last valid occurrence at its newest position", () => {
  const loaded = loadRaw(envelope([["a", fired(1)], ["b", fresh()], ["a", fired(2)], ["c", fresh()], ["c", broken()]]));
  assert.deepEqual(keysOf(loaded.states), ["b", "a", "c"]);
  assert.equal(loaded.states.get("a").sequence, 2);
  assert.deepEqual(loaded.states.get("c"), fresh());
  assert.equal(loaded.dropped, 2);
  assert.ok(loaded.warnings.some((w) => /"a" 重复，已保留最后一条/.test(w)));

  const storage = memoryStorage();
  const saved = saveAlertRuntime(storage, [["a", fired(1)], ["b", fresh()], ["a", fired(4)]]);
  assert.deepEqual({ count: saved.count, dropped: saved.dropped }, { count: 2, dropped: 1 });
  assert.deepEqual(JSON.parse(storage.data.get(KEY)).entries.map(([key]) => key), ["b", "a"]);
});

test("load keeps only the newest LIMIT valid states", () => {
  const entries = Array.from({ length: ALERT_RUNTIME_STORAGE_LIMIT + 5 }, (_, i) => [`k${i}`, fired(i + 1)]);
  entries.splice(3, 0, ["bad", broken()]);
  const loaded = loadRaw(envelope(entries));
  assert.equal(loaded.states.size, ALERT_RUNTIME_STORAGE_LIMIT);
  assert.equal(keysOf(loaded.states)[0], "k5");
  assert.equal(keysOf(loaded.states).at(-1), `k${ALERT_RUNTIME_STORAGE_LIMIT + 4}`);
  assert.equal(loaded.dropped, 6);
  assert.match(loaded.warnings.at(-1), /已丢弃 5 条较旧的记录/);
});

test("options.limit may lower but never raise the cap; invalid options fall back", () => {
  const raw = envelope([["a", fresh()], ["b", fresh()], ["c", fresh()]]);
  assert.deepEqual(keysOf(loadRaw(raw, { limit: 2 }).states), ["b", "c"]);
  assert.equal(loadRaw(raw, { limit: 0 }).states.size, 0);
  assert.equal(loadRaw(raw, {}).warnings.length, 0);

  const many = new Map(Array.from({ length: ALERT_RUNTIME_STORAGE_LIMIT + 1 }, (_, i) => [`k${i}`, fresh()]));
  const clamped = saveAlertRuntime(memoryStorage(), many, { limit: 5000 });
  assert.deepEqual({ count: clamped.count, dropped: clamped.dropped }, { count: ALERT_RUNTIME_STORAGE_LIMIT, dropped: 1 });
  assert.match(clamped.warnings[0], /不能超过 1000/);

  let getterCalls = 0;
  const accessor = Object.defineProperty({}, "limit", { get() { getterCalls += 1; return 1; } });
  for (const options of [null, 5, "2", [], { limit: -1 }, { limit: 1.5 }, { limit: "2" }, { limit: Number.NaN }, accessor, new Map()]) {
    const loaded = loadRaw(raw, options);
    assert.equal(loaded.states.size, 3);
    assert.equal(loaded.warnings.length, 1);
  }
  assert.equal(getterCalls, 0);
});

test("save accepts arrays, generators, and Maps without mutating input", () => {
  const input = new Map([["a", fresh()], ["bad", broken()], ["b", fired()]]);
  const snapshot = [...input.entries()].map(([key, value]) => [key, { ...value }]);
  const result = saveAlertRuntime(memoryStorage(), input);
  assert.deepEqual({ ok: result.ok, count: result.count, dropped: result.dropped }, { ok: true, count: 2, dropped: 1 });
  assert.deepEqual([...input.entries()], snapshot);

  const pairs = [["a", fresh()], ["b", fired()]];
  const pairsCopy = structuredClone(pairs);
  assert.equal(saveAlertRuntime(memoryStorage(), pairs).count, 2);
  assert.deepEqual(pairs, pairsCopy);

  function* generate() { yield ["a", fresh()]; yield ["b", fired()]; }
  const storage = memoryStorage();
  assert.equal(saveAlertRuntime(storage, generate()).count, 2);
  assert.deepEqual(keysOf(loadAlertRuntime(storage).states), ["a", "b"]);

  const empty = memoryStorage();
  assert.equal(saveAlertRuntime(empty, new Map()).count, 0);
  assert.equal(empty.data.get(KEY), '{"version":1,"entries":[]}');
});

test("save drops malformed pairs, symbol keys, and accessor values without invoking getters", () => {
  let getterCalls = 0;
  const accessorPair = Object.defineProperty(["k"], 1, { get() { getterCalls += 1; return fresh(); }, enumerable: true });
  const accessorState = Object.defineProperty({ ...fresh() }, "sequence", { get() { getterCalls += 1; return 0; }, enumerable: true });
  const symbolState = { ...fresh(), [Symbol("x")]: 1 };
  const sparse = [["ok", fresh()]];
  Object.defineProperty(sparse, 1, { get() { getterCalls += 1; return ["x", fresh()]; } });
  const storage = memoryStorage();
  const result = saveAlertRuntime(storage, [...sparse.slice(0, 1), "nope", ["a", fresh(), "extra"], accessorPair, ["s", accessorState], ["sym", symbolState], [Symbol("key"), fresh()], ["ok2", fired()]]);
  assert.deepEqual({ ok: result.ok, count: result.count, dropped: result.dropped }, { ok: true, count: 2, dropped: 6 });
  assert.equal(saveAlertRuntime(memoryStorage(), sparse).dropped, 1);
  const map = new Map([[Symbol("k"), fresh()], [1, fresh()], ["s", accessorState]]);
  assert.deepEqual({ count: saveAlertRuntime(memoryStorage(), map).count, dropped: saveAlertRuntime(memoryStorage(), map).dropped }, { count: 0, dropped: 3 });
  assert.equal(getterCalls, 0);
  assert.deepEqual(keysOf(loadAlertRuntime(storage).states), ["ok", "ok2"]);
});

test("save rejects non-iterable and hostile iterables without writing", () => {
  let getterCalls = 0;
  const iteratorGetter = Object.defineProperty({}, Symbol.iterator, { get() { getterCalls += 1; return function* () {}; } });
  const throwing = { *[Symbol.iterator]() { yield ["a", fresh()]; throw new Error("boom"); } };
  const badStep = { [Symbol.iterator]: () => ({ next: () => 42 }) };
  const noNext = { [Symbol.iterator]: () => ({}) };
  const doneGetter = { [Symbol.iterator]: () => ({ next: () => Object.defineProperty({}, "done", { get() { getterCalls += 1; return true; } }) }) };
  const proxyMap = new Proxy(new Map([["a", fresh()]]), {});
  for (const states of [undefined, null, 42, {}, "ab", iteratorGetter, throwing, badStep, noNext, doneGetter, proxyMap]) {
    const storage = memoryStorage();
    const result = saveAlertRuntime(storage, states);
    assert.equal(result.ok, false);
    assert.equal(result.count, 0);
    assert.equal(result.error.code, ALERT_RUNTIME_STORAGE_ERRORS.INVALID_STATES);
    assert.ok(Object.isFrozen(result.error));
    assert.equal(storage.writes.length, 0);
  }
  assert.equal(getterCalls, 0);
});

test("save bounds unbounded iterables and huge sparse arrays", () => {
  const infinite = { *[Symbol.iterator]() { for (let i = 0; ; i += 1) yield [`k${i}`, fresh()]; } };
  const storage = memoryStorage();
  const result = saveAlertRuntime(storage, infinite);
  assert.equal(result.error.code, ALERT_RUNTIME_STORAGE_ERRORS.INPUT_TOO_LARGE);
  assert.equal(storage.writes.length, 0);
  const sparse = [];
  sparse.length = ALERT_RUNTIME_STORAGE_MAX_INPUT + 1;
  assert.equal(saveAlertRuntime(memoryStorage(), sparse).error.code, ALERT_RUNTIME_STORAGE_ERRORS.INPUT_TOO_LARGE);
});

test("save reports unusable storage and write failures without throwing", () => {
  const states = new Map([["a", fresh()]]);
  let getterCalls = 0;
  const accessorStorage = Object.defineProperty({}, "setItem", { get() { getterCalls += 1; return () => {}; } });
  for (const storage of [undefined, null, {}, { setItem: 1 }, { getItem: () => null }, accessorStorage]) {
    const result = saveAlertRuntime(storage, states);
    assert.deepEqual({ ok: result.ok, count: result.count, code: result.error.code }, { ok: false, count: 0, code: ALERT_RUNTIME_STORAGE_ERRORS.STORAGE_UNAVAILABLE });
  }
  assert.equal(getterCalls, 0);

  const quota = { setItem() { throw Object.assign(new Error("QuotaExceededError"), { name: "QuotaExceededError" }); } };
  const failed = saveAlertRuntime(quota, new Map([["a", fresh()], ["b", broken()]]));
  assert.deepEqual({ ok: failed.ok, count: failed.count, dropped: failed.dropped, code: failed.error.code }, { ok: false, count: 0, dropped: 1, code: ALERT_RUNTIME_STORAGE_ERRORS.WRITE_FAILED });
  assert.match(failed.error.message, /写入告警状态失败/);
});

test("worst-case full payload fits within the serialized size limit", () => {
  const maxEpoch = ALERT_LIMITS.maxEpochMs;
  const worst = { version: 1, previousCondition: true, lastEvaluatedBarTime: maxEpoch, lastTriggeredBarTime: maxEpoch, triggeredOnce: true, sequence: Number.MAX_SAFE_INTEGER };
  const states = new Map(Array.from({ length: ALERT_RUNTIME_STORAGE_LIMIT }, (_, i) => [`${i}`.padStart(4, "0") + '"'.repeat(ALERT_LIMITS.maxIdLength - 4), worst]));
  const storage = memoryStorage();
  const result = saveAlertRuntime(storage, states);
  assert.equal(result.ok, true);
  assert.equal(result.count, ALERT_RUNTIME_STORAGE_LIMIT);
  assert.ok(storage.data.get(KEY).length * 2 <= ALERT_RUNTIME_STORAGE_MAX_CHARS);
  const loaded = loadAlertRuntime(storage);
  assert.equal(loaded.states.size, ALERT_RUNTIME_STORAGE_LIMIT);
  assert.deepEqual(loaded.warnings, []);
});

test("warnings are capped with a summary line", () => {
  const entries = Array.from({ length: 50 }, (_, i) => [`bad${i}`, broken()]);
  const loaded = loadRaw(envelope(entries));
  assert.equal(loaded.dropped, 50);
  assert.equal(loaded.warnings.length, ALERT_RUNTIME_STORAGE_MAX_WARNINGS + 1);
  assert.equal(loaded.warnings.at(-1), `另有 ${50 - ALERT_RUNTIME_STORAGE_MAX_WARNINGS} 条警告已省略`);
});

test("loaded states are detached frozen copies and each call returns a fresh Map", () => {
  const storage = memoryStorage(envelope([["a", fired()]]));
  const first = loadAlertRuntime(storage);
  const second = loadAlertRuntime(storage);
  assert.notEqual(first.states, second.states);
  assert.notEqual(first.states.get("a"), second.states.get("a"));
  assert.ok(Object.isFrozen(first.states.get("a")));
  first.states.set("b", createAlertState());
  first.states.delete("a");
  assert.deepEqual(keysOf(second.states), ["a"]);

  const original = fired();
  const input = new Map([["a", original]]);
  const saved = memoryStorage();
  saveAlertRuntime(saved, input);
  assert.equal(input.get("a"), original);
  assert.ok(!Object.isFrozen(original));
});
