import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  INDICATOR_INSTANCE_ERRORS, INDICATOR_INSTANCE_LIMITS, INDICATOR_INSTANCE_VERSION, IndicatorInstanceError,
  addIndicatorInstance, createIndicatorInstance, createIndicatorInstanceCollection, duplicateIndicatorInstance,
  getIndicatorInstance, listIndicatorInstances, migrateLegacyIndicatorState, moveIndicatorInstance, normalizeIndicatorInstance,
  normalizeIndicatorInstanceCollection, removeIndicatorInstance, renameIndicatorInstance,
  replaceIndicatorInstanceSettings, serializeIndicatorInstanceCollection,
} from "../../src/indicators/indicator-instances.js";

const E = INDICATOR_INSTANCE_ERRORS;
const L = INDICATOR_INSTANCE_LIMITS;
let trapCalls = 0;
const trap = () => { trapCalls += 1; throw new Error("hostile code must not run"); };
const throwingTrap = () => { throw new Error("expected trap failure"); };
// Module guards swallow thrown errors, so a rejection alone cannot prove that a getter stayed untouched.
afterEach(() => { const calls = trapCalls; trapCalls = 0; assert.equal(calls, 0, "hostile code ran"); });
const hostile = (target, key) => Object.defineProperty(target, key, { get: trap, enumerable: true, configurable: true });
const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof IndicatorInstanceError && error.code === code);
const settings = (extra = {}) => ({ period: 20, color: "#f3b23f", width: 1.5, visible: true, pane: "main", subPane: "pane-MA20", ...extra });
const instance = (id = "i1", extra = {}) => ({ id, definitionId: "MA20", name: `${String(id).slice(0, 8)} name`, settings: settings(), ...extra });
const collectionOf = (...ids) => createIndicatorInstanceCollection(ids.map((id) => instance(id)));
const idsOf = (collection) => collection.instances.map((item) => item.id);
const withSetting = (value) => instance("a", { settings: { value } });

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const key of Reflect.ownKeys(value)) assertDeepFrozen(value[key], `${path}.${String(key)}`);
}

/** No object reachable from `left` may also be reachable from `right`. */
function assertNoSharedReferences(left, right) {
  const reachable = new Set();
  const walk = (value, visit) => {
    if (value === null || typeof value !== "object") return;
    visit(value);
    for (const key of Object.keys(value)) walk(value[key], visit);
  };
  walk(left, (value) => reachable.add(value));
  walk(right, (value) => assert.equal(reachable.has(value), false, "output shares a reference"));
}

test("public constants describe schema version 1", () => {
  assert.equal(INDICATOR_INSTANCE_VERSION, 1);
  assert.equal(L.instances, 100);
  assert.equal(L.nameLength, 80);
  assert.equal(L.idLength, "legacy:".length + L.definitionIdLength);
  assert.ok(Object.isFrozen(L));
  assert.ok(Object.isFrozen(E));
  const error = new IndicatorInstanceError(E.NOT_FOUND, "x", { id: "a" });
  assert.equal(error.name, "IndicatorInstanceError");
  assert.equal(error.code, E.NOT_FOUND);
  assert.ok(Object.isFrozen(error.details));
});

test("three instances may share one definitionId with independent names and settings", () => {
  const collection = createIndicatorInstanceCollection([
    instance("a", { name: "MA 10", settings: settings({ period: 10, color: "#111111" }) }),
    instance("b", { name: "MA 20", settings: settings({ period: 20, pane: "sub", subPane: "pane-x" }) }),
    instance("c", { name: "MA 20", settings: settings({ period: 50, visible: false }) }),
  ]);
  assert.deepEqual(collection.instances.map((item) => item.definitionId), ["MA20", "MA20", "MA20"]);
  assert.deepEqual(collection.instances.map((item) => item.settings.period), [10, 20, 50]);
  assert.deepEqual(collection.instances.map((item) => item.name), ["MA 10", "MA 20", "MA 20"]);
  const edited = replaceIndicatorInstanceSettings(collection, "b", settings({ period: 21 }));
  assert.deepEqual(edited.instances.map((item) => item.settings.period), [10, 21, 50]);
  assert.equal(getIndicatorInstance(edited, "c").settings.visible, false);
});

test("create and normalize return the canonical v1 shape", () => {
  assert.deepEqual(createIndicatorInstanceCollection(), { version: 1, instances: [] });
  const created = createIndicatorInstance(instance("a", { name: "  MA 20  " }));
  assert.deepEqual(created, instance("a", { name: "MA 20" }));
  assert.deepEqual(Object.keys(created), ["id", "definitionId", "name", "settings"]);
  assert.deepEqual(normalizeIndicatorInstance(created), created);
  assertDeepFrozen(created);
  assertDeepFrozen(createIndicatorInstanceCollection([created]));
  assert.deepEqual(createIndicatorInstance(instance("a", { settings: {} })).settings, {});
});

test("add appends and rejects duplicate ids without touching the input collection", () => {
  const empty = createIndicatorInstanceCollection();
  const one = addIndicatorInstance(empty, instance("a"));
  const two = addIndicatorInstance(one, instance("b"));
  assert.deepEqual(idsOf(empty), []);
  assert.deepEqual(idsOf(one), ["a"]);
  assert.deepEqual(idsOf(two), ["a", "b"]);
  throwsCode(() => addIndicatorInstance(two, instance("a", { definitionId: "RSI" })), E.DUPLICATE_ID);
  throwsCode(() => createIndicatorInstanceCollection([instance("a"), instance("a")]), E.DUPLICATE_ID);
  throwsCode(() => addIndicatorInstance(two, { id: "c" }), E.INVALID_INSTANCE);
  assertDeepFrozen(two);
});

test("duplicate copies the full payload, inserts after the source and shares nothing", () => {
  const source = instance("b", { settings: settings({ inputs: { length: 5 }, plots: [{ color: "#fff" }], future: { nested: [1] } }) });
  const collection = createIndicatorInstanceCollection([instance("a"), source, instance("c")]);
  const next = duplicateIndicatorInstance(collection, "b", { id: "b2" });
  assert.deepEqual(idsOf(next), ["a", "b", "b2", "c"]);
  const copy = getIndicatorInstance(next, "b2");
  assert.equal(copy.definitionId, "MA20");
  assert.equal(copy.name, "b name");
  assert.deepEqual(copy.settings, source.settings);
  assertNoSharedReferences(next.instances[1], next.instances[2]);
  assertNoSharedReferences(next, collection);
  assertNoSharedReferences(next, source);
  assert.deepEqual(idsOf(collection), ["a", "b", "c"]);
  assertDeepFrozen(next);
  assert.equal(getIndicatorInstance(duplicateIndicatorInstance(collection, "b", { id: "x", name: "  副本  " }), "x").name, "副本");
  assert.deepEqual(idsOf(duplicateIndicatorInstance(collection, "c", { id: "x" })), ["a", "b", "c", "x"]);
});

test("duplicate honours an explicit index and rejects invalid ones", () => {
  const collection = collectionOf("a", "b", "c");
  assert.deepEqual(idsOf(duplicateIndicatorInstance(collection, "c", { id: "x", index: 0 })), ["x", "a", "b", "c"]);
  assert.deepEqual(idsOf(duplicateIndicatorInstance(collection, "a", { id: "x", index: 3 })), ["a", "b", "c", "x"]);
  assert.deepEqual(idsOf(duplicateIndicatorInstance(collection, "a", { id: "x", index: undefined })), ["a", "x", "b", "c"]);
  for (const index of [-1, 4, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) {
    throwsCode(() => duplicateIndicatorInstance(collection, "a", { id: "x", index }), E.INVALID_ARGUMENT);
  }
});

test("duplicate rejects missing sources, id collisions, bad input and a full chart", () => {
  const collection = collectionOf("a", "b");
  throwsCode(() => duplicateIndicatorInstance(collection, "missing", { id: "x" }), E.NOT_FOUND);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", { id: "a" }), E.DUPLICATE_ID);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", { id: "b" }), E.DUPLICATE_ID);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", {}), E.INVALID_ARGUMENT);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", "x"), E.INVALID_ARGUMENT);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", { id: "x", settings: {} }), E.INVALID_ARGUMENT);
  throwsCode(() => duplicateIndicatorInstance(collection, "a", { id: "x", name: " " }), E.INVALID_ARGUMENT);
  throwsCode(() => duplicateIndicatorInstance(collection, 1, { id: "x" }), E.INVALID_ARGUMENT);
  const full = collectionOf(...Array.from({ length: L.instances }, (_, index) => `i${index}`));
  throwsCode(() => duplicateIndicatorInstance(full, "i0", { id: "x" }), E.CAPACITY_EXCEEDED);
});

test("rename and replace change one instance and keep identity and order", () => {
  const collection = collectionOf("a", "b", "c");
  const renamed = renameIndicatorInstance(collection, "b", "  新名称  ");
  assert.equal(getIndicatorInstance(renamed, "b").name, "新名称");
  assert.equal(getIndicatorInstance(collection, "b").name, "b name");
  assert.deepEqual(idsOf(renamed), ["a", "b", "c"]);
  assert.equal(renameIndicatorInstance(renamed, "a", "新名称").instances[0].name, "新名称");
  const next = { period: 9, futureOnly: true };
  const replaced = replaceIndicatorInstanceSettings(renamed, "b", next);
  assert.deepEqual(getIndicatorInstance(replaced, "b"), { id: "b", definitionId: "MA20", name: "新名称", settings: next });
  assert.deepEqual(getIndicatorInstance(renamed, "b").settings, settings());
  assert.deepEqual(idsOf(replaced), ["a", "b", "c"]);
  assertNoSharedReferences(replaced, renamed);
  assertDeepFrozen(replaced);
  throwsCode(() => renameIndicatorInstance(collection, "missing", "x"), E.NOT_FOUND);
  throwsCode(() => renameIndicatorInstance(collection, "a", "   "), E.INVALID_ARGUMENT);
  throwsCode(() => renameIndicatorInstance(collection, "a", 1), E.INVALID_ARGUMENT);
  throwsCode(() => replaceIndicatorInstanceSettings(collection, "missing", {}), E.NOT_FOUND);
  throwsCode(() => replaceIndicatorInstanceSettings(collection, "a", []), E.INVALID_SETTINGS);
  throwsCode(() => replaceIndicatorInstanceSettings(collection, "a", null), E.INVALID_SETTINGS);
  throwsCode(() => replaceIndicatorInstanceSettings(collection, "a", { n: Number.NaN }), E.INVALID_SETTINGS);
});

test("remove deletes exactly one copy of a repeated definition", () => {
  const collection = collectionOf("a", "b", "c");
  const removed = removeIndicatorInstance(collection, "b");
  assert.deepEqual(idsOf(removed), ["a", "c"]);
  assert.equal(getIndicatorInstance(removed, "b"), null);
  assert.deepEqual(removed.instances[1], collection.instances[2]);
  assert.deepEqual(idsOf(collection), ["a", "b", "c"]);
  assertNoSharedReferences(removed, collection);
  throwsCode(() => removeIndicatorInstance(removed, "b"), E.NOT_FOUND);
  assert.deepEqual(idsOf(removeIndicatorInstance(collectionOf("a"), "a")), []);
});

test("move places the instance at the final index", () => {
  const collection = collectionOf("a", "b", "c", "d");
  assert.deepEqual(idsOf(moveIndicatorInstance(collection, "a", 3)), ["b", "c", "d", "a"]);
  assert.deepEqual(idsOf(moveIndicatorInstance(collection, "d", 0)), ["d", "a", "b", "c"]);
  assert.deepEqual(idsOf(moveIndicatorInstance(collection, "b", 2)), ["a", "c", "b", "d"]);
  assert.deepEqual(idsOf(moveIndicatorInstance(collection, "c", 1)), ["a", "c", "b", "d"]);
  const same = moveIndicatorInstance(collection, "b", 1);
  assert.deepEqual(idsOf(same), ["a", "b", "c", "d"]);
  assert.notEqual(same, collection);
  assert.deepEqual(idsOf(collection), ["a", "b", "c", "d"]);
  assertNoSharedReferences(same, collection);
  for (const index of [-1, 4, 1.5, Number.NaN, "1", undefined, null]) throwsCode(() => moveIndicatorInstance(collection, "a", index), E.INVALID_ARGUMENT);
  throwsCode(() => moveIndicatorInstance(collection, "missing", 0), E.NOT_FOUND);
  throwsCode(() => moveIndicatorInstance(createIndicatorInstanceCollection(), "a", 0), E.NOT_FOUND);
});

test("get and list return detached values and do not match prototype names", () => {
  const collection = collectionOf("a", "b");
  assert.deepEqual(getIndicatorInstance(collection, "b"), collection.instances[1]);
  assert.notEqual(getIndicatorInstance(collection, "b"), collection.instances[1]);
  assert.equal(getIndicatorInstance(collection, "missing"), null);
  assert.equal(getIndicatorInstance(collection, "toString"), null);
  throwsCode(() => getIndicatorInstance(collection, 1), E.INVALID_ARGUMENT);
  throwsCode(() => getIndicatorInstance(collection, ""), E.INVALID_ARGUMENT);
  throwsCode(() => getIndicatorInstance({}, "a"), E.INVALID_COLLECTION);
  const list = listIndicatorInstances(collection);
  assert.deepEqual(list.map((item) => item.id), ["a", "b"]);
  assert.notEqual(list, collection.instances);
  assertDeepFrozen(list);
  assert.throws(() => { "use strict"; list.push(1); }, TypeError);
  throwsCode(() => listIndicatorInstances(null), E.INVALID_COLLECTION);
});

test("version and structure are validated strictly", () => {
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 2, instances: [], future: 1 }), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 0, instances: [] }), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: "1", instances: [] }), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ instances: [] }), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 1 }), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 1, instances: [], extra: 1 }), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 1, instances: {} }), E.INVALID_COLLECTION);
  for (const bad of [null, undefined, 1, "x", [], new Date(0), new (class Custom {})()]) throwsCode(() => normalizeIndicatorInstanceCollection(bad), E.INVALID_COLLECTION);
  for (const bad of [null, undefined, 1, "x", [], new Map()]) throwsCode(() => normalizeIndicatorInstance(bad), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { extra: 1 })), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { symbol: "NVDA" })), E.INVALID_INSTANCE);
  for (const field of ["id", "definitionId", "name"]) {
    const missing = instance("a");
    delete missing[field];
    throwsCode(() => normalizeIndicatorInstance(missing), E.INVALID_INSTANCE);
  }
  const noSettings = instance("a");
  delete noSettings.settings;
  throwsCode(() => normalizeIndicatorInstance(noSettings), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: [] })), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorInstance(Object.create(instance("a"))), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstanceCollection({ version: 1, instances: [null] }), E.INVALID_INSTANCE);
});

test("names are trimmed, bounded in code units and may repeat", () => {
  assert.equal(normalizeIndicatorInstance(instance("a", { name: `\t ${"N".repeat(L.nameLength)} \n` })).name.length, L.nameLength);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { name: "N".repeat(L.nameLength + 1) })), E.INVALID_INSTANCE);
  assert.equal(normalizeIndicatorInstance(instance("a", { name: "🚀".repeat(40) })).name.length, 80);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { name: `${"🚀".repeat(40)}x` })), E.INVALID_INSTANCE);
  for (const name of ["", "   ", 1, null, undefined, "a\u0000b", "a\nb", "\ud800", "x\udc00"]) {
    throwsCode(() => normalizeIndicatorInstance(instance("a", { name })), E.INVALID_INSTANCE);
  }
});

test("ids are exact, bounded and safe", () => {
  assert.equal(normalizeIndicatorInstance(instance("x".repeat(L.idLength))).id.length, L.idLength);
  throwsCode(() => normalizeIndicatorInstance(instance("x".repeat(L.idLength + 1))), E.INVALID_INSTANCE);
  assert.equal(normalizeIndicatorInstance(instance("a", { definitionId: "d".repeat(L.definitionIdLength) })).definitionId.length, L.definitionIdLength);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { definitionId: "d".repeat(L.definitionIdLength + 1) })), E.INVALID_INSTANCE);
  for (const id of ["", " a", "a ", 1, null, "a\u0000", "\ud800", "__proto__", "constructor", "prototype"]) {
    throwsCode(() => normalizeIndicatorInstance(instance(id)), E.INVALID_INSTANCE);
    throwsCode(() => normalizeIndicatorInstance(instance("a", { definitionId: id })), E.INVALID_INSTANCE);
  }
  assert.equal(normalizeIndicatorInstance(instance("indicator-instance-uuid", { definitionId: "custom:abc" })).definitionId, "custom:abc");
});

test("the legacy id prefix is reserved for its own definition", () => {
  const legacy = "d".repeat(L.definitionIdLength);
  assert.equal(normalizeIndicatorInstance(instance(`legacy:${legacy}`, { definitionId: legacy })).id.length, L.idLength);
  assert.equal(normalizeIndicatorInstance(instance("legacy:MA20")).id, "legacy:MA20");
  throwsCode(() => normalizeIndicatorInstance(instance("legacy:RSI")), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(instance("legacy:")), E.INVALID_INSTANCE);
  const collection = createIndicatorInstanceCollection([instance("legacy:MA20")]);
  throwsCode(() => duplicateIndicatorInstance(collection, "legacy:MA20", { id: "legacy:RSI" }), E.INVALID_ARGUMENT);
  assert.deepEqual(idsOf(duplicateIndicatorInstance(collection, "legacy:MA20", { id: "copy" })), ["legacy:MA20", "copy"]);
});

test("unknown safe settings round-trip unchanged", () => {
  const payload = settings({
    inputs: { length: 5, label: "快线", symbol: "user-input" }, styles: { plots: [{ color: "#fff", width: 2, hidden: null }] },
    bars: [1, 2], symbol: "kept", futureField: { nested: [1, "two", false, null, { deep: 0.5 }] }, multiline: "line 1\nline 2\ttab",
  });
  const collection = createIndicatorInstanceCollection([instance("a", { settings: payload })]);
  assert.deepEqual(collection.instances[0].settings, payload);
  assert.deepEqual(JSON.parse(serializeIndicatorInstanceCollection(collection)).instances[0].settings, payload);
});

test("unsupported settings values are rejected", () => {
  const cycle = {}; cycle.self = cycle;
  const arrayCycle = []; arrayCycle.push(arrayCycle);
  const indirect = { a: { b: [{}] } }; indirect.a.b[0].back = indirect;
  const extraProp = [1]; extraProp.foo = 1;
  const symbolProp = [1]; symbolProp[Symbol("k")] = 1;
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 2];
  const bad = [
    undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1n, Symbol("x"), () => 1,
    new Date(0), new Map(), new Set(), /x/, new Uint8Array(1), new (class Custom {})(), new (class Items extends Array {})(), new Number(1), new String("x"),
    cycle, arrayCycle, indirect, sparse, new Array(3), extraProp, symbolProp,
    "\ud800", "x\udc00y", "\udc00\ud800",
    { [Symbol("k")]: 1 }, { "a\u0000": 1 }, { "\ud800": 1 }, Object.defineProperty({}, "hidden", { value: 1, enumerable: false }),
  ];
  for (const value of bad) throwsCode(() => normalizeIndicatorInstance(withSetting(value)), E.INVALID_SETTINGS);
  assert.equal(normalizeIndicatorInstance(withSetting("比特币 🚀")).settings.value, "比特币 🚀");
  const shared = { n: 1 };
  const output = normalizeIndicatorInstance(withSetting([shared, shared])).settings.value;
  assert.deepEqual(output, [{ n: 1 }, { n: 1 }]);
  assert.notEqual(output[0], output[1]);
});

test("prototype pollution keys are rejected at every depth", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const parsed = (body) => JSON.parse(`{"id":"a","definitionId":"A","name":"n","settings":${body}}`);
    throwsCode(() => normalizeIndicatorInstance(parsed(`{"${key}":{"polluted":true}}`)), E.INVALID_SETTINGS);
    throwsCode(() => normalizeIndicatorInstance(parsed(`{"inputs":[{"${key}":{"polluted":true}}]}`)), E.INVALID_SETTINGS);
    throwsCode(() => replaceIndicatorInstanceSettings(collectionOf("a"), "a", JSON.parse(`{"${key}":1}`)), E.INVALID_SETTINGS);
  }
  assert.equal({}.polluted, undefined);
  // An inherited setter must not intercept copied keys.
  Object.defineProperty(Object.prototype, "hijack", { set: trap, configurable: true });
  try {
    assert.equal(Object.hasOwn(normalizeIndicatorInstance(withSetting({ hijack: 1 })).settings.value, "hijack"), true);
  } finally {
    delete Object.prototype.hijack;
  }
});

test("null-prototype input normalizes to the same plain output as JSON", () => {
  const map = Object.create(null); map.length = 5;
  const output = normalizeIndicatorInstance(withSetting({ map })).settings.value;
  assert.equal(Object.getPrototypeOf(output.map), Object.prototype);
  assert.deepEqual(output, { map: { length: 5 } });
  const bare = Object.assign(Object.create(null), instance("a"));
  assert.deepEqual(normalizeIndicatorInstance(bare), instance("a"));
});

test("hostile getters are rejected without being invoked", () => {
  throwsCode(() => normalizeIndicatorInstance(withSetting(hostile({}, "value"))), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: hostile({}, "period") })), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorInstance(withSetting({ deep: [hostile({}, "x")] })), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorInstance(withSetting(hostile([1], "0"))), E.INVALID_SETTINGS);
  for (const key of ["id", "definitionId", "name", "settings"]) throwsCode(() => normalizeIndicatorInstance(hostile(instance("a"), key)), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstanceCollection(hostile({ version: 1 }, "instances")), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstanceCollection(hostile({ instances: [] }, "version")), E.INVALID_COLLECTION);
  throwsCode(() => createIndicatorInstanceCollection(hostile([{}], "0")), E.INVALID_COLLECTION);
  throwsCode(() => duplicateIndicatorInstance(collectionOf("a"), "a", hostile({}, "id")), E.INVALID_ARGUMENT);
  for (const input of [{ id: hostile({}, "x") }, { id: "x", name: hostile({}, "x") }, { id: "x", index: hostile({}, "x") }, { id: "x", extra: hostile({}, "x") }]) {
    throwsCode(() => duplicateIndicatorInstance(collectionOf("a"), "a", input), E.INVALID_ARGUMENT);
  }
  throwsCode(() => replaceIndicatorInstanceSettings(collectionOf("a"), "a", hostile({}, "period")), E.INVALID_SETTINGS);
  throwsCode(() => addIndicatorInstance(collectionOf("a"), hostile(instance("b"), "name")), E.INVALID_INSTANCE);
  throwsCode(() => listIndicatorInstances(hostile({ version: 1 }, "instances")), E.INVALID_COLLECTION);
});

test("capacity is checked before any element of an oversized array is touched", () => {
  const full = collectionOf(...Array.from({ length: L.instances }, (_, index) => `i${index}`));
  assert.equal(full.instances.length, 100);
  throwsCode(() => addIndicatorInstance(full, instance("extra")), E.CAPACITY_EXCEEDED);
  throwsCode(() => addIndicatorInstance(full, instance("i0")), E.DUPLICATE_ID);
  assert.equal(addIndicatorInstance(removeIndicatorInstance(full, "i0"), instance("extra")).instances.length, 100);

  const oversized = new Array(L.instances + 1);
  for (let index = 0; index <= L.instances; index += 1) hostile(oversized, index);
  throwsCode(() => createIndicatorInstanceCollection(oversized), E.CAPACITY_EXCEEDED);
  throwsCode(() => createIndicatorInstanceCollection(new Array(2 ** 32 - 1)), E.CAPACITY_EXCEEDED);

  const touched = [];
  const record = (name) => (...args) => { touched.push(name); return Reflect[name](...args); };
  const proxied = new Proxy(new Array(L.instances + 1).fill(trap), {
    get: record("get"), ownKeys: record("ownKeys"), has: record("has"),
    getOwnPropertyDescriptor: (target, key) => { touched.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  throwsCode(() => createIndicatorInstanceCollection(proxied), E.CAPACITY_EXCEEDED);
  assert.deepEqual(touched, ["descriptor:length"]);
});

test("proxies are rejected at every level, even when transparent", () => {
  const blocked = { get: trap, set: trap, has: trap };
  throwsCode(() => normalizeIndicatorInstance(withSetting(new Proxy({ a: 1 }, blocked))), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(withSetting(new Proxy([1], blocked))), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(withSetting({ deep: [new Proxy({}, blocked)] })), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: new Proxy({}, blocked) })), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstance(new Proxy(instance("a"), blocked)), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstanceCollection(new Proxy({ version: 1, instances: [] }, blocked)), E.INVALID_COLLECTION);
  throwsCode(() => createIndicatorInstanceCollection(new Proxy([instance("a")], blocked)), E.INVALID_COLLECTION);
  throwsCode(() => createIndicatorInstanceCollection([new Proxy(instance("a"), blocked)]), E.INVALID_COLLECTION);
  throwsCode(() => replaceIndicatorInstanceSettings(collectionOf("a"), "a", new Proxy({}, blocked)), E.INVALID_SETTINGS);
  throwsCode(() => duplicateIndicatorInstance(collectionOf("a"), "a", new Proxy({ id: "x" }, blocked)), E.INVALID_ARGUMENT);
  throwsCode(() => addIndicatorInstance(collectionOf("a"), new Proxy(instance("b"), blocked)), E.INVALID_INSTANCE);
});

test("throwing, revoked and self-removing proxies fail with module errors", () => {
  const throwing = new Proxy({}, { ownKeys: throwingTrap, getPrototypeOf: () => Object.prototype });
  throwsCode(() => normalizeIndicatorInstanceCollection(throwing), E.INVALID_COLLECTION);
  throwsCode(() => normalizeIndicatorInstance(new Proxy({}, { getPrototypeOf: throwingTrap })), E.INVALID_INSTANCE);
  const { proxy, revoke } = Proxy.revocable({}, {}); revoke();
  throwsCode(() => normalizeIndicatorInstance(proxy), E.INVALID_INSTANCE);
  throwsCode(() => normalizeIndicatorInstanceCollection(proxy), E.INVALID_COLLECTION);
  throwsCode(() => replaceIndicatorInstanceSettings(collectionOf("a"), "a", proxy), E.INVALID_SETTINGS);
  const revokedArray = Proxy.revocable([], {}); revokedArray.revoke();
  throwsCode(() => createIndicatorInstanceCollection(revokedArray.proxy), E.INVALID_COLLECTION);

  // A trap cannot escape detection by detaching itself from the visited graph.
  const holder = {};
  holder.value = new Proxy({}, { ownKeys(target) { delete holder.value; return Reflect.ownKeys(target); } });
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: holder })), E.INVALID_INSTANCE);

  // A trap cannot forge a module error to choose the failure.
  const forged = Object.create(IndicatorInstanceError.prototype);
  throwsCode(() => normalizeIndicatorInstance(new Proxy({}, { getPrototypeOf() { throw forged; } })), E.INVALID_INSTANCE);
});

test("size, depth, string and key limits are enforced", () => {
  const nestedOf = (levels) => {
    let nested = {};
    for (let depth = 0; depth < levels; depth += 1) nested = { nested };
    return nested;
  };
  assert.ok(normalizeIndicatorInstance(instance("a", { settings: nestedOf(L.depth - 1) })));
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: nestedOf(L.depth) })), E.PAYLOAD_TOO_LARGE);
  assert.ok(normalizeIndicatorInstance(withSetting("x".repeat(L.stringLength))));
  throwsCode(() => normalizeIndicatorInstance(withSetting("x".repeat(L.stringLength + 1))), E.PAYLOAD_TOO_LARGE);
  assert.ok(normalizeIndicatorInstance(withSetting({ ["k".repeat(L.keyLength)]: 1 })));
  throwsCode(() => normalizeIndicatorInstance(withSetting({ ["k".repeat(L.keyLength + 1)]: 1 })), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => normalizeIndicatorInstance(withSetting(new Array(L.serializedChars + 1).fill(0))), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => normalizeIndicatorInstance(withSetting(new Array(2 ** 32 - 1))), E.PAYLOAD_TOO_LARGE);
  let bomb = [0];
  for (let depth = 0; depth < 14; depth += 1) bomb = [bomb, bomb, bomb, bomb];
  throwsCode(() => normalizeIndicatorInstance(withSetting(bomb)), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => replaceIndicatorInstanceSettings(collectionOf("a"), "a", { bomb }), E.PAYLOAD_TOO_LARGE);
});

test("escaped text that passes the raw budget still fails the serialized limit", () => {
  const quotes = (length) => '"'.repeat(length);
  const heavy = (id) => instance(id, { settings: { a: quotes(4000), b: quotes(2000) } });
  const items = Array.from({ length: L.instances }, (_, index) => heavy(`i${index}`));
  throwsCode(() => createIndicatorInstanceCollection(items), E.PAYLOAD_TOO_LARGE);
  const fits = createIndicatorInstanceCollection(items.slice(0, 80));
  throwsCode(() => {
    let current = fits;
    for (let index = 80; index < L.instances; index += 1) current = duplicateIndicatorInstance(current, "i0", { id: `copy${index}` });
  }, E.PAYLOAD_TOO_LARGE);
  const single = { list: Array.from({ length: 130 }, () => quotes(4000)) };
  throwsCode(() => normalizeIndicatorInstance(instance("a", { settings: single })), E.PAYLOAD_TOO_LARGE);
});

test("serialization is canonical regardless of key order and survives pollution", () => {
  const first = createIndicatorInstanceCollection([instance("a", { name: "n", definitionId: "A", settings: { b: 1, a: { d: [2, -0], c: "x" } } })]);
  const second = createIndicatorInstanceCollection([{ settings: { a: { c: "x", d: [2, 0] }, b: 1 }, name: " n ", definitionId: "A", id: "a" }]);
  const expected = '{"version":1,"instances":[{"id":"a","definitionId":"A","name":"n","settings":{"a":{"c":"x","d":[2,0]},"b":1}}]}';
  assert.equal(serializeIndicatorInstanceCollection(first), expected);
  assert.equal(serializeIndicatorInstanceCollection(second), expected);
  assert.deepEqual(normalizeIndicatorInstanceCollection(JSON.parse(expected)), first);
  assert.equal(serializeIndicatorInstanceCollection(createIndicatorInstanceCollection()), '{"version":1,"instances":[]}');
  Object.defineProperty(Object.prototype, "toJSON", { value: () => "polluted", configurable: true, writable: true });
  try {
    assert.equal(serializeIndicatorInstanceCollection(first), expected);
  } finally {
    delete Object.prototype.toJSON;
  }
});

test("integer-like keys serialize in code-unit order", () => {
  const collection = createIndicatorInstanceCollection([instance("a", { name: "n", definitionId: "A", settings: { a: 1, 9: 2, 10: 3, é: 4, Z: 5 } })]);
  const text = serializeIndicatorInstanceCollection(collection);
  assert.ok(text.endsWith('"settings":{"10":3,"9":2,"Z":5,"a":1,"é":4}}]}'));
  assert.equal(serializeIndicatorInstanceCollection(JSON.parse(text)), text);
});

test("array order is content, so reordered instances serialize differently", () => {
  const collection = collectionOf("a", "b");
  const moved = moveIndicatorInstance(collection, "a", 1);
  assert.notEqual(serializeIndicatorInstanceCollection(moved), serializeIndicatorInstanceCollection(collection));
  assert.equal(serializeIndicatorInstanceCollection(moveIndicatorInstance(moved, "a", 0)), serializeIndicatorInstanceCollection(collection));
});

test("canonical JSON replays to deeply equal values and identical bytes", () => {
  const replay = () => {
    let collection = createIndicatorInstanceCollection();
    collection = addIndicatorInstance(collection, instance("a", { settings: settings({ period: 10, nested: { z: 1, a: [true, null] } }) }));
    collection = addIndicatorInstance(collection, instance("b", { definitionId: "RSI", name: "RSI", settings: { period: 14, pane: "sub" } }));
    collection = duplicateIndicatorInstance(collection, "a", { id: "c", name: "copy" });
    collection = renameIndicatorInstance(collection, "b", "相对强弱 🚀");
    collection = replaceIndicatorInstanceSettings(collection, "c", settings({ period: 50 }));
    collection = moveIndicatorInstance(collection, "b", 0);
    return removeIndicatorInstance(collection, "a");
  };
  const collection = replay();
  const text = serializeIndicatorInstanceCollection(collection);
  assert.deepEqual(idsOf(collection), ["b", "c"]);
  assert.deepEqual(replay(), collection);
  assert.equal(serializeIndicatorInstanceCollection(replay()), text);
  const restored = normalizeIndicatorInstanceCollection(JSON.parse(text));
  assert.deepEqual(restored, collection);
  assert.equal(serializeIndicatorInstanceCollection(restored), text);
});

test("inputs are not mutated and outputs stay detached from later input changes", () => {
  const input = instance("a", { name: " n ", settings: { inputs: { n: 1 }, list: [1] } });
  const before = JSON.stringify(input);
  const created = createIndicatorInstance(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(Object.isFrozen(input), false);
  assert.equal(Object.isFrozen(input.settings.inputs), false);
  assertNoSharedReferences(created, input);
  input.settings.inputs.n = 2;
  input.settings.list.push(2);
  assert.equal(created.settings.inputs.n, 1);
  assert.deepEqual(created.settings.list, [1]);

  const plain = { version: 1, instances: [instance("a"), instance("b")] };
  const snapshot = JSON.stringify(plain);
  const results = [
    normalizeIndicatorInstanceCollection(plain), addIndicatorInstance(plain, instance("c")), duplicateIndicatorInstance(plain, "a", { id: "x" }),
    renameIndicatorInstance(plain, "a", "x"), replaceIndicatorInstanceSettings(plain, "a", {}), removeIndicatorInstance(plain, "a"), moveIndicatorInstance(plain, "a", 1),
  ];
  assert.equal(JSON.stringify(plain), snapshot);
  assert.equal(Object.isFrozen(plain.instances), false);
  for (const result of results) {
    assertDeepFrozen(result);
    assertNoSharedReferences(result, plain);
  }
  const settingsInput = { period: 1 };
  const replaced = replaceIndicatorInstanceSettings(plain, "a", settingsInput);
  settingsInput.period = 2;
  assert.equal(getIndicatorInstance(replaced, "a").settings.period, 1);
});

test("exported functions are frozen", () => {
  for (const fn of [createIndicatorInstance, normalizeIndicatorInstanceCollection, moveIndicatorInstance, migrateLegacyIndicatorState, serializeIndicatorInstanceCollection]) assert.ok(Object.isFrozen(fn));
});

const definition = (id, extra = {}) => ({ id, name: `${id} long`, shortName: id, overlay: true, defaults: { visible: true, period: 20, color: "#f0b95a" }, ...extra });
const catalogOf = (...ids) => Object.fromEntries(ids.map((id) => [id, definition(id)]));
const migrate = (activeIds, legacy = {}, catalog = catalogOf(...activeIds)) => migrateLegacyIndicatorState(activeIds, legacy, catalog);
const fromJson = (text) => JSON.parse(text);

test("migration preserves activeIds order exactly and emits reserved ids", () => {
  const { collection, warnings } = migrate(["RSI", "MA50", "VOL", "MA20"]);
  assert.deepEqual(idsOf(collection), ["legacy:RSI", "legacy:MA50", "legacy:VOL", "legacy:MA20"]);
  assert.deepEqual(collection.instances.map((item) => item.definitionId), ["RSI", "MA50", "VOL", "MA20"]);
  assert.deepEqual(warnings, []);
  assert.deepEqual(migrate([], {}, {}), { collection: { version: 1, instances: [] }, warnings: [] });
  const nested = "legacy:x";
  assert.equal(migrate([nested]).collection.instances[0].id, `legacy:${nested}`);
  const longest = "d".repeat(L.definitionIdLength);
  assert.equal(migrate([longest], {}, { [longest]: definition(longest, { shortName: "MA" }) }).collection.instances[0].id.length, L.idLength);
});

test("migration merges defaults with legacy overrides at the top level", () => {
  const catalog = { MA: definition("MA", { defaults: { period: 20, color: "#111111", style: { dash: true, width: 2 }, futureDefault: [1] } }) };
  const legacy = { MA: { period: 50, style: { width: 3 }, pane: "sub", futureLegacy: { nested: [null, "x"] }, color: null, zero: -0 } };
  assert.deepEqual(migrate(["MA"], legacy, catalog).collection.instances[0], {
    id: "legacy:MA",
    definitionId: "MA",
    name: "MA",
    settings: { period: 50, color: null, style: { width: 3 }, futureDefault: [1], pane: "sub", futureLegacy: { nested: [null, "x"] }, zero: 0 },
  });
  assert.deepEqual(migrate(["MA"], {}, catalog).collection.instances[0].settings, catalog.MA.defaults);
  assert.deepEqual(migrate(["MA"], { MA: {} }, { MA: definition("MA", { defaults: {} }) }).collection.instances[0].settings, {});
  throwsCode(() => migrate(["MA"], legacy, { MA: { id: "MA" } }), E.INVALID_SETTINGS);
});

test("migration names come from shortName, then name, then definitionId", () => {
  const nameOf = (extra) => {
    const item = definition("MA", extra);
    for (const key of Object.keys(extra)) if (extra[key] === undefined) delete item[key];
    return migrate(["MA"], {}, { MA: item }).collection.instances[0].name;
  };
  assert.equal(nameOf({ shortName: "  MA 快线  ", name: "移动平均线" }), "MA 快线");
  assert.equal(nameOf({ shortName: undefined, name: " 移动平均线 " }), "移动平均线");
  assert.equal(nameOf({ shortName: "   ", name: "移动平均线" }), "移动平均线");
  assert.equal(nameOf({ shortName: null, name: "移动平均线" }), "移动平均线");
  assert.equal(nameOf({ shortName: undefined, name: undefined }), "MA");
  assert.equal(nameOf({ shortName: "", name: " " }), "MA");
  assert.equal(nameOf({ shortName: "N".repeat(L.nameLength) }).length, L.nameLength);
  for (const shortName of ["N".repeat(L.nameLength + 1), "a\nb", "\ud800"]) throwsCode(() => nameOf({ shortName, name: "fallback" }), E.INVALID_INSTANCE);
  for (const shortName of [1, true, {}, []]) throwsCode(() => nameOf({ shortName }), E.INVALID_ARGUMENT);
  const longId = "d".repeat(L.nameLength + 1);
  throwsCode(() => migrate([longId], {}, { [longId]: { id: longId, defaults: {} } }), E.INVALID_INSTANCE);
});

test("unavailable definitions are skipped with stable frozen warnings", () => {
  const legacy = { RSI: { period: 14 }, Gone: { period: 9 } };
  const result = migrate(["Gone", "RSI", "toString", "MA"], legacy, catalogOf("RSI", "MA"));
  assert.deepEqual(idsOf(result.collection), ["legacy:RSI", "legacy:MA"]);
  assert.deepEqual(result.warnings, [
    { code: "UNAVAILABLE_DEFINITION", definitionId: "Gone", message: "指标定义“Gone”不可用，已跳过" },
    { code: "UNAVAILABLE_DEFINITION", definitionId: "toString", message: "指标定义“toString”不可用，已跳过" },
  ]);
  assert.deepEqual(Object.keys(result), ["collection", "warnings"]);
  assert.deepEqual(Object.keys(result.warnings[0]), ["code", "definitionId", "message"]);
  assertDeepFrozen(result);
  const none = migrate(["Gone"], {}, {});
  assert.deepEqual(none.collection, { version: 1, instances: [] });
  assert.equal(none.warnings.length, 1);
});

test("inactive settings and definitions stay out of the result but are still validated", () => {
  const result = migrate(["MA"], { MA: { period: 1 }, RSI: { period: 2 } }, catalogOf("MA", "RSI"));
  assert.deepEqual(idsOf(result.collection), ["legacy:MA"]);
  assert.deepEqual(result.warnings, []);
  throwsCode(() => migrate(["MA"], { RSI: { n: Number.NaN } }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], { RSI: null }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { ...catalogOf("MA"), RSI: definition("Other") }), E.INVALID_ARGUMENT);
});

test("migration does not mutate or share references with its inputs", () => {
  const activeIds = ["MA", "RSI"];
  const shared = { levels: [{ value: 70 }] };
  const legacy = { MA: { inputs: { n: 1 }, list: [1] }, RSI: { inputs: { n: 2 } } };
  const catalog = {
    MA: definition("MA", { defaults: { style: { width: 1 }, shared } }),
    RSI: definition("RSI", { defaults: { style: { width: 2 }, shared } }),
  };
  const before = JSON.stringify([activeIds, legacy, catalog]);
  const result = migrateLegacyIndicatorState(activeIds, legacy, catalog);
  assert.equal(JSON.stringify([activeIds, legacy, catalog]), before);
  for (const input of [activeIds, legacy, legacy.MA, legacy.MA.inputs, catalog, catalog.MA, catalog.MA.defaults, shared]) assert.equal(Object.isFrozen(input), false);
  assertDeepFrozen(result);
  assertNoSharedReferences(result, legacy);
  assertNoSharedReferences(result, catalog);
  assertNoSharedReferences(result.collection.instances[0], result.collection.instances[1]);
  legacy.MA.inputs.n = 9;
  catalog.MA.defaults.style.width = 9;
  shared.levels.push(1);
  activeIds.reverse();
  assert.equal(result.collection.instances[0].settings.inputs.n, 1);
  assert.equal(result.collection.instances[0].settings.style.width, 1);
  assert.deepEqual(result.collection.instances[1].settings.shared.levels, [{ value: 70 }]);
});

test("frozen inputs migrate normally", () => {
  const frozen = Object.freeze({ MA: Object.freeze({ period: 5 }) });
  const catalog = Object.freeze({ MA: Object.freeze(definition("MA", { defaults: Object.freeze({ period: 1 }) })) });
  assert.equal(migrateLegacyIndicatorState(Object.freeze(["MA"]), frozen, catalog).collection.instances[0].settings.period, 5);
});

test("duplicate active ids are rejected, including unavailable ones", () => {
  throwsCode(() => migrate(["MA", "RSI", "MA"]), E.DUPLICATE_ID);
  throwsCode(() => migrate(["Gone", "Gone"], {}, {}), E.DUPLICATE_ID);
  assert.throws(() => migrate(["MA", "RSI", "MA"]), (error) => error.details.index === 2 && error.details.id === "MA");
});

test("malformed legacy inputs are rejected", () => {
  for (const bad of [null, undefined, 1, "MA", {}, new Set(["MA"]), new (class Items extends Array {})()]) throwsCode(() => migrateLegacyIndicatorState(bad, {}, {}), E.INVALID_ARGUMENT);
  for (const id of ["", " MA", "MA ", 1, null, undefined, {}, "a\u0000", "\ud800", "__proto__", "constructor", "prototype", "d".repeat(L.definitionIdLength + 1)]) {
    throwsCode(() => migrate([id], {}, {}), E.INVALID_ARGUMENT);
  }
  for (const bad of [null, undefined, 1, "x", [], new Map(), new (class Custom {})()]) {
    throwsCode(() => migrateLegacyIndicatorState(["MA"], bad, catalogOf("MA")), E.INVALID_ARGUMENT);
    if (!(bad instanceof Map)) throwsCode(() => migrateLegacyIndicatorState(["MA"], {}, bad), E.INVALID_ARGUMENT);
  }
  throwsCode(() => migrate(["MA"], { MA: [] }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], { MA: 1 }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], { " MA": {} }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], { [Symbol.for("x")]: {} }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, { MA: null }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, { MA: new (class Definition { id = "MA"; defaults = {}; })() }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("RSI") }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { compute: () => 1 }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { extra: undefined }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { extra: { n: Number.NaN } }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: [] }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: { value: () => 1 } }) }), E.INVALID_SETTINGS);
  const cycle = {}; cycle.self = cycle;
  throwsCode(() => migrate(["MA"], { MA: cycle }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: cycle }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { extra: cycle }) }), E.INVALID_SETTINGS);
});

test("definition metadata may carry script source beyond the settings string limit", () => {
  const source = `// ${"x".repeat(L.serializedChars)}`;
  const catalog = { custom: definition("custom", { custom: true, source, shortName: "脚本", meta: { inputs: [1] } }) };
  const { collection } = migrate(["custom"], {}, catalog);
  assert.deepEqual(Object.keys(collection.instances[0]), ["id", "definitionId", "name", "settings"]);
  assert.equal(collection.instances[0].name, "脚本");
  assert.equal(serializeIndicatorInstanceCollection(collection).includes("xxx"), false);
});

test("hostile legacy getters are rejected without being invoked", () => {
  const catalog = catalogOf("MA");
  throwsCode(() => migrate(hostile(["MA"], "0"), {}, catalog), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], hostile({}, "MA"), catalog), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], hostile({}, "RSI"), catalog), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], { MA: hostile({}, "period") }, catalog), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], { MA: { deep: [hostile({}, "x")] } }, catalog), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], { RSI: hostile({}, "period") }, catalog), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, hostile({}, "MA")), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, hostile(catalogOf("MA"), "RSI")), E.INVALID_ARGUMENT);
  for (const key of ["id", "name", "shortName", "defaults", "overlay"]) throwsCode(() => migrate(["MA"], {}, { MA: hostile(definition("MA"), key) }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: hostile({}, "period") }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { extra: hostile({}, "x") }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { shortName: hostile({}, "x") }) }), E.INVALID_SETTINGS);
  throwsCode(() => migrate(["MA"], {}, { RSI: hostile(definition("RSI"), "defaults") }), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, new Map([["MA", hostile(definition("MA"), "defaults")]])), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, hostile(new Map([["MA", definition("MA")]]), "extra")), E.INVALID_ARGUMENT);
});

test("proxies are rejected in every legacy position", () => {
  const blocked = { get: trap, set: trap, has: trap };
  const catalog = catalogOf("MA");
  const cases = [
    [new Proxy(["MA"], blocked), {}, catalog],
    [["MA"], new Proxy({}, blocked), catalog],
    [["MA"], { MA: new Proxy({}, blocked) }, catalog],
    [["MA"], { MA: { deep: [new Proxy({}, blocked)] } }, catalog],
    [["MA"], { RSI: new Proxy({}, blocked) }, catalog],
    [["MA"], {}, new Proxy(catalog, blocked)],
    [["MA"], {}, { MA: new Proxy(definition("MA"), blocked) }],
    [["MA"], {}, { RSI: new Proxy(definition("RSI"), blocked) }],
    [["MA"], {}, { MA: definition("MA", { defaults: new Proxy({}, blocked) }) }],
    [["MA"], {}, { MA: definition("MA", { extra: new Proxy({}, blocked) }) }],
    [["MA"], {}, new Proxy(new Map([["MA", definition("MA")]]), blocked)],
    [["MA"], {}, new Map([["MA", new Proxy(definition("MA"), blocked)]])],
  ];
  for (const args of cases) throwsCode(() => migrateLegacyIndicatorState(...args), E.INVALID_ARGUMENT);
  const { proxy, revoke } = Proxy.revocable({}, {}); revoke();
  throwsCode(() => migrateLegacyIndicatorState(proxy, {}, {}), E.INVALID_ARGUMENT);
  throwsCode(() => migrateLegacyIndicatorState([], proxy, {}), E.INVALID_ARGUMENT);
  throwsCode(() => migrateLegacyIndicatorState([], {}, proxy), E.INVALID_ARGUMENT);
  throwsCode(() => migrateLegacyIndicatorState([], {}, new Proxy({}, { ownKeys: throwingTrap, getPrototypeOf: () => Object.prototype })), E.INVALID_ARGUMENT);
  throwsCode(() => migrateLegacyIndicatorState([], {}, new Proxy(new Map(), { getPrototypeOf: throwingTrap })), E.INVALID_ARGUMENT);
});

test("prototype keys are rejected in every legacy position", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    throwsCode(() => migrate(["MA"], fromJson(`{"${key}":{}}`)), E.INVALID_ARGUMENT);
    throwsCode(() => migrate(["MA"], fromJson(`{"MA":{"${key}":1}}`)), E.INVALID_SETTINGS);
    throwsCode(() => migrate(["MA"], fromJson(`{"MA":{"inputs":[{"${key}":{"polluted":true}}]}}`)), E.INVALID_SETTINGS);
    throwsCode(() => migrate(["MA"], {}, fromJson(`{"${key}":{"id":"${key}","defaults":{}}}`)), E.INVALID_ARGUMENT);
    throwsCode(() => migrate(["MA"], {}, new Map([[key, definition(key)]])), E.INVALID_ARGUMENT);
    throwsCode(() => migrate(["MA"], {}, fromJson(`{"MA":{"id":"MA","${key}":1,"defaults":{}}}`)), E.INVALID_SETTINGS);
    throwsCode(() => migrate(["MA"], {}, fromJson(`{"MA":{"id":"MA","defaults":{"${key}":{"polluted":true}}}}`)), E.INVALID_SETTINGS);
  }
  assert.equal({}.polluted, undefined);
  // Inherited values must not read as catalog entries, and an inherited setter must not intercept merged keys.
  assert.equal(migrate(["valueOf"], {}, {}).warnings.length, 1);
  Object.defineProperty(Object.prototype, "hijack", { set: trap, configurable: true });
  try {
    const { settings: merged } = migrate(["MA"], { MA: { hijack: 1 } }, { MA: definition("MA", { defaults: { hijack: 0 } }) }).collection.instances[0];
    assert.equal(Object.hasOwn(merged, "hijack"), true);
    assert.equal(merged.hijack, 1);
  } finally {
    delete Object.prototype.hijack;
  }
});

test("sparse and decorated legacy arrays are rejected", () => {
  // eslint-disable-next-line no-sparse-arrays
  throwsCode(() => migrate(["MA", , "RSI"], {}, catalogOf("MA", "RSI")), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(new Array(3), {}, {}), E.INVALID_ARGUMENT);
  const extra = ["MA"]; extra.foo = 1;
  throwsCode(() => migrate(extra, {}, catalogOf("MA")), E.INVALID_ARGUMENT);
  // eslint-disable-next-line no-sparse-arrays
  throwsCode(() => migrate(["MA"], { MA: { list: [1, , 2] } }), E.INVALID_SETTINGS);
});

test("oversized legacy inputs fail before traversal and at every budget", () => {
  const ids = Array.from({ length: L.instances }, (_, index) => `d${index}`);
  assert.equal(migrate(ids).collection.instances.length, L.instances);
  throwsCode(() => migrate([...ids, "extra"]), E.CAPACITY_EXCEEDED);
  const oversized = new Array(L.instances + 1);
  for (let index = 0; index <= L.instances; index += 1) hostile(oversized, index);
  throwsCode(() => migrate(oversized, {}, {}), E.CAPACITY_EXCEEDED);
  throwsCode(() => migrate(new Array(2 ** 32 - 1), {}, {}), E.CAPACITY_EXCEEDED);
  const touched = [];
  const proxied = new Proxy(new Array(L.instances + 1).fill(trap), {
    get: trap, ownKeys: trap, has: trap,
    getOwnPropertyDescriptor: (target, key) => { touched.push(String(key)); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  throwsCode(() => migrate(proxied, {}, {}), E.CAPACITY_EXCEEDED);
  assert.deepEqual(touched, ["length"]);

  const text = (length) => "x".repeat(length);
  throwsCode(() => migrate(["MA"], { MA: { value: text(L.stringLength + 1) } }), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: { value: text(L.stringLength + 1) } }) }), E.PAYLOAD_TOO_LARGE);
  let nested = {};
  for (let depth = 0; depth < L.depth; depth += 1) nested = { nested };
  throwsCode(() => migrate(["MA"], { MA: nested }), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { defaults: nested }) }), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => migrate(["MA"], {}, { MA: definition("MA", { extra: nested }) }), E.PAYLOAD_TOO_LARGE);
  let bomb = [0];
  for (let depth = 0; depth < 14; depth += 1) bomb = [bomb, bomb, bomb, bomb];
  throwsCode(() => migrate(["MA"], { MA: { bomb } }), E.PAYLOAD_TOO_LARGE);

  // Legacy settings and defaults share one budget, so inactive bulk cannot hide a merged overflow.
  const half = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`k${index}`, text(L.stringLength)]));
  const other = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`m${index}`, text(L.stringLength)]));
  throwsCode(() => migrate(["MA"], { MA: half }, { MA: definition("MA", { defaults: other }) }), E.PAYLOAD_TOO_LARGE);
  const quotes = '"'.repeat(4000);
  const heavy = Object.fromEntries(Array.from({ length: 130 }, (_, index) => [`k${index}`, quotes]));
  throwsCode(() => migrate(["MA"], { MA: heavy }), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => migrate(["MA"], Object.fromEntries(Array.from({ length: L.serializedChars / 8 }, (_, index) => [`k${index}`, {}]))), E.PAYLOAD_TOO_LARGE);
});

test("object, null-prototype and Map catalogs migrate to identical bytes", () => {
  const items = [definition("MA", { defaults: { b: 1, a: 2 } }), definition("RSI", { defaults: { period: 14 } })];
  const legacy = { RSI: { period: 7 } };
  const expected = serializeIndicatorInstanceCollection(migrateLegacyIndicatorState(["RSI", "MA"], legacy, { MA: items[0], RSI: items[1] }).collection);
  const bare = Object.assign(Object.create(null), { RSI: items[1], MA: items[0] });
  const legacyBare = Object.assign(Object.create(null), legacy);
  const catalogs = [bare, new Map([["MA", items[0]], ["RSI", items[1]]]), new Map([["RSI", items[1]], ["MA", items[0]]])];
  for (const catalog of catalogs) assert.equal(serializeIndicatorInstanceCollection(migrateLegacyIndicatorState(["RSI", "MA"], legacyBare, catalog).collection), expected);
  const bareDefinition = Object.assign(Object.create(null), definition("MA"));
  assert.deepEqual(idsOf(migrate(["MA"], {}, new Map([["MA", bareDefinition]])).collection), ["legacy:MA"]);
  assert.equal(migrate(["Gone"], {}, new Map()).warnings[0].definitionId, "Gone");
  assert.equal(migrate(["get"], {}, new Map()).warnings[0].definitionId, "get");

  throwsCode(() => migrate(["MA"], {}, new Map([[1, definition("MA")]])), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, new Map([["MA", definition("RSI")]])), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, new (class Catalog extends Map {})()), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], {}, new WeakMap()), E.INVALID_ARGUMENT);
  throwsCode(() => migrate(["MA"], new Map(), {}), E.INVALID_ARGUMENT);
});

test("Map catalogs ignore later Map prototype pollution", () => {
  const { forEach } = Map.prototype;
  const iterator = Map.prototype[Symbol.iterator];
  Map.prototype.forEach = trap;
  Map.prototype[Symbol.iterator] = trap;
  try {
    assert.deepEqual(idsOf(migrate(["MA"], {}, new Map([["MA", definition("MA")]])).collection), ["legacy:MA"]);
  } finally {
    Map.prototype.forEach = forEach;
    Map.prototype[Symbol.iterator] = iterator;
  }
});

test("migration reads no ambient state and replays to identical bytes", () => {
  const input = () => [["Gone", "RSI", "MA"], { MA: { z: 1, a: [true, null], nested: { y: 1, x: -0 } } }, catalogOf("RSI", "MA")];
  const { now } = Date;
  const { random } = Math;
  Date.now = trap;
  Math.random = trap;
  try {
    const first = migrateLegacyIndicatorState(...input());
    const second = migrateLegacyIndicatorState(...input());
    assert.deepEqual(second, first);
    const text = serializeIndicatorInstanceCollection(first.collection);
    assert.equal(serializeIndicatorInstanceCollection(second.collection), text);
    assert.equal(JSON.stringify(second.warnings), JSON.stringify(first.warnings));
    const restored = normalizeIndicatorInstanceCollection(JSON.parse(text));
    assert.deepEqual(restored, first.collection);
    assert.equal(serializeIndicatorInstanceCollection(restored), text);
    const reordered = migrateLegacyIndicatorState(["Gone", "RSI", "MA"], { MA: { nested: { x: 0, y: 1 }, a: [true, null], z: 1 } }, catalogOf("MA", "RSI"));
    assert.equal(serializeIndicatorInstanceCollection(reordered.collection), text);
  } finally {
    Date.now = now;
    Math.random = random;
  }
});

test("migrated collections work with every instance operation", () => {
  const { collection } = migrate(["MA", "RSI"]);
  assert.deepEqual(normalizeIndicatorInstanceCollection(collection), collection);
  const copied = duplicateIndicatorInstance(collection, "legacy:MA", { id: "copy" });
  assert.deepEqual(idsOf(copied), ["legacy:MA", "copy", "legacy:RSI"]);
  assert.equal(copied.instances[1].definitionId, "MA");
  throwsCode(() => duplicateIndicatorInstance(collection, "legacy:MA", { id: "legacy:Other" }), E.INVALID_ARGUMENT);
  assert.deepEqual(idsOf(moveIndicatorInstance(removeIndicatorInstance(copied, "legacy:MA"), "legacy:RSI", 0)), ["legacy:RSI", "copy"]);
});
