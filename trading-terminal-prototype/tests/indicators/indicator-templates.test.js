import test from "node:test";
import assert from "node:assert/strict";
import {
  INDICATOR_TEMPLATE_ERRORS, INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS, INDICATOR_TEMPLATE_LIMITS, INDICATOR_TEMPLATE_WARNINGS,
  IndicatorTemplateError, addIndicatorTemplate, applyIndicatorTemplate, captureIndicatorSnapshot, captureIndicatorTemplate,
  createIndicatorTemplateLibrary, getIndicatorTemplate, listIndicatorTemplates, normalizeIndicatorTemplate,
  normalizeIndicatorTemplateLibrary, removeIndicatorTemplate, renameIndicatorTemplate, replaceIndicatorTemplateSnapshot,
  serializeIndicatorTemplateLibrary,
} from "../../src/indicators/indicator-templates.js";

const E = INDICATOR_TEMPLATE_ERRORS;
const L = INDICATOR_TEMPLATE_LIMITS;
const trap = () => { throw new Error("getter must not run"); };
const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof IndicatorTemplateError && error.code === code);
const settings = (extra = {}) => ({ visible: true, pane: "sub", subPane: "pane-RSI", period: 14, ...extra });
const template = (id = "t1", extra = {}) => ({ id, name: `${id} name`, createdAt: 100, updatedAt: 100, indicators: [{ definitionId: "RSI", settings: settings() }], ...extra });
const libraryOf = (...ids) => createIndicatorTemplateLibrary(ids.map((id) => template(id)));
const idsOf = (library) => library.templates.map((item) => item.id);

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const key of Reflect.ownKeys(value)) assertDeepFrozen(value[key], `${path}.${String(key)}`);
}

test("capture keeps order and complete settings, including future fields", () => {
  const full = {
    visible: false, pane: "sub", subPane: "pane-shared", period: 9, color: "#a88bff", width: 1.5,
    inputs: { length: 5, label: "快线", symbol: "user-input" }, styles: { plots: [{ color: "#fff", width: 2, hidden: null }] },
    futureField: { nested: [1, "two", false, null, { deep: 0.5 }] },
  };
  const snapshot = captureIndicatorSnapshot(["MACD", "custom:abc", "MA20"], { MA20: settings({ period: 20 }), "custom:abc": full, MACD: settings() });
  assert.deepEqual(snapshot.map((item) => item.definitionId), ["MACD", "custom:abc", "MA20"]);
  assert.deepEqual(snapshot[1].settings, full);
  assertDeepFrozen(snapshot);
});

test("capture never stores chart context and ignores inactive definitions", () => {
  const forbidden = Object.fromEntries(INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS.map((key) => [key, { leaked: key }]));
  const created = captureIndicatorTemplate({ id: "t", name: "t", now: 5, activeIds: ["RSI"], settingsById: { RSI: settings(forbidden), MA20: { inactive: Number.NaN } } });
  assert.deepEqual(created.indicators, [{ definitionId: "RSI", settings: settings() }]);
  const text = serializeIndicatorTemplateLibrary(createIndicatorTemplateLibrary([created]));
  assert.equal(text.includes("leaked"), false);
  assert.equal(text.includes("MA20"), false);
  throwsCode(() => captureIndicatorTemplate({ id: "t", name: "t", now: 5, activeIds: ["RSI"], settingsById: { RSI: {} }, symbol: "NVDA" }), E.INVALID_ARGUMENT);
  assert.deepEqual(normalizeIndicatorTemplate(template("x", { indicators: [{ definitionId: "A", settings: { bars: [1], ok: 1 } }] })).indicators[0].settings, { ok: 1 });
});

test("capture rejects empty, duplicate, missing and invalid inputs", () => {
  throwsCode(() => captureIndicatorSnapshot([], {}), E.EMPTY_TEMPLATE);
  throwsCode(() => captureIndicatorSnapshot(["A", "A"], { A: {} }), E.DUPLICATE_DEFINITION);
  throwsCode(() => captureIndicatorSnapshot(["A"], {}), E.MISSING_SETTINGS);
  throwsCode(() => captureIndicatorSnapshot(["toString"], {}), E.MISSING_SETTINGS);
  throwsCode(() => captureIndicatorSnapshot([1], { 1: {} }), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot(["__proto__"], {}), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot(["A"], { A: [] }), E.INVALID_SETTINGS);
  throwsCode(() => captureIndicatorSnapshot(["A"], JSON.parse('{"A":{},"__proto__":{}}')), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot("A", {}), E.INVALID_ARGUMENT);
  const many = Array.from({ length: L.indicators + 1 }, (_, index) => `I${index}`);
  throwsCode(() => captureIndicatorSnapshot(many, {}), E.CAPACITY_EXCEEDED);
});

test("apply skips unavailable custom and built-in definitions with warnings", () => {
  const saved = normalizeIndicatorTemplate(template("t", { indicators: [
    { definitionId: "custom:gone", settings: { visible: true } },
    { definitionId: "RSI", settings: settings() },
    { definitionId: "OLD_BUILTIN", settings: { period: 1 } },
    { definitionId: "MA20", settings: { period: 20 } },
  ] }));
  const before = JSON.stringify(saved);
  const applied = applyIndicatorTemplate(saved, ["MA20", "RSI", "VOL", "RSI"]);
  assert.deepEqual(applied.activeIds, ["RSI", "MA20"]);
  assert.deepEqual(Object.keys(applied.settingsById), ["RSI", "MA20"]);
  assert.equal(Object.getPrototypeOf(applied.settingsById), null);
  assert.equal(applied.settingsById.toString, undefined);
  assert.equal(applied.templateId, "t");
  assert.deepEqual(applied.warnings.map((item) => [item.code, item.definitionId]), [
    [INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE, "custom:gone"],
    [INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE, "OLD_BUILTIN"],
  ]);
  assertDeepFrozen(applied);
  assert.equal(JSON.stringify(saved), before);
  assert.notEqual(applied.settingsById.RSI, saved.indicators[1].settings);
  const second = applyIndicatorTemplate(saved, ["RSI", "MA20"]);
  assert.notEqual(second.activeIds, applied.activeIds);
  assert.notEqual(second.settingsById.RSI, applied.settingsById.RSI);
});

test("apply with nothing available is empty, not fatal", () => {
  const applied = applyIndicatorTemplate(template(), []);
  assert.deepEqual(applied.activeIds, []);
  assert.deepEqual(Object.keys(applied.settingsById), []);
  assert.equal(applied.warnings.length, 1);
  throwsCode(() => applyIndicatorTemplate(template(), "RSI"), E.INVALID_ARGUMENT);
  throwsCode(() => applyIndicatorTemplate(template(), [1]), E.INVALID_ARGUMENT);
  throwsCode(() => applyIndicatorTemplate({}, []), E.INVALID_TEMPLATE);
});

test("add, rename, replace, remove, get and list keep stable order", () => {
  const empty = createIndicatorTemplateLibrary();
  assert.deepEqual(empty, { version: 1, templates: [] });
  const a = addIndicatorTemplate(addIndicatorTemplate(empty, template("b")), template("a"));
  assert.deepEqual(idsOf(a), ["b", "a"]);
  assert.deepEqual(idsOf(empty), []);
  const renamed = renameIndicatorTemplate(a, "b", "  新名称  ", 200);
  assert.equal(getIndicatorTemplate(renamed, "b").name, "新名称");
  assert.equal(getIndicatorTemplate(renamed, "b").updatedAt, 200);
  assert.equal(getIndicatorTemplate(renamed, "b").createdAt, 100);
  assert.equal(getIndicatorTemplate(a, "b").name, "b name");
  assert.deepEqual(listIndicatorTemplates(renamed).map((item) => item.id), ["b", "a"]);
  const snapshot = captureIndicatorSnapshot(["MA20"], { MA20: { period: 20 } });
  const replaced = replaceIndicatorTemplateSnapshot(renamed, "a", snapshot, 300);
  assert.deepEqual(getIndicatorTemplate(replaced, "a").indicators, snapshot);
  assert.equal(getIndicatorTemplate(replaced, "a").name, "a name");
  assert.equal(getIndicatorTemplate(replaced, "a").updatedAt, 300);
  assert.deepEqual(idsOf(replaced), ["b", "a"]);
  const removed = removeIndicatorTemplate(replaced, "b");
  assert.deepEqual(idsOf(removed), ["a"]);
  assert.equal(getIndicatorTemplate(removed, "b"), null);
  for (const value of [a, renamed, replaced, removed]) assertDeepFrozen(value);
  throwsCode(() => removeIndicatorTemplate(removed, "b"), E.NOT_FOUND);
  throwsCode(() => renameIndicatorTemplate(removed, "b", "x", 300), E.NOT_FOUND);
  throwsCode(() => replaceIndicatorTemplateSnapshot(removed, "b", snapshot, 300), E.NOT_FOUND);
  throwsCode(() => replaceIndicatorTemplateSnapshot(removed, "a", [], 300), E.EMPTY_TEMPLATE);
});

test("capacity, duplicate ids and name rules are enforced", () => {
  const full = libraryOf(...Array.from({ length: L.templates }, (_, index) => `t${index}`));
  assert.equal(full.templates.length, 50);
  throwsCode(() => addIndicatorTemplate(full, template("extra")), E.CAPACITY_EXCEEDED);
  throwsCode(() => addIndicatorTemplate(full, template("t0")), E.DUPLICATE_ID);
  throwsCode(() => createIndicatorTemplateLibrary([template("a"), template("a")]), E.DUPLICATE_ID);
  const oversized = new Array(L.templates + 1);
  for (let index = 0; index <= L.templates; index += 1) Object.defineProperty(oversized, index, { get: trap, enumerable: true });
  throwsCode(() => normalizeIndicatorTemplateLibrary({ version: 1, templates: oversized }), E.CAPACITY_EXCEEDED);
  assert.equal(normalizeIndicatorTemplate(template("a", { name: `  ${"N".repeat(80)}  ` })).name.length, 80);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { name: "N".repeat(81) })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { name: "   " })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { name: 1 })), E.INVALID_TEMPLATE);
  throwsCode(() => renameIndicatorTemplate(libraryOf("a"), "a", " ", 200), E.INVALID_ARGUMENT);
  throwsCode(() => normalizeIndicatorTemplate(template(" a ")), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("")), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("__proto__")), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("x".repeat(L.idLength + 1))), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { indicators: [] })), E.EMPTY_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { indicators: [{ definitionId: "A", settings: {} }, { definitionId: "A", settings: {} }] })), E.DUPLICATE_DEFINITION);
});

test("timestamp rules are enforced", () => {
  assert.equal(normalizeIndicatorTemplate(template("a", { createdAt: 0, updatedAt: 0 })).createdAt, 0);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "1", null, undefined]) {
    throwsCode(() => normalizeIndicatorTemplate(template("a", { createdAt: bad })), E.INVALID_TIMESTAMP);
    throwsCode(() => normalizeIndicatorTemplate(template("a", { updatedAt: bad })), E.INVALID_TIMESTAMP);
    throwsCode(() => renameIndicatorTemplate(libraryOf("a"), "a", "x", bad), E.INVALID_TIMESTAMP);
  }
  throwsCode(() => normalizeIndicatorTemplate(template("a", { createdAt: 10, updatedAt: 9 })), E.INVALID_TIMESTAMP);
  throwsCode(() => renameIndicatorTemplate(libraryOf("a"), "a", "x", 99), E.INVALID_TIMESTAMP);
  throwsCode(() => replaceIndicatorTemplateSnapshot(libraryOf("a"), "a", [{ definitionId: "A", settings: {} }], 99), E.INVALID_TIMESTAMP);
  assert.equal(getIndicatorTemplate(renameIndicatorTemplate(libraryOf("a"), "a", "x", 100), "a").updatedAt, 100);
});

test("version and structure are validated strictly", () => {
  throwsCode(() => normalizeIndicatorTemplateLibrary({ version: 2, templates: [], future: 1 }), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeIndicatorTemplateLibrary({ version: "1", templates: [] }), E.INVALID_LIBRARY);
  throwsCode(() => normalizeIndicatorTemplateLibrary({ version: 1 }), E.INVALID_LIBRARY);
  throwsCode(() => normalizeIndicatorTemplateLibrary({ version: 1, templates: [], extra: 1 }), E.INVALID_LIBRARY);
  throwsCode(() => normalizeIndicatorTemplateLibrary(null), E.INVALID_LIBRARY);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { symbol: "NVDA" })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(template("a", { indicators: [{ definitionId: "A", settings: {}, extra: 1 }] })), E.INVALID_TEMPLATE);
  // eslint-disable-next-line no-sparse-arrays
  throwsCode(() => normalizeIndicatorTemplate(template("a", { indicators: [{ definitionId: "A", settings: { list: [1, , 2] } }] })), E.INVALID_SETTINGS);
});

const withSetting = (value) => template("a", { indicators: [{ definitionId: "A", settings: { value } }] });

test("unsupported settings values are rejected", () => {
  const cycle = {}; cycle.self = cycle;
  const extraProp = [1]; extraProp.foo = 1;
  const lineSeparator = String.fromCharCode(0x2028);
  const bad = [
    undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1n, Symbol("x"), () => 1,
    new Date(0), new Map(), /x/, cycle, extraProp, new (class Custom {})(), "a\u0000b", "a\nb", lineSeparator, "\ud800", "x\udc00y",
    { [Symbol("k")]: 1 }, { "a\u0000": 1 }, { "\ud800": 1 }, Object.defineProperty({}, "hidden", { value: 1, enumerable: false }),
  ];
  for (const value of bad) throwsCode(() => normalizeIndicatorTemplate(withSetting(value)), E.INVALID_SETTINGS);
  assert.equal(normalizeIndicatorTemplate(withSetting("比特币 🚀")).indicators[0].settings.value, "比特币 🚀");
  const shared = { n: 1 };
  assert.deepEqual(normalizeIndicatorTemplate(withSetting([shared, shared])).indicators[0].settings.value, [{ n: 1 }, { n: 1 }]);
});

test("oversized payloads are rejected before full traversal", () => {
  let nested = {};
  for (let depth = 0; depth < L.depth + 1; depth += 1) nested = { nested };
  throwsCode(() => normalizeIndicatorTemplate(withSetting(nested)), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => normalizeIndicatorTemplate(withSetting("x".repeat(L.stringLength + 1))), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => normalizeIndicatorTemplate(withSetting({ ["k".repeat(L.keyLength + 1)]: 1 })), E.PAYLOAD_TOO_LARGE);
  throwsCode(() => normalizeIndicatorTemplate(withSetting(new Array(L.serializedChars + 1).fill(0))), E.PAYLOAD_TOO_LARGE);
  let bomb = [0];
  for (let depth = 0; depth < 15; depth += 1) bomb = [bomb, bomb, bomb, bomb];
  throwsCode(() => normalizeIndicatorTemplate(withSetting(bomb)), E.PAYLOAD_TOO_LARGE);
  // Every string escapes to twice its length, so only the serialized check can catch this.
  const quotes = '"'.repeat(4000);
  const indicators = Array.from({ length: 30 }, (_, index) => ({ definitionId: `I${index}`, settings: { a: quotes, b: quotes, c: quotes, d: quotes } }));
  const heavy = Array.from({ length: 10 }, (_, index) => template(`h${index}`, { indicators }));
  throwsCode(() => createIndicatorTemplateLibrary(heavy), E.PAYLOAD_TOO_LARGE);
});

test("hostile objects are rejected without invoking getters", () => {
  const getter = Object.defineProperty({}, "value", { get: trap, enumerable: true });
  throwsCode(() => normalizeIndicatorTemplate(withSetting(getter)), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorTemplate(Object.defineProperty(template(), "name", { get: trap, enumerable: true })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplateLibrary(Object.defineProperty({ version: 1 }, "templates", { get: trap, enumerable: true })), E.INVALID_LIBRARY);
  const element = [1]; Object.defineProperty(element, 0, { get: trap, enumerable: true });
  throwsCode(() => normalizeIndicatorTemplate(withSetting(element)), E.INVALID_SETTINGS);
  throwsCode(() => normalizeIndicatorTemplate(Object.create(template())), E.INVALID_TEMPLATE);
  const nestedGetter = { deep: Object.defineProperty({}, "x", { get: trap, enumerable: true }) };
  const forbiddenGetter = Object.defineProperty({}, "bars", { get: trap, enumerable: true });
  throwsCode(() => captureIndicatorSnapshot(["A"], { A: forbiddenGetter }), E.INVALID_SETTINGS);
  throwsCode(() => captureIndicatorSnapshot(["A"], { A: {}, B: nestedGetter }), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot(["A"], Object.defineProperty({ A: {} }, "B", { get: trap, enumerable: true })), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorTemplate(Object.defineProperty({}, "id", { get: trap, enumerable: true })), E.INVALID_ARGUMENT);
});

test("proxies are rejected at every level, even when transparent", () => {
  throwsCode(() => normalizeIndicatorTemplate(withSetting(new Proxy({ a: 1 }, {}))), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(withSetting(new Proxy([1], {}))), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplate(new Proxy(template(), {})), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeIndicatorTemplateLibrary(new Proxy({ version: 1, templates: [] }, {})), E.INVALID_LIBRARY);
  throwsCode(() => captureIndicatorSnapshot(new Proxy(["A"], {}), { A: {} }), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot(["A"], new Proxy({ A: {} }, {})), E.INVALID_ARGUMENT);
  throwsCode(() => captureIndicatorSnapshot(["A"], { A: new Proxy({}, {}) }), E.INVALID_ARGUMENT);
  throwsCode(() => applyIndicatorTemplate(template(), new Proxy(["RSI"], {})), E.INVALID_ARGUMENT);
  const throwing = new Proxy({}, { ownKeys: trap, getPrototypeOf: () => Object.prototype });
  throwsCode(() => normalizeIndicatorTemplateLibrary(throwing), E.INVALID_LIBRARY);
  const { proxy, revoke } = Proxy.revocable({}, {}); revoke();
  throwsCode(() => normalizeIndicatorTemplate(proxy), E.INVALID_TEMPLATE);
  throwsCode(() => captureIndicatorSnapshot(["A"], proxy), E.INVALID_ARGUMENT);
});

test("prototype pollution keys are rejected and null-prototype maps are preserved", () => {
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const parsed = JSON.parse(`{"id":"a","name":"n","createdAt":1,"updatedAt":1,"indicators":[{"definitionId":"A","settings":{"inputs":{"${key}":{"polluted":true}}}}]}`);
    throwsCode(() => normalizeIndicatorTemplate(parsed), E.INVALID_SETTINGS);
  }
  assert.equal({}.polluted, undefined);
  const map = Object.create(null); map.length = 5;
  const output = normalizeIndicatorTemplate(withSetting({ map, plain: { a: 1 } })).indicators[0].settings.value;
  assert.equal(Object.getPrototypeOf(output.map), null);
  assert.equal(output.map.length, 5);
  assert.equal(Object.getPrototypeOf(output.plain), Object.prototype);
  const settingsById = Object.create(null); settingsById.A = map;
  assert.equal(Object.getPrototypeOf(captureIndicatorSnapshot(["A"], settingsById)[0].settings), null);
  const library = createIndicatorTemplateLibrary([withSetting({ map })]);
  assert.equal(serializeIndicatorTemplateLibrary(JSON.parse(serializeIndicatorTemplateLibrary(library))), serializeIndicatorTemplateLibrary(library));
  // An inherited setter must not intercept copied keys.
  Object.defineProperty(Object.prototype, "hijack", { set: trap, configurable: true });
  try {
    assert.equal(Object.hasOwn(normalizeIndicatorTemplate(withSetting({ hijack: 1 })).indicators[0].settings.value, "hijack"), true);
  } finally {
    delete Object.prototype.hijack;
  }
});

test("serialization is canonical regardless of key order and survives toJSON pollution", () => {
  const first = createIndicatorTemplateLibrary([template("a", { indicators: [{ definitionId: "A", settings: { b: 1, a: { d: [2, -0], c: "x" } } }] })]);
  const second = createIndicatorTemplateLibrary([{ indicators: [{ settings: { a: { c: "x", d: [2, 0] }, b: 1 }, definitionId: "A" }], updatedAt: 100, createdAt: 100, name: "a name", id: "a" }]);
  const expected = '{"version":1,"templates":[{"id":"a","name":"a name","createdAt":100,"updatedAt":100,"indicators":[{"definitionId":"A","settings":{"a":{"c":"x","d":[2,0]},"b":1}}]}]}';
  assert.equal(serializeIndicatorTemplateLibrary(first), expected);
  assert.equal(serializeIndicatorTemplateLibrary(second), expected);
  assert.deepEqual(normalizeIndicatorTemplateLibrary(JSON.parse(expected)), first);
  Object.defineProperty(Object.prototype, "toJSON", { value: () => "polluted", configurable: true, writable: true });
  try {
    assert.equal(serializeIndicatorTemplateLibrary(first), expected);
  } finally {
    delete Object.prototype.toJSON;
  }
});

test("inputs are not mutated, outputs are detached, repeated runs match", () => {
  const settingsById = { A: { inputs: { n: 1 }, list: [1] } };
  const activeIds = ["A"];
  const before = JSON.stringify([activeIds, settingsById]);
  const run = () => captureIndicatorTemplate({ id: "t", name: " 模板 ", now: 7, activeIds, settingsById });
  const first = run();
  assert.equal(JSON.stringify([activeIds, settingsById]), before);
  assert.equal(Object.isFrozen(settingsById.A), false);
  assert.notEqual(first.indicators[0].settings.inputs, settingsById.A.inputs);
  settingsById.A.inputs.n = 2;
  settingsById.A.list.push(2);
  assert.equal(first.indicators[0].settings.inputs.n, 1);
  assert.deepEqual(first.indicators[0].settings.list, [1]);
  settingsById.A.inputs.n = 1;
  settingsById.A.list.pop();
  assert.deepEqual(run(), first);
  const library = createIndicatorTemplateLibrary([first]);
  assert.equal(serializeIndicatorTemplateLibrary(library), serializeIndicatorTemplateLibrary(createIndicatorTemplateLibrary([run()])));
  assert.notEqual(normalizeIndicatorTemplateLibrary(library).templates[0], library.templates[0]);
  assertDeepFrozen(library);
});
