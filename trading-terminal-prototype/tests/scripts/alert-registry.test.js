import test from "node:test";
import assert from "node:assert/strict";
import * as policy from "../../src/scripts/alert-policy.js";
import {
  ALERT_REGISTRY_VERSION, ALERT_REGISTRY_LIMIT, ALERT_KINDS, ALERT_FREQUENCIES, ALERT_CONFIRMATIONS,
  ALERT_REGISTRY_FIELD_LIMITS, ALERT_REGISTRY_ERRORS, ALERT_CLONE_TITLE_SUFFIX, AlertRegistryError,
  createAlertRegistry, normalizeAlertDefinition, normalizeAlertRegistry, addAlert, updateAlert,
  setAlertEnabled, cloneAlert, removeAlert, listAlerts,
} from "../../src/scripts/alert-registry.js";

const E = ALERT_REGISTRY_ERRORS;
const T0 = 1_793_000_000_000;

const throwsCode = (fn, code, field) => assert.throws(fn, (error) => {
  assert.ok(error instanceof AlertRegistryError, `expected AlertRegistryError, got ${error}`);
  assert.equal(error.code, code);
  if (field !== undefined) assert.equal(error.details.field, field);
  return true;
});

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
}

const def = (overrides = {}) => ({
  id: "a1", kind: "script", sourceRef: "script:ma-cross#cond0", symbol: "BTCUSDT", timeframe: "1h",
  title: "均线金叉", message: "价格上穿", enabled: true, frequency: "once_per_bar", confirmation: "bar_close",
  expiresAt: null, createdAt: T0, updatedAt: T0, ...overrides,
});

const registryOf = (...defs) => defs.reduce((reg, d) => addAlert(reg, d), createAlertRegistry());
const ids = (alerts) => alerts.map((a) => a.id);

test("constants are frozen and enums are reused from alert-policy", () => {
  assert.equal(ALERT_REGISTRY_VERSION, 1);
  assert.equal(ALERT_REGISTRY_LIMIT, 500);
  assert.deepEqual(ALERT_KINDS, ["script", "price", "indicator", "drawing"]);
  assert.ok(Object.isFrozen(ALERT_KINDS));
  assert.equal(ALERT_FREQUENCIES, policy.ALERT_FREQUENCIES);
  assert.equal(ALERT_CONFIRMATIONS, policy.ALERT_CONFIRMATIONS);
  assert.equal(ALERT_REGISTRY_FIELD_LIMITS.id, policy.ALERT_LIMITS.maxIdLength);
  assert.ok(Object.isFrozen(ALERT_REGISTRY_FIELD_LIMITS));
  assert.ok(Object.isFrozen(ALERT_REGISTRY_ERRORS));
  assert.deepEqual(Object.keys(E).sort(), [
    "CAPACITY_EXCEEDED", "DUPLICATE_ID", "INVALID_ARGUMENT", "INVALID_DEFINITION", "INVALID_FILTER",
    "INVALID_IDENTITY", "INVALID_PATCH", "INVALID_REGISTRY", "NOT_FOUND", "UNSUPPORTED_VERSION",
  ]);
  for (const [key, value] of Object.entries(E)) assert.equal(key, value);
});

test("AlertRegistryError exposes stable read-only code and frozen details", () => {
  const error = new AlertRegistryError(E.NOT_FOUND, "x", { field: "id" });
  assert.equal(error.name, "AlertRegistryError");
  assert.ok(error instanceof Error);
  assert.throws(() => { "use strict"; error.code = "OTHER"; }, TypeError);
  assert.throws(() => { error.details = {}; }, TypeError);
  assert.ok(Object.isFrozen(error.details));
  assert.deepEqual(new AlertRegistryError(E.NOT_FOUND, "x").details, {});
});

test("createAlertRegistry returns fresh frozen empty registries", () => {
  const a = createAlertRegistry();
  const b = createAlertRegistry();
  assert.deepEqual(a, { version: 1, alerts: [] });
  assert.notEqual(a, b);
  assert.notEqual(a.alerts, b.alerts);
  assertDeepFrozen(a);
});

test("normalizeAlertDefinition returns exact deeply frozen detached fields", () => {
  const input = def();
  const out = normalizeAlertDefinition(input);
  assert.deepEqual(Object.keys(out), ["id", "kind", "sourceRef", "symbol", "timeframe", "title", "message", "enabled", "frequency", "confirmation", "expiresAt", "createdAt", "updatedAt"]);
  assert.deepEqual(out, input);
  assert.notEqual(out, input);
  assertDeepFrozen(out);
  assert.ok(!Object.isFrozen(input));
  const noMessage = def();
  delete noMessage.message;
  assert.equal(normalizeAlertDefinition(noMessage).message, "");
  assert.equal(normalizeAlertDefinition(def({ message: undefined })).message, "");
  assert.equal(normalizeAlertDefinition(def({ message: "" })).message, "");
  assert.equal(normalizeAlertDefinition(def({ message: "第一行\n\t第二行" })).message, "第一行\n\t第二行");
  for (const kind of ALERT_KINDS) assert.equal(normalizeAlertDefinition(def({ kind })).kind, kind);
  for (const frequency of ALERT_FREQUENCIES) assert.equal(normalizeAlertDefinition(def({ frequency })).frequency, frequency);
  for (const confirmation of ALERT_CONFIRMATIONS) assert.equal(normalizeAlertDefinition(def({ confirmation })).confirmation, confirmation);
  // null-prototype objects are plain data too.
  assert.equal(normalizeAlertDefinition(Object.assign(Object.create(null), def())).id, "a1");
});

test("normalizeAlertDefinition validates strings, enums and booleans", () => {
  const D = E.INVALID_DEFINITION;
  for (const field of ["id", "sourceRef", "symbol", "timeframe", "title"]) {
    throwsCode(() => normalizeAlertDefinition(def({ [field]: "" })), D, field);
    throwsCode(() => normalizeAlertDefinition(def({ [field]: "   " })), D, field);
    throwsCode(() => normalizeAlertDefinition(def({ [field]: 1 })), D, field);
    throwsCode(() => normalizeAlertDefinition(def({ [field]: "a\nb" })), D, field);
    throwsCode(() => normalizeAlertDefinition(def({ [field]: "x".repeat(ALERT_REGISTRY_FIELD_LIMITS[field] + 1) })), D, field);
    assert.equal(normalizeAlertDefinition(def({ [field]: "x".repeat(ALERT_REGISTRY_FIELD_LIMITS[field]) }))[field].length, ALERT_REGISTRY_FIELD_LIMITS[field]);
    const missing = def();
    delete missing[field];
    throwsCode(() => normalizeAlertDefinition(missing), D, field);
  }
  throwsCode(() => normalizeAlertDefinition(def({ message: "x".repeat(ALERT_REGISTRY_FIELD_LIMITS.message + 1) })), D, "message");
  throwsCode(() => normalizeAlertDefinition(def({ message: "a\u0000b" })), D, "message");
  throwsCode(() => normalizeAlertDefinition(def({ message: null })), D, "message");
  throwsCode(() => normalizeAlertDefinition(def({ kind: "alarm" })), D, "kind");
  throwsCode(() => normalizeAlertDefinition(def({ frequency: "always" })), D, "frequency");
  throwsCode(() => normalizeAlertDefinition(def({ confirmation: "close" })), D, "confirmation");
  throwsCode(() => normalizeAlertDefinition(def({ enabled: 1 })), D, "enabled");
  throwsCode(() => normalizeAlertDefinition(def({ enabled: undefined })), D, "enabled");
  throwsCode(() => normalizeAlertDefinition(def({ frequency: undefined })), D, "frequency");
});

test("normalizeAlertDefinition validates timestamps; expired history stays valid", () => {
  const D = E.INVALID_DEFINITION;
  for (const field of ["createdAt", "updatedAt", "expiresAt"]) {
    for (const bad of [-1, 1.5, Number.NaN, Infinity, "1", policy.ALERT_LIMITS.maxEpochMs + 1]) {
      throwsCode(() => normalizeAlertDefinition(def({ [field]: bad, ...(field === "createdAt" ? { updatedAt: T0 } : {}) })), D, field);
    }
  }
  throwsCode(() => normalizeAlertDefinition(def({ createdAt: null })), D, "createdAt");
  throwsCode(() => normalizeAlertDefinition(def({ expiresAt: undefined })), D, "expiresAt");
  throwsCode(() => normalizeAlertDefinition(def({ createdAt: T0 + 1, updatedAt: T0 })), D, "updatedAt");
  assert.equal(normalizeAlertDefinition(def({ createdAt: 0, updatedAt: 0, expiresAt: 0 })).expiresAt, 0);
  assert.equal(normalizeAlertDefinition(def({ expiresAt: T0 - 1 })).expiresAt, T0 - 1);
  assert.equal(normalizeAlertDefinition(def({ updatedAt: policy.ALERT_LIMITS.maxEpochMs })).updatedAt, policy.ALERT_LIMITS.maxEpochMs);
});

test("hostile inputs are rejected without invoking getters", () => {
  const D = E.INVALID_DEFINITION;
  let touched = false;
  const getter = def();
  Object.defineProperty(getter, "title", { get() { touched = true; return "x"; }, enumerable: true });
  throwsCode(() => normalizeAlertDefinition(getter), D, "title");
  throwsCode(() => normalizeAlertDefinition({ ...def(), extra: 1 }), D, "extra");
  throwsCode(() => normalizeAlertDefinition({ ...def(), [Symbol("s")]: 1 }), D, "<symbol>");
  throwsCode(() => normalizeAlertDefinition(JSON.parse(`{"__proto__":{"enabled":true},"id":"a"}`)), D, "__proto__");
  const inherited = Object.create(def());
  throwsCode(() => normalizeAlertDefinition(inherited), D);
  class Def { constructor() { Object.assign(this, def()); } }
  throwsCode(() => normalizeAlertDefinition(new Def()), D);
  for (const bad of [null, undefined, "x", 1, [], [def()], new Map(), () => {}]) throwsCode(() => normalizeAlertDefinition(bad), D);
  assert.equal(touched, false);
  // A polluted Object.prototype must not satisfy required fields.
  Object.prototype.kind = "script";
  try {
    const missing = def();
    delete missing.kind;
    throwsCode(() => normalizeAlertDefinition(missing), D, "kind");
  } finally {
    delete Object.prototype.kind;
  }
});

test("normalizeAlertRegistry is strict and never repairs", () => {
  const R = E.INVALID_REGISTRY;
  const valid = { version: 1, alerts: [def(), def({ id: "a2" })] };
  const out = normalizeAlertRegistry(valid);
  assert.deepEqual(out, valid);
  assertDeepFrozen(out);
  assert.notEqual(out.alerts[0], valid.alerts[0]);
  throwsCode(() => normalizeAlertRegistry({ version: 2, alerts: [] }), E.UNSUPPORTED_VERSION, "version");
  throwsCode(() => normalizeAlertRegistry({ version: 0, alerts: [] }), E.UNSUPPORTED_VERSION, "version");
  throwsCode(() => normalizeAlertRegistry({ version: "1", alerts: [] }), R, "version");
  throwsCode(() => normalizeAlertRegistry({ alerts: [] }), R, "version");
  throwsCode(() => normalizeAlertRegistry({ version: 1 }), R, "alerts");
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: [], extra: 1 }), R, "extra");
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: {} }), R, "alerts");
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: { length: 0 } }), R, "alerts");
  throwsCode(() => normalizeAlertRegistry(null), R);
  throwsCode(() => normalizeAlertRegistry([]), R);
  // Holes, extra array props, accessor elements and subclassed arrays.
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: [def(), , def({ id: "a3" })] }), R, "alerts"); // eslint-disable-line no-sparse-arrays
  const extra = [def()];
  extra.foo = 1;
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: extra }), R, "alerts");
  let touched = false;
  const accessor = [def()];
  Object.defineProperty(accessor, "0", { get() { touched = true; return def(); } });
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: accessor }), R, "alerts");
  assert.equal(touched, false);
  class MyArray extends Array {}
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: MyArray.from([def()]) }), R, "alerts");
  // Individual definitions are validated with their index.
  assert.throws(() => normalizeAlertRegistry({ version: 1, alerts: [def(), def({ id: "a2", kind: "x" })] }), (error) => {
    assert.equal(error.code, E.INVALID_DEFINITION);
    assert.equal(error.details.field, "kind");
    assert.equal(error.details.index, 1);
    return true;
  });
  assert.throws(() => normalizeAlertRegistry({ version: 1, alerts: [def(), def()] }), (error) => {
    assert.equal(error.code, E.DUPLICATE_ID);
    assert.equal(error.details.index, 1);
    assert.equal(error.details.id, "a1");
    return true;
  });
});

test("normalizeAlertRegistry enforces the capacity limit", () => {
  const full = Array.from({ length: ALERT_REGISTRY_LIMIT }, (_, i) => def({ id: `a${i}` }));
  assert.equal(normalizeAlertRegistry({ version: 1, alerts: full }).alerts.length, ALERT_REGISTRY_LIMIT);
  throwsCode(() => normalizeAlertRegistry({ version: 1, alerts: [...full, def({ id: "over" })] }), E.CAPACITY_EXCEEDED, "alerts");
});

test("addAlert appends immutably and rejects duplicates and capacity", () => {
  const empty = createAlertRegistry();
  const one = addAlert(empty, def());
  const two = addAlert(one, def({ id: "a2" }));
  assert.deepEqual(ids(empty.alerts), []);
  assert.deepEqual(ids(one.alerts), ["a1"]);
  assert.deepEqual(ids(two.alerts), ["a1", "a2"]);
  assertDeepFrozen(two);
  assert.notEqual(two.alerts[0], one.alerts[0]);
  throwsCode(() => addAlert(two, def({ id: "a2" })), E.DUPLICATE_ID, "id");
  throwsCode(() => addAlert(two, def({ kind: "x" })), E.INVALID_DEFINITION, "kind");
  throwsCode(() => addAlert({ version: 1 }, def()), E.INVALID_REGISTRY);
  const full = normalizeAlertRegistry({ version: 1, alerts: Array.from({ length: ALERT_REGISTRY_LIMIT }, (_, i) => def({ id: `a${i}` })) });
  throwsCode(() => addAlert(full, def({ id: "new" })), E.CAPACITY_EXCEEDED);
  // Mutable caller inputs are accepted and left untouched.
  const input = { version: 1, alerts: [def()] };
  const snapshot = JSON.stringify(input);
  addAlert(input, def({ id: "z" }));
  assert.equal(JSON.stringify(input), snapshot);
});

test("updateAlert changes mutable fields, keeps position and detaches", () => {
  const reg = registryOf(def({ id: "a" }), def({ id: "b" }), def({ id: "c" }));
  const patch = { title: "新标题", message: "", enabled: false, frequency: "every_trigger", confirmation: "immediate", expiresAt: T0 + 10, updatedAt: T0 + 5 };
  const next = updateAlert(reg, "b", patch);
  assert.deepEqual(ids(next.alerts), ["a", "b", "c"]);
  assert.deepEqual(next.alerts[1], { ...def({ id: "b" }), ...patch });
  assert.equal(reg.alerts[1].title, "均线金叉");
  assert.deepEqual(next.alerts[0], reg.alerts[0]);
  assert.notEqual(next.alerts[0], reg.alerts[0]);
  assertDeepFrozen(next);
  // Equal updatedAt is allowed; null clears expiry.
  assert.equal(updateAlert(next, "b", { expiresAt: null, updatedAt: T0 + 5 }).alerts[1].expiresAt, null);
});

test("updateAlert rejects bad patches", () => {
  const reg = registryOf(def({ id: "a", updatedAt: T0 + 10 }));
  const P = E.INVALID_PATCH;
  throwsCode(() => updateAlert(reg, "a", {}), P, "patch");
  throwsCode(() => updateAlert(reg, "a", { title: undefined, updatedAt: T0 + 10 }), P, "patch");
  throwsCode(() => updateAlert(reg, "a", { updatedAt: T0 + 10 }), P, "patch");
  throwsCode(() => updateAlert(reg, "a", { title: "x" }), P, "updatedAt");
  for (const field of ["id", "kind", "sourceRef", "symbol", "timeframe", "createdAt", "bogus"]) {
    throwsCode(() => updateAlert(reg, "a", { [field]: "x", updatedAt: T0 + 11 }), P, field);
  }
  throwsCode(() => updateAlert(reg, "a", { title: "x", updatedAt: T0 + 9 }), P, "updatedAt");
  throwsCode(() => updateAlert(reg, "a", { title: "x", updatedAt: -1 }), P, "updatedAt");
  throwsCode(() => updateAlert(reg, "a", { title: " ", updatedAt: T0 + 11 }), P, "title");
  throwsCode(() => updateAlert(reg, "a", { frequency: "x", updatedAt: T0 + 11 }), P, "frequency");
  throwsCode(() => updateAlert(reg, "a", { enabled: "yes", updatedAt: T0 + 11 }), P, "enabled");
  throwsCode(() => updateAlert(reg, "a", { expiresAt: 1.5, updatedAt: T0 + 11 }), P, "expiresAt");
  throwsCode(() => updateAlert(reg, "a", { message: null, updatedAt: T0 + 11 }), P, "message");
  throwsCode(() => updateAlert(reg, "a", { [Symbol("x")]: 1, updatedAt: T0 + 11 }), P, "<symbol>");
  let touched = false;
  const accessor = { updatedAt: T0 + 11 };
  Object.defineProperty(accessor, "title", { get() { touched = true; return "x"; }, enumerable: true });
  throwsCode(() => updateAlert(reg, "a", accessor), P, "title");
  assert.equal(touched, false);
  throwsCode(() => updateAlert(reg, "a", null), P);
  throwsCode(() => updateAlert(reg, "a", Object.create({ title: "x", updatedAt: T0 + 11 })), P);
  throwsCode(() => updateAlert(reg, "missing", { title: "x", updatedAt: T0 + 11 }), E.NOT_FOUND, "id");
  throwsCode(() => updateAlert(reg, 1, { title: "x", updatedAt: T0 + 11 }), E.INVALID_ARGUMENT, "id");
  throwsCode(() => updateAlert(reg, "", { title: "x", updatedAt: T0 + 11 }), E.INVALID_ARGUMENT, "id");
});

test("setAlertEnabled follows update rules", () => {
  const reg = registryOf(def({ id: "a" }), def({ id: "b" }));
  const off = setAlertEnabled(reg, "a", false, T0 + 1);
  assert.equal(off.alerts[0].enabled, false);
  assert.equal(off.alerts[0].updatedAt, T0 + 1);
  assert.equal(setAlertEnabled(off, "a", true, T0 + 2).alerts[0].enabled, true);
  throwsCode(() => setAlertEnabled(reg, "a", "no", T0 + 1), E.INVALID_PATCH, "enabled");
  throwsCode(() => setAlertEnabled(off, "a", true, T0), E.INVALID_PATCH, "updatedAt");
  throwsCode(() => setAlertEnabled(reg, "a", true, undefined), E.INVALID_PATCH, "updatedAt");
  throwsCode(() => setAlertEnabled(reg, "x", true, T0 + 1), E.NOT_FOUND);
});

test("cloneAlert appends a disabled copy with policy and metadata", () => {
  const source = def({ id: "a", enabled: true, expiresAt: T0 + 100, message: "原消息" });
  const reg = registryOf(source, def({ id: "b" }));
  const next = cloneAlert(reg, "a", { id: "a-copy", createdAt: T0 + 50, updatedAt: T0 + 50 });
  assert.deepEqual(ids(next.alerts), ["a", "b", "a-copy"]);
  assert.deepEqual(next.alerts[2], {
    ...source, id: "a-copy", title: `均线金叉${ALERT_CLONE_TITLE_SUFFIX}`, enabled: false, createdAt: T0 + 50, updatedAt: T0 + 50,
  });
  assert.equal(ALERT_CLONE_TITLE_SUFFIX, "（副本）");
  assertDeepFrozen(next);
  assert.equal(cloneAlert(reg, "a", { id: "c", createdAt: 0, updatedAt: 0, title: "自定义" }).alerts[2].title, "自定义");
  // createdAt may precede the source because the caller owns identity timestamps.
  assert.equal(cloneAlert(reg, "a", { id: "c", createdAt: 0, updatedAt: 0, title: undefined }).alerts[2].createdAt, 0);
});

test("cloneAlert validates identity, duplicates, capacity and source", () => {
  const I = E.INVALID_IDENTITY;
  const reg = registryOf(def({ id: "a" }));
  const identity = { id: "c", createdAt: T0, updatedAt: T0 };
  throwsCode(() => cloneAlert(reg, "a", { ...identity, id: "a" }), E.DUPLICATE_ID, "id");
  throwsCode(() => cloneAlert(reg, "missing", identity), E.NOT_FOUND, "id");
  throwsCode(() => cloneAlert(reg, null, identity), E.INVALID_ARGUMENT, "id");
  throwsCode(() => cloneAlert(reg, "a", { id: "c", createdAt: T0 }), I, "updatedAt");
  throwsCode(() => cloneAlert(reg, "a", { createdAt: T0, updatedAt: T0 }), I, "id");
  throwsCode(() => cloneAlert(reg, "a", { ...identity, updatedAt: T0 - 1 }), I, "updatedAt");
  throwsCode(() => cloneAlert(reg, "a", { ...identity, title: "" }), I, "title");
  throwsCode(() => cloneAlert(reg, "a", { ...identity, enabled: true }), I, "enabled");
  throwsCode(() => cloneAlert(reg, "a", { ...identity, kind: "price" }), I, "kind");
  throwsCode(() => cloneAlert(reg, "a", null), I);
  // Default title that would overflow the limit is an explicit error, not a silent truncation.
  const long = registryOf(def({ id: "a", title: "x".repeat(ALERT_REGISTRY_FIELD_LIMITS.title) }));
  throwsCode(() => cloneAlert(long, "a", identity), I, "title");
  const full = normalizeAlertRegistry({ version: 1, alerts: Array.from({ length: ALERT_REGISTRY_LIMIT }, (_, i) => def({ id: `a${i}` })) });
  throwsCode(() => cloneAlert(full, "a0", identity), E.CAPACITY_EXCEEDED);
});

test("removeAlert removes immutably and reports not-found", () => {
  const reg = registryOf(def({ id: "a" }), def({ id: "b" }), def({ id: "c" }));
  const next = removeAlert(reg, "b");
  assert.deepEqual(ids(next.alerts), ["a", "c"]);
  assert.deepEqual(ids(reg.alerts), ["a", "b", "c"]);
  assertDeepFrozen(next);
  assert.deepEqual(removeAlert(removeAlert(next, "a"), "c"), createAlertRegistry());
  throwsCode(() => removeAlert(next, "b"), E.NOT_FOUND, "id");
  throwsCode(() => removeAlert(next, undefined), E.INVALID_ARGUMENT, "id");
  throwsCode(() => removeAlert({ version: 2, alerts: [] }, "a"), E.UNSUPPORTED_VERSION);
});

test("listAlerts filters in registry order with an explicit expiration boundary", () => {
  const reg = registryOf(
    def({ id: "s1", kind: "script", symbol: "BTCUSDT", expiresAt: null }),
    def({ id: "p1", kind: "price", symbol: "ETHUSDT", enabled: false, expiresAt: T0 + 100 }),
    def({ id: "s2", kind: "script", symbol: "ETHUSDT", expiresAt: T0 + 200 }),
    def({ id: "d1", kind: "drawing", symbol: "BTCUSDT", enabled: false, expiresAt: 0 }),
  );
  assert.deepEqual(ids(listAlerts(reg, { includeExpired: true })), ["s1", "p1", "s2", "d1"]);
  assert.deepEqual(ids(listAlerts(reg, { asOf: T0 + 99 })), ["s1", "p1", "s2"]);
  assert.deepEqual(ids(listAlerts(reg, { asOf: T0 + 100 })), ["s1", "s2"]);
  assert.deepEqual(ids(listAlerts(reg, { asOf: T0 + 200 })), ["s1"]);
  assert.deepEqual(ids(listAlerts(reg, { asOf: T0 + 100, includeExpired: true })), ["s1", "p1", "s2", "d1"]);
  assert.deepEqual(ids(listAlerts(reg, { asOf: 0, includeExpired: false })), ["s1", "p1", "s2"]);
  assert.deepEqual(ids(listAlerts(reg, { kind: "script", includeExpired: true })), ["s1", "s2"]);
  assert.deepEqual(ids(listAlerts(reg, { symbol: "ETHUSDT", includeExpired: true })), ["p1", "s2"]);
  assert.deepEqual(ids(listAlerts(reg, { enabled: false, includeExpired: true })), ["p1", "d1"]);
  assert.deepEqual(ids(listAlerts(reg, { kind: "script", symbol: "ETHUSDT", enabled: true, asOf: T0 })), ["s2"]);
  assert.deepEqual(ids(listAlerts(reg, { kind: "indicator", includeExpired: true })), []);
  assert.deepEqual(ids(listAlerts(createAlertRegistry(), { asOf: T0 })), []);
  const listed = listAlerts(reg, { includeExpired: true });
  assertDeepFrozen(listed);
  assert.notEqual(listed[0], reg.alerts[0]);
  assert.notEqual(listAlerts(reg, { includeExpired: true }), listed);
});

test("listAlerts validates filters strictly and never guesses the clock", () => {
  const F = E.INVALID_FILTER;
  const reg = registryOf(def());
  throwsCode(() => listAlerts(reg), F, "asOf");
  throwsCode(() => listAlerts(reg, {}), F, "asOf");
  throwsCode(() => listAlerts(reg, { includeExpired: false }), F, "asOf");
  throwsCode(() => listAlerts(reg, { asOf: -1 }), F, "asOf");
  throwsCode(() => listAlerts(reg, { asOf: "now", includeExpired: true }), F, "asOf");
  throwsCode(() => listAlerts(reg, { kind: "alarm", asOf: T0 }), F, "kind");
  throwsCode(() => listAlerts(reg, { symbol: "", asOf: T0 }), F, "symbol");
  throwsCode(() => listAlerts(reg, { enabled: 0, asOf: T0 }), F, "enabled");
  throwsCode(() => listAlerts(reg, { includeExpired: "yes" }), F, "includeExpired");
  throwsCode(() => listAlerts(reg, { asOf: T0, timeframe: "1h" }), F, "timeframe");
  throwsCode(() => listAlerts(reg, { asOf: T0, [Symbol("k")]: 1 }), F, "<symbol>");
  throwsCode(() => listAlerts(reg, null), F);
  throwsCode(() => listAlerts(reg, Object.create({ includeExpired: true })), F);
  let touched = false;
  const accessor = {};
  Object.defineProperty(accessor, "includeExpired", { get() { touched = true; return true; }, enumerable: true });
  throwsCode(() => listAlerts(reg, accessor), F, "includeExpired");
  assert.equal(touched, false);
  throwsCode(() => listAlerts({ version: 1, alerts: "x" }, { includeExpired: true }), E.INVALID_REGISTRY);
});

test("deterministic replay and JSON roundtrip", () => {
  const replay = () => {
    let reg = createAlertRegistry();
    reg = addAlert(reg, def({ id: "a" }));
    reg = addAlert(reg, def({ id: "b", kind: "indicator", expiresAt: T0 + 60_000 }));
    reg = setAlertEnabled(reg, "a", false, T0 + 1);
    reg = cloneAlert(reg, "b", { id: "b2", createdAt: T0 + 2, updatedAt: T0 + 2 });
    reg = updateAlert(reg, "b2", { title: "复制后改名", enabled: true, updatedAt: T0 + 3 });
    reg = removeAlert(reg, "b");
    return reg;
  };
  const first = replay();
  const second = replay();
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.deepEqual(ids(first.alerts), ["a", "b2"]);
  const roundtrip = normalizeAlertRegistry(JSON.parse(JSON.stringify(first)));
  assert.deepEqual(roundtrip, first);
  assertDeepFrozen(roundtrip);
  assert.deepEqual(normalizeAlertRegistry(roundtrip), roundtrip);
});

test("inputs are never mutated by any operation", () => {
  const raw = { version: 1, alerts: [def({ id: "a" }), def({ id: "b" })] };
  const snapshot = JSON.stringify(raw);
  const patch = { title: "t", updatedAt: T0 + 1 };
  const identity = { id: "c", createdAt: T0, updatedAt: T0 };
  const filters = { asOf: T0 };
  normalizeAlertRegistry(raw);
  updateAlert(raw, "a", patch);
  setAlertEnabled(raw, "a", false, T0 + 1);
  cloneAlert(raw, "a", identity);
  removeAlert(raw, "a");
  listAlerts(raw, filters);
  assert.equal(JSON.stringify(raw), snapshot);
  assert.deepEqual(patch, { title: "t", updatedAt: T0 + 1 });
  assert.deepEqual(identity, { id: "c", createdAt: T0, updatedAt: T0 });
  assert.deepEqual(filters, { asOf: T0 });
  for (const value of [raw, raw.alerts, ...raw.alerts, patch, identity, filters]) assert.ok(!Object.isFrozen(value));
});
