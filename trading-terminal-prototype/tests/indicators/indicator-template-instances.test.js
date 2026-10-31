import test from "node:test";
import assert from "node:assert/strict";
import {
  INDICATOR_INSTANCE_TEMPLATE_VERSION, applyInstanceTemplate, captureInstanceSnapshots, captureInstanceTemplate,
  createInstanceTemplateLibrary, migrateIndicatorTemplateLibraryV1, migrateIndicatorTemplateV1,
  normalizeInstanceTemplate, normalizeInstanceTemplateLibrary, serializeInstanceTemplateLibrary,
} from "../../src/indicators/indicator-template-instances.js";
import {
  INDICATOR_TEMPLATE_ERRORS, INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS, INDICATOR_TEMPLATE_LIMITS, INDICATOR_TEMPLATE_WARNINGS,
  IndicatorTemplateError, createIndicatorTemplateLibrary,
} from "../../src/indicators/indicator-templates.js";
import { normalizeIndicatorInstanceCollection } from "../../src/indicators/indicator-instances.js";

const E = INDICATOR_TEMPLATE_ERRORS;
const L = INDICATOR_TEMPLATE_LIMITS;
const trap = () => { throw new Error("getter must not run"); };
const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof IndicatorTemplateError && error.code === code);

const twoMA = () => [
  { definitionId: "MA", name: "MA 快", settings: { period: 10, color: "#f3b23f", visible: true, pane: "main" } },
  { definitionId: "RSI", name: "RSI", settings: { period: 14, pane: "sub", subPane: "pane-RSI" } },
  { definitionId: "MA", name: "MA 慢", settings: { period: 50, color: "#4da3ff", visible: false, pane: "sub", subPane: "pane-RSI" } },
];
const template = (id = "t1", extra = {}) => ({ id, name: `${id} name`, createdAt: 100, updatedAt: 100, indicators: twoMA(), ...extra });
const counterIds = (prefix) => { let n = 0; return () => `${prefix}-${++n}`; };

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const key of Reflect.ownKeys(value)) assertDeepFrozen(value[key], `${path}.${String(key)}`);
}

test("version constant and library round trip with repeated definitions in order", () => {
  assert.equal(INDICATOR_INSTANCE_TEMPLATE_VERSION, 2);
  const library = createInstanceTemplateLibrary([template()]);
  assert.equal(library.version, 2);
  assert.deepEqual(library.templates[0].indicators.map((item) => [item.definitionId, item.name, item.settings.period]), [
    ["MA", "MA 快", 10], ["RSI", "RSI", 14], ["MA", "MA 慢", 50],
  ]);
  assertDeepFrozen(library);
  const text = serializeInstanceTemplateLibrary(library);
  assert.deepEqual(normalizeInstanceTemplateLibrary(JSON.parse(text)), library);
  assert.equal(serializeInstanceTemplateLibrary(JSON.parse(text)), text);
  assert.equal(text.includes('"id":"MA'), false);
});

test("capture keeps two MAs with different periods and panes, and stores no instance ids", () => {
  const created = captureInstanceTemplate({ id: "t", name: " 双均线 ", now: 5, snapshots: twoMA() });
  assert.equal(created.name, "双均线");
  assert.equal(created.createdAt, 5);
  assert.deepEqual(created.indicators.filter((item) => item.definitionId === "MA").map((item) => [item.settings.period, item.settings.pane]), [[10, "main"], [50, "sub"]]);
  throwsCode(() => captureInstanceSnapshots([{ id: "inst-1", definitionId: "MA", name: "x", settings: {} }]), E.INVALID_ARGUMENT);
  throwsCode(() => captureInstanceSnapshots([{ definitionId: "MA", settings: {} }]), E.INVALID_ARGUMENT);
  throwsCode(() => captureInstanceSnapshots([]), E.EMPTY_TEMPLATE);
  throwsCode(() => captureInstanceTemplate({ id: "t", name: "t", now: 5, snapshots: twoMA(), symbol: "NVDA" }), E.INVALID_ARGUMENT);
  throwsCode(() => captureInstanceSnapshots(Array.from({ length: L.indicators + 1 }, () => twoMA()[0])), E.CAPACITY_EXCEEDED);
});

test("chart context fields never leak into a template", () => {
  const forbidden = Object.fromEntries(INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS.map((key) => [key, { leaked: key }]));
  const snapshots = captureInstanceSnapshots([{ definitionId: "MA", name: "MA", settings: { period: 20, inputs: { symbol: "user" }, ...forbidden } }]);
  assert.deepEqual(snapshots[0].settings, { period: 20, inputs: { symbol: "user" } });
  const text = serializeInstanceTemplateLibrary(createInstanceTemplateLibrary([template("x", { indicators: [{ definitionId: "MA", name: "MA", settings: forbidden }] })]));
  assert.equal(text.includes("leaked"), false);
  for (const key of ["symbol", "timeframe", "bars", "drawings", "alerts", "viewport"]) {
    throwsCode(() => normalizeInstanceTemplate(template("x", { [key]: "NVDA" })), E.INVALID_TEMPLATE);
  }
});

test("v1 library and template migrate without ids and name defaults to definitionId", () => {
  const v1 = createIndicatorTemplateLibrary([
    { id: "a", name: "A", createdAt: 1, updatedAt: 2, indicators: [{ definitionId: "MA20", settings: { period: 20, pane: "main" } }, { definitionId: "custom:abc", settings: { visible: true } }] },
    { id: "b", name: "B", createdAt: 3, updatedAt: 3, indicators: [{ definitionId: "x".repeat(120), settings: {} }] },
  ]);
  const migrated = migrateIndicatorTemplateLibraryV1(v1);
  assert.equal(migrated.version, 2);
  assert.deepEqual(migrated.templates.map((item) => [item.id, item.name, item.createdAt, item.updatedAt]), [["a", "A", 1, 2], ["b", "B", 3, 3]]);
  assert.deepEqual(migrated.templates[0].indicators.map((item) => [item.definitionId, item.name]), [["MA20", "MA20"], ["custom:abc", "custom:abc"]]);
  assert.equal(migrated.templates[1].indicators[0].name.length, 80);
  assert.deepEqual(migrated.templates[0].indicators[0].settings, { period: 20, pane: "main" });
  assert.equal(JSON.stringify(migrated).includes("legacy:"), false);
  assertDeepFrozen(migrated);
  assert.deepEqual(migrateIndicatorTemplateV1(v1.templates[0]), migrated.templates[0]);
  assert.deepEqual(migrateIndicatorTemplateLibraryV1(JSON.parse(JSON.stringify(v1))), migrated);
  // v1 input remains read-only; v2 normalize refuses v1 and migrate refuses v2.
  throwsCode(() => normalizeInstanceTemplateLibrary(v1), E.UNSUPPORTED_VERSION);
  throwsCode(() => migrateIndicatorTemplateLibraryV1(migrated), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeInstanceTemplateLibrary({ version: 3, templates: [] }), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeInstanceTemplateLibrary({ version: "2", templates: [] }), E.INVALID_LIBRARY);
});

test("a migrated v1 template still applies", () => {
  const v1 = { id: "a", name: "A", createdAt: 1, updatedAt: 1, indicators: [{ definitionId: "RSI", settings: { period: 14, pane: "sub" } }, { definitionId: "MA20", settings: { period: 20 } }] };
  const applied = applyInstanceTemplate(migrateIndicatorTemplateV1(v1), ["MA20", "RSI"], counterIds("n"));
  assert.deepEqual(applied.instances.map((item) => [item.id, item.definitionId, item.name]), [["n-1", "RSI", "RSI"], ["n-2", "MA20", "MA20"]]);
  assert.deepEqual(applied.instances[0].settings, { period: 14, pane: "sub" });
});

test("applying twice yields independent ids and no shared references", () => {
  const saved = normalizeInstanceTemplate(template());
  const before = serializeInstanceTemplateLibrary(createInstanceTemplateLibrary([saved]));
  const first = applyInstanceTemplate(saved, ["MA", "RSI"], counterIds("a"));
  const second = applyInstanceTemplate(saved, ["MA", "RSI"], counterIds("b"));
  assert.deepEqual(first.instances.map((item) => item.id), ["a-1", "a-2", "a-3"]);
  assert.deepEqual(second.instances.map((item) => item.id), ["b-1", "b-2", "b-3"]);
  assert.deepEqual(first.instances.map((item) => item.definitionId), ["MA", "RSI", "MA"]);
  assert.deepEqual(first.instances.map((item) => item.settings.period), [10, 14, 50]);
  first.instances.forEach((item, index) => {
    assert.notEqual(item.settings, second.instances[index].settings);
    assert.notEqual(item.settings, saved.indicators[index].settings);
    assert.deepEqual(item.settings, saved.indicators[index].settings);
  });
  assert.equal(new Set([...first.instances, ...second.instances].map((item) => item.id)).size, 6);
  assertDeepFrozen(first);
  assert.equal(serializeInstanceTemplateLibrary(createInstanceTemplateLibrary([saved])), before);
  // Result is a valid instance collection (same definition repeated, ids unique).
  assert.equal(normalizeIndicatorInstanceCollection({ version: 1, instances: first.instances }).instances.length, 3);
  // Deterministic: same allocator behavior yields the same result.
  assert.deepEqual(applyInstanceTemplate(saved, ["MA", "RSI"], counterIds("a")), first);
});

test("allocator receives the snapshot and template index and is validated", () => {
  const calls = [];
  applyInstanceTemplate(template(), ["MA"], (snapshot, index) => { calls.push([snapshot.definitionId, snapshot.name, index]); return `i${index}`; });
  assert.deepEqual(calls, [["MA", "MA 快", 0], ["MA", "MA 慢", 2]]);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], () => "same"), E.DUPLICATE_ID);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], () => ""), E.INVALID_ARGUMENT);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], () => 5), E.INVALID_ARGUMENT);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], () => "__proto__"), E.INVALID_ARGUMENT);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], () => { throw new Error("boom"); }), E.INVALID_ARGUMENT);
  throwsCode(() => applyInstanceTemplate(template(), ["MA"], undefined), E.INVALID_ARGUMENT);
  const mutator = (snapshot, index) => { assert.throws(() => { "use strict"; snapshot.settings.period = 1; }); return `m${index}`; };
  assert.equal(applyInstanceTemplate(template(), ["MA"], mutator).instances[0].settings.period, 10);
});

test("missing definitions are skipped with structured warnings", () => {
  const saved = template("t", { indicators: [
    { definitionId: "custom:gone", name: "丢失脚本", settings: { visible: true } },
    { definitionId: "MA", name: "MA", settings: { period: 20 } },
    { definitionId: "custom:gone", name: "丢失脚本 2", settings: {} },
  ] });
  const applied = applyInstanceTemplate(saved, ["MA"], counterIds("x"));
  assert.deepEqual(applied.instances.map((item) => item.id), ["x-1"]);
  assert.deepEqual(applied.warnings.map((item) => [item.code, item.definitionId, item.index]), [
    [INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE, "custom:gone", 0],
    [INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE, "custom:gone", 2],
  ]);
  assertDeepFrozen(applied.warnings);
  const none = applyInstanceTemplate(saved, [], counterIds("x"));
  assert.deepEqual(none.instances, []);
  assert.equal(none.warnings.length, 3);
  throwsCode(() => applyInstanceTemplate(saved, "MA", counterIds("x")), E.INVALID_ARGUMENT);
  throwsCode(() => applyInstanceTemplate(saved, [1], counterIds("x")), E.INVALID_ARGUMENT);
});

test("structure, names, timestamps, capacity and duplicate ids are enforced", () => {
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [] })), E.EMPTY_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [{ definitionId: "A", name: "  ", settings: {} }] })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [{ definitionId: "A", name: "n".repeat(81), settings: {} }] })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [{ definitionId: "A", name: "n", settings: {}, id: "x" }] })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [{ definitionId: "A", name: "n", settings: [] }] })), E.INVALID_SETTINGS);
  throwsCode(() => normalizeInstanceTemplate(template("a", { createdAt: 10, updatedAt: 9 })), E.INVALID_TIMESTAMP);
  throwsCode(() => normalizeInstanceTemplate(template(" a ")), E.INVALID_TEMPLATE);
  throwsCode(() => createInstanceTemplateLibrary([template("a"), template("a")]), E.DUPLICATE_ID);
  throwsCode(() => createInstanceTemplateLibrary(Array.from({ length: L.templates + 1 }, (_, index) => template(`t${index}`))), E.CAPACITY_EXCEEDED);
  throwsCode(() => normalizeInstanceTemplateLibrary({ version: 2, templates: [], extra: 1 }), E.INVALID_LIBRARY);
  assert.equal(normalizeInstanceTemplate(template("a", { indicators: [{ definitionId: "A", name: "  名称  ", settings: {} }] })).indicators[0].name, "名称");
  const oversized = new Array(L.templates + 1);
  for (let index = 0; index <= L.templates; index += 1) Object.defineProperty(oversized, index, { get: trap, enumerable: true });
  throwsCode(() => normalizeInstanceTemplateLibrary({ version: 2, templates: oversized }), E.CAPACITY_EXCEEDED);
  const quotes = '"'.repeat(4000);
  const heavy = Array.from({ length: 30 }, (_, index) => ({ definitionId: `I${index}`, name: "h", settings: { a: quotes, b: quotes, c: quotes, d: quotes } }));
  throwsCode(() => createInstanceTemplateLibrary(Array.from({ length: 10 }, (_, index) => template(`h${index}`, { indicators: heavy }))), E.PAYLOAD_TOO_LARGE);
});

test("unsafe values, getters and proxies are rejected", () => {
  const withSetting = (value) => template("a", { indicators: [{ definitionId: "A", name: "A", settings: { value } }] });
  const cycle = {}; cycle.self = cycle;
  for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, 1n, Symbol("x"), () => 1, new Date(0), new Map(), cycle, "a\u0000b", "\ud800", { "\ud800": 1 }]) {
    throwsCode(() => normalizeInstanceTemplate(withSetting(value)), E.INVALID_SETTINGS);
  }
  let nested = {};
  for (let depth = 0; depth < L.depth + 1; depth += 1) nested = { nested };
  throwsCode(() => normalizeInstanceTemplate(withSetting(nested)), E.PAYLOAD_TOO_LARGE);
  for (const key of ["__proto__", "constructor", "prototype"]) {
    const parsed = JSON.parse(`{"id":"a","name":"n","createdAt":1,"updatedAt":1,"indicators":[{"definitionId":"A","name":"A","settings":{"${key}":{"polluted":true}}}]}`);
    throwsCode(() => normalizeInstanceTemplate(parsed), E.INVALID_SETTINGS);
  }
  assert.equal({}.polluted, undefined);
  throwsCode(() => normalizeInstanceTemplate(withSetting(Object.defineProperty({}, "x", { get: trap, enumerable: true }))), E.INVALID_SETTINGS);
  throwsCode(() => normalizeInstanceTemplate(Object.defineProperty(template(), "name", { get: trap, enumerable: true })), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(template("a", { indicators: [Object.defineProperty({ definitionId: "A", settings: {} }, "name", { get: trap, enumerable: true })] })), E.INVALID_TEMPLATE);
  throwsCode(() => captureInstanceSnapshots([Object.defineProperty({ definitionId: "A", settings: {} }, "name", { get: trap, enumerable: true })]), E.INVALID_ARGUMENT);
  throwsCode(() => captureInstanceSnapshots(new Proxy(twoMA(), {})), E.INVALID_ARGUMENT);
  throwsCode(() => captureInstanceSnapshots([{ definitionId: "A", name: "A", settings: new Proxy({ a: 1 }, {}) }]), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(new Proxy(template(), {})), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplateLibrary(new Proxy({ version: 2, templates: [] }, {})), E.INVALID_LIBRARY);
  throwsCode(() => applyInstanceTemplate(template(), new Proxy(["MA"], {}), counterIds("x")), E.INVALID_ARGUMENT);
  const { proxy, revoke } = Proxy.revocable({}, {}); revoke();
  throwsCode(() => normalizeInstanceTemplate(proxy), E.INVALID_TEMPLATE);
  throwsCode(() => normalizeInstanceTemplate(Object.create(template())), E.INVALID_TEMPLATE);
  Object.defineProperty(Object.prototype, "toJSON", { value: () => "polluted", configurable: true, writable: true });
  try {
    assert.ok(serializeInstanceTemplateLibrary(createInstanceTemplateLibrary([template()])).startsWith('{"version":2'));
  } finally {
    delete Object.prototype.toJSON;
  }
});

test("inputs are not mutated, outputs are frozen and detached, serialization is canonical", () => {
  const snapshots = [{ definitionId: "A", name: "A", settings: { b: 1, a: { d: [2, -0], c: "x" }, 2: 1, 10: 2 } }];
  const before = JSON.stringify(snapshots);
  const captured = captureInstanceTemplate({ id: "t", name: "t", now: 7, snapshots });
  assert.equal(JSON.stringify(snapshots), before);
  assert.equal(Object.isFrozen(snapshots[0].settings), false);
  snapshots[0].settings.a.c = "changed";
  assert.equal(captured.indicators[0].settings.a.c, "x");
  assertDeepFrozen(captured);
  const first = createInstanceTemplateLibrary([captured]);
  const reordered = createInstanceTemplateLibrary([{ indicators: [{ settings: { 10: 2, 2: 1, a: { c: "x", d: [2, 0] }, b: 1 }, name: "A", definitionId: "A" }], updatedAt: 7, createdAt: 7, name: "t", id: "t" }]);
  const expected = '{"version":2,"templates":[{"id":"t","name":"t","createdAt":7,"updatedAt":7,"indicators":[{"definitionId":"A","name":"A","settings":{"10":2,"2":1,"a":{"c":"x","d":[2,0]},"b":1}}]}]}';
  assert.equal(serializeInstanceTemplateLibrary(first), expected);
  assert.equal(serializeInstanceTemplateLibrary(reordered), expected);
});
