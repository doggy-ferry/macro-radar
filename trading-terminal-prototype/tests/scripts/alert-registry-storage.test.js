import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ALERT_REGISTRY_STORAGE_SCHEMA, ALERT_REGISTRY_STORAGE_VERSION, ALERT_REGISTRY_STORAGE_KEY,
  ALERT_REGISTRY_STORAGE_STAGED_KEY, ALERT_REGISTRY_STORAGE_MAX_CHARS, ALERT_REGISTRY_STORAGE_ERRORS,
  loadAlertRegistry, saveAlertRegistry,
} from "../../src/scripts/alert-registry-storage.js";
import {
  ALERT_REGISTRY_LIMIT, ALERT_REGISTRY_FIELD_LIMITS, addAlert, createAlertRegistry, normalizeAlertRegistry,
} from "../../src/scripts/alert-registry.js";
import { ALERT_LIMITS } from "../../src/scripts/alert-policy.js";

const E = ALERT_REGISTRY_STORAGE_ERRORS;
const KEY = ALERT_REGISTRY_STORAGE_KEY;
const STAGED = ALERT_REGISTRY_STORAGE_STAGED_KEY;
const MAX = ALERT_REGISTRY_STORAGE_MAX_CHARS;
const T0 = 1_793_000_000_000;

const def = (overrides = {}) => ({
  id: "a1", kind: "script", sourceRef: "script:ma-cross#cond0", symbol: "BTCUSDT", timeframe: "1h",
  title: "均线金叉", message: "价格上穿", enabled: true, frequency: "once_per_bar", confirmation: "bar_close",
  expiresAt: null, createdAt: T0, updatedAt: T0, ...overrides,
});
const registryOf = (...defs) => defs.reduce((reg, d) => addAlert(reg, d), createAlertRegistry());
const envelope = (revision, registry = registryOf(def()), extra = {}) => JSON.stringify({
  schema: ALERT_REGISTRY_STORAGE_SCHEMA, version: 1, revision, registry, ...extra,
});

/** Storage with prototype methods (like real Storage), an operation log and fault injection. */
class MemoryStorage {
  constructor(entries = {}, faults = {}) {
    this.map = new Map(Object.entries(entries));
    this.log = [];
    this.faults = faults;
  }
  getItem(key) {
    this.log.push(`get ${key}`);
    if (this.faults.get?.(key)) throw new Error("read failed");
    return this.map.has(key) ? this.map.get(key) : null;
  }
  setItem(key, value) {
    this.log.push(`set ${key}`);
    if (this.faults.set?.(key)) { const error = new Error("quota"); error.name = "QuotaExceededError"; throw error; }
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.log.push(`remove ${key}`);
    if (this.faults.remove?.(key)) throw new Error("remove failed");
    this.map.delete(key);
  }
  snapshot() { return JSON.stringify([...this.map.entries()]); }
  mutations() { return this.log.filter((entry) => !entry.startsWith("get ")); }
}

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
}
const codes = (result) => result.warnings.map((w) => `${w.code}@${w.key}`);

/** Worst-case registry: every string field at its limit, built from lone high surrogates (6 chars each in JSON). */
function worstCaseRegistry() {
  const fill = (length, last = 0xd800) => "\ud800".repeat(length - 1) + String.fromCharCode(last);
  const L = ALERT_REGISTRY_FIELD_LIMITS;
  const max = ALERT_LIMITS.maxEpochMs;
  const alerts = Array.from({ length: ALERT_REGISTRY_LIMIT }, (_, i) => ({
    id: fill(L.id, 0xd800 + i), kind: "indicator", sourceRef: fill(L.sourceRef), symbol: fill(L.symbol),
    timeframe: fill(L.timeframe), title: fill(L.title), message: fill(L.message), enabled: false,
    frequency: "every_trigger", confirmation: "immediate", expiresAt: max, createdAt: max, updatedAt: max,
  }));
  return normalizeAlertRegistry({ version: 1, alerts });
}

test("exports stable constants and a frozen error table", () => {
  assert.equal(ALERT_REGISTRY_STORAGE_SCHEMA, "northstar.alert-registry");
  assert.equal(ALERT_REGISTRY_STORAGE_VERSION, 1);
  assert.equal(KEY, "northstar.alertRegistry.v1");
  assert.equal(STAGED, "northstar.alertRegistry.v1.staged");
  assert.ok(Number.isSafeInteger(MAX) && MAX > 0);
  assert.ok(Object.isFrozen(E));
  for (const [name, code] of Object.entries(E)) assert.equal(name, code);
  assert.ok(Object.isFrozen(loadAlertRegistry) && Object.isFrozen(saveAlertRegistry));
});

test("empty storage loads a fresh default registry at revision 0", () => {
  const storage = new MemoryStorage();
  const a = loadAlertRegistry(storage);
  const b = loadAlertRegistry(storage);
  assert.deepEqual({ ...a }, { registry: createAlertRegistry(), revision: 0, source: "default", warnings: [] });
  assert.notEqual(a.registry, b.registry);
  assertDeepFrozen(a);
  assert.deepEqual(storage.mutations(), []);
});

test("first save writes the exact canonical payload through the staged key", () => {
  const storage = new MemoryStorage();
  const result = saveAlertRegistry(storage, registryOf(def()));
  assert.deepEqual({ ...result }, { ok: true, revision: 1, error: null, warnings: [] });
  assertDeepFrozen(result);
  const expected = '{"schema":"northstar.alert-registry","version":1,"revision":1,"registry":{"version":1,"alerts":['
    + '{"id":"a1","kind":"script","sourceRef":"script:ma-cross#cond0","symbol":"BTCUSDT","timeframe":"1h",'
    + '"title":"均线金叉","message":"价格上穿","enabled":true,"frequency":"once_per_bar","confirmation":"bar_close",'
    + '"expiresAt":null,"createdAt":1793000000000,"updatedAt":1793000000000}]}}';
  assert.equal(storage.map.get(KEY), expected);
  assert.equal(expected, envelope(1));
  assert.equal(storage.map.has(STAGED), false);
  assert.deepEqual(storage.log, [`get ${KEY}`, `get ${STAGED}`, `set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);

  const loaded = loadAlertRegistry(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(loaded.registry, registryOf(def()));
  assertDeepFrozen(loaded);
});

test("revisions increment and repeated saves differ only in the revision", () => {
  const storage = new MemoryStorage();
  const reg = registryOf(def(), def({ id: "a2", expiresAt: T0 + 1 }));
  const payloads = [];
  for (const expected of [1, 2, 3]) {
    assert.equal(saveAlertRegistry(storage, reg).revision, expected);
    payloads.push(storage.map.get(KEY));
  }
  assert.equal(payloads[1], payloads[0].replace('"revision":1,', '"revision":2,'));
  assert.equal(payloads[2], payloads[0].replace('"revision":1,', '"revision":3,'));
  assert.equal(loadAlertRegistry(storage).revision, 3);
  // Next revision is the max valid revision across both keys.
  const mixed = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: envelope(9) });
  assert.equal(saveAlertRegistry(mixed, reg).revision, 10);
});

test("load chooses the higher valid revision; canonical wins ties", () => {
  const older = registryOf(def({ title: "旧" }));
  const newer = registryOf(def({ title: "新" }));

  const stagedNewer = new MemoryStorage({ [KEY]: envelope(3, older), [STAGED]: envelope(4, newer) });
  const stagedRaw = stagedNewer.map.get(STAGED);
  const a = loadAlertRegistry(stagedNewer);
  assert.equal(a.source, "staged");
  assert.equal(a.revision, 4);
  assert.equal(a.registry.alerts[0].title, "新");
  assert.deepEqual(codes(a), [`STAGED_RECOVERED@${STAGED}`]);
  assert.equal(stagedNewer.map.get(KEY), stagedRaw); // exact raw bytes promoted
  assert.equal(stagedNewer.map.has(STAGED), false);

  const tie = new MemoryStorage({ [KEY]: envelope(5, older), [STAGED]: envelope(5, newer) });
  const b = loadAlertRegistry(tie);
  assert.equal(b.source, "canonical");
  assert.equal(b.registry.alerts[0].title, "旧");
  assert.deepEqual(b.warnings, []);
  assert.equal(tie.map.has(STAGED), false); // stale staged removed

  const stagedOlder = new MemoryStorage({ [KEY]: envelope(7, newer), [STAGED]: envelope(2, older) });
  const c = loadAlertRegistry(stagedOlder);
  assert.equal(c.source, "canonical");
  assert.equal(c.revision, 7);
  assert.deepEqual(stagedOlder.mutations(), [`remove ${STAGED}`]);

  const onlyStaged = new MemoryStorage({ [STAGED]: envelope(1, newer) });
  assert.equal(loadAlertRegistry(onlyStaged).source, "staged");
  assert.deepEqual([...onlyStaged.map.keys()], [KEY]);
});

test("interrupted canonical write is recovered on the next load", () => {
  const map = new Map();
  const first = new MemoryStorage();
  first.map = map;
  saveAlertRegistry(first, registryOf(def({ title: "第一版" })));
  const r1 = map.get(KEY);

  const failing = new MemoryStorage({}, { set: (key) => key === KEY });
  failing.map = map;
  const result = saveAlertRegistry(failing, registryOf(def({ title: "第二版" })));
  assert.equal(result.ok, false);
  assert.equal(result.revision, null);
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assertDeepFrozen(result);
  assert.equal(map.get(KEY), r1); // canonical untouched
  assert.ok(map.get(STAGED).includes('"revision":2,')); // staged left for recovery
  assert.deepEqual(failing.mutations(), [`set ${STAGED}`, `set ${KEY}`]);

  const recovering = new MemoryStorage();
  recovering.map = map;
  const loaded = loadAlertRegistry(recovering);
  assert.equal(loaded.source, "staged");
  assert.equal(loaded.revision, 2);
  assert.equal(loaded.registry.alerts[0].title, "第二版");
  assert.ok(map.get(KEY).includes('"revision":2,'));
  assert.equal(map.has(STAGED), false);
  assert.equal(saveAlertRegistry(recovering, loaded.registry).revision, 3);
});

test("staged write failure never touches canonical or an existing staged copy", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(1), [STAGED]: envelope(2) }, { set: (key) => key === STAGED });
  const before = storage.snapshot();
  const result = saveAlertRegistry(storage, registryOf(def({ title: "x" })));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.STAGED_WRITE_FAILED);
  assert.equal(storage.snapshot(), before);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`]);
});

test("cleanup failures are warnings only", () => {
  const storage = new MemoryStorage({}, { remove: () => true });
  const saved = saveAlertRegistry(storage, registryOf(def()));
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 1);
  assert.deepEqual(codes(saved), [`CLEANUP_FAILED@${STAGED}`]);
  assert.equal(storage.map.get(STAGED), storage.map.get(KEY));

  // Tie with the leftover staged copy: canonical wins and cleanup is retried.
  const loaded = loadAlertRegistry(storage);
  assert.equal(loaded.source, "canonical");
  assert.deepEqual(codes(loaded), [`CLEANUP_FAILED@${STAGED}`]);

  // Promotion succeeds but staged removal fails.
  const promote = new MemoryStorage({ [STAGED]: envelope(2) }, { remove: () => true });
  const recovered = loadAlertRegistry(promote);
  assert.equal(recovered.source, "staged");
  assert.deepEqual(codes(recovered), [`STAGED_RECOVERED@${STAGED}`, `CLEANUP_FAILED@${STAGED}`]);
  assert.equal(promote.map.get(KEY), promote.map.get(STAGED));

  // Promotion write fails: data is still returned and staged is kept.
  const quota = new MemoryStorage({ [KEY]: envelope(1), [STAGED]: envelope(2) }, { set: () => true });
  const kept = loadAlertRegistry(quota);
  assert.equal(kept.source, "staged");
  assert.equal(kept.revision, 2);
  assert.deepEqual(codes(kept), [`STAGED_RECOVERED@${STAGED}`, `PROMOTE_FAILED@${KEY}`]);
  assert.deepEqual(quota.mutations(), [`set ${KEY}`]);
  assert.equal(quota.map.get(KEY), envelope(1));
});

const CORRUPT = [
  ["{not json", E.MALFORMED_JSON],
  ["", E.MALFORMED_JSON],
  ["null", E.INVALID_ENVELOPE],
  ["[]", E.INVALID_ENVELOPE],
  ['"text"', E.INVALID_ENVELOPE],
  [JSON.stringify({ version: 1, revision: 1, registry: createAlertRegistry() }), E.INVALID_ENVELOPE],
  [envelope(1, undefined, { schema: "northstar.workspace" }), E.UNKNOWN_SCHEMA],
  [envelope(1, undefined, { version: 2 }), E.UNSUPPORTED_VERSION],
  [envelope(1, undefined, { version: 0 }), E.UNSUPPORTED_VERSION],
  [envelope(1, undefined, { version: "1" }), E.INVALID_ENVELOPE],
  [envelope(1, undefined, { writtenAt: "2026-01-01" }), E.INVALID_ENVELOPE],
  [JSON.stringify({ schema: ALERT_REGISTRY_STORAGE_SCHEMA, version: 1, revision: 1 }), E.INVALID_ENVELOPE],
  [`{"__proto__":{},"schema":"${ALERT_REGISTRY_STORAGE_SCHEMA}","version":1,"revision":1,"registry":{"version":1,"alerts":[]}}`, E.INVALID_ENVELOPE],
  [envelope(0), E.INVALID_REVISION],
  [envelope(-1), E.INVALID_REVISION],
  [envelope(1.5), E.INVALID_REVISION],
  [envelope("1"), E.INVALID_REVISION],
  [envelope(null), E.INVALID_REVISION],
  [envelope(1, undefined, { revision: 2 ** 53 }), E.INVALID_REVISION],
  [envelope(1, { version: 2, alerts: [] }), E.INVALID_REGISTRY],
  [envelope(1, { version: 1, alerts: [def(), def()] }), E.INVALID_REGISTRY],
  [envelope(1, { version: 1, alerts: [{ ...def(), extra: 1 }] }), E.INVALID_REGISTRY],
  [envelope(1, { version: 1, alerts: [def({ kind: "alarm" })] }), E.INVALID_REGISTRY],
  [envelope(1, { version: 1, alerts: [], extra: true }), E.INVALID_REGISTRY],
  [envelope(1, null), E.INVALID_REGISTRY],
];

test("a corrupt copy never discards a valid sibling", () => {
  for (const [raw, code] of CORRUPT) {
    const badCanonical = new MemoryStorage({ [KEY]: raw, [STAGED]: envelope(3) });
    const a = loadAlertRegistry(badCanonical);
    assert.equal(a.source, "staged", raw);
    assert.equal(a.revision, 3);
    assert.deepEqual(codes(a), [`${code}@${KEY}`, `STAGED_RECOVERED@${STAGED}`], raw);
    assert.equal(badCanonical.map.get(KEY), envelope(3)); // promotion replaced the corrupt copy
    assert.equal(badCanonical.map.has(STAGED), false);

    const badStaged = new MemoryStorage({ [KEY]: envelope(2), [STAGED]: raw });
    const b = loadAlertRegistry(badStaged);
    assert.equal(b.source, "canonical", raw);
    assert.equal(b.revision, 2);
    assert.deepEqual(codes(b), [`${code}@${STAGED}`], raw);
    assert.deepEqual(badStaged.mutations(), []); // corrupt staged left for the next save to overwrite
  }
});

test("both copies corrupt falls back to defaults with precise warnings and no writes", () => {
  const storage = new MemoryStorage({ [KEY]: "{", [STAGED]: envelope(1, undefined, { version: 9 }) });
  const before = storage.snapshot();
  const result = loadAlertRegistry(storage);
  assert.deepEqual(result.registry, createAlertRegistry());
  assert.equal(result.revision, 0);
  assert.equal(result.source, "default");
  assert.deepEqual(codes(result), [`MALFORMED_JSON@${KEY}`, `UNSUPPORTED_VERSION@${STAGED}`]);
  for (const warning of result.warnings) {
    assert.deepEqual(Object.keys(warning), ["code", "key", "message"]);
    assert.ok(warning.message.length > 0 && warning.message.length < 200);
  }
  assertDeepFrozen(result);
  assert.equal(storage.snapshot(), before);

  // A later save ignores both corrupt copies with warnings and starts at revision 1.
  const saved = saveAlertRegistry(storage, registryOf(def()));
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 1);
  assert.deepEqual(codes(saved), [`MALFORMED_JSON@${KEY}`, `UNSUPPORTED_VERSION@${STAGED}`]);
  assert.equal(loadAlertRegistry(storage).source, "canonical");
});

test("oversized strings are rejected before JSON.parse", () => {
  const huge = "x".repeat(MAX + 1);
  const storage = new MemoryStorage({ [KEY]: huge });
  const original = JSON.parse;
  let calls = 0;
  JSON.parse = (...args) => { calls += 1; return original(...args); };
  let result;
  try { result = loadAlertRegistry(storage); } finally { JSON.parse = original; }
  assert.equal(calls, 0);
  assert.equal(result.source, "default");
  assert.deepEqual(codes(result), [`PAYLOAD_TOO_LARGE@${KEY}`]);

  const sibling = loadAlertRegistry(new MemoryStorage({ [KEY]: envelope(1), [STAGED]: huge }));
  assert.equal(sibling.source, "canonical");
  assert.deepEqual(codes(sibling), [`PAYLOAD_TOO_LARGE@${STAGED}`]);
});

test("a full 500-alert worst-case registry fits the documented bound and round-trips", () => {
  const registry = worstCaseRegistry();
  const storage = new MemoryStorage();
  const saved = saveAlertRegistry(storage, registry);
  assert.equal(saved.ok, true, saved.error?.message);
  const payload = storage.map.get(KEY);
  assert.ok(payload.length > 4_900_000, `worst case should be near 5M chars, got ${payload.length}`);
  assert.ok(payload.length <= MAX);
  assert.equal(payload, JSON.stringify({ schema: ALERT_REGISTRY_STORAGE_SCHEMA, version: 1, revision: 1, registry }));
  const loaded = loadAlertRegistry(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.registry.alerts.length, ALERT_REGISTRY_LIMIT);
  assert.deepEqual(loaded.registry, registry);
});

test("save rejects invalid registries without writing anything", () => {
  let touched = false;
  const getter = def();
  Object.defineProperty(getter, "title", { get() { touched = true; return "x"; }, enumerable: true });
  const hostileProxy = new Proxy({}, { getPrototypeOf() { throw new Proxy({}, {}); } });
  const full = { version: 1, alerts: Array.from({ length: ALERT_REGISTRY_LIMIT + 1 }, (_, i) => def({ id: `a${i}` })) };
  const bad = [
    undefined, null, 1, "registry", [], { version: 1 }, { version: 2, alerts: [] },
    { version: 1, alerts: [def(), def()] }, { version: 1, alerts: [getter] }, { version: 1, alerts: [], [Symbol("s")]: 1 },
    JSON.parse('{"__proto__":{"version":1},"version":1,"alerts":[]}'), hostileProxy, full,
  ];
  for (const registry of bad) {
    const storage = new MemoryStorage({ [KEY]: envelope(1) });
    const result = saveAlertRegistry(storage, registry);
    assert.equal(result.ok, false);
    assert.equal(result.revision, null);
    assert.equal(result.error.code, E.INVALID_REGISTRY);
    assert.match(result.error.message, /^registry 无效/);
    assertDeepFrozen(result);
    assert.deepEqual(storage.log, []);
  }
  assert.equal(touched, false);
});

test("revision overflow and unreadable copies refuse to write", () => {
  const top = new MemoryStorage({ [STAGED]: envelope(Number.MAX_SAFE_INTEGER) });
  assert.equal(loadAlertRegistry(new MemoryStorage({ [KEY]: envelope(Number.MAX_SAFE_INTEGER) })).revision, Number.MAX_SAFE_INTEGER);
  const overflow = saveAlertRegistry(top, registryOf(def()));
  assert.equal(overflow.error.code, E.REVISION_OVERFLOW);
  assert.deepEqual(top.mutations(), []);
  assert.equal(saveAlertRegistry(new MemoryStorage({ [KEY]: envelope(Number.MAX_SAFE_INTEGER - 1) }), registryOf(def())).revision, Number.MAX_SAFE_INTEGER);

  for (const failing of [KEY, STAGED]) {
    const storage = new MemoryStorage({ [KEY]: envelope(1) }, { get: (key) => key === failing });
    const result = saveAlertRegistry(storage, registryOf(def()));
    assert.equal(result.error.code, E.READ_FAILED);
    assert.deepEqual(codes(result), [`READ_FAILED@${failing}`]);
    assert.deepEqual(storage.mutations(), []);
  }
});

test("read failures isolate the sibling; unreadable canonical blocks promotion", () => {
  const stagedFails = new MemoryStorage({ [KEY]: envelope(1), [STAGED]: envelope(2) }, { get: (key) => key === STAGED });
  const a = loadAlertRegistry(stagedFails);
  assert.equal(a.source, "canonical");
  assert.deepEqual(codes(a), [`READ_FAILED@${STAGED}`]);
  assert.deepEqual(stagedFails.mutations(), []);

  const canonicalFails = new MemoryStorage({ [KEY]: envelope(9), [STAGED]: envelope(2) }, { get: (key) => key === KEY });
  const b = loadAlertRegistry(canonicalFails);
  assert.equal(b.source, "staged");
  assert.deepEqual(codes(b), [`READ_FAILED@${KEY}`, `STAGED_RECOVERED@${STAGED}`, `PROMOTE_FAILED@${KEY}`]);
  assert.deepEqual(canonicalFails.mutations(), []);

  const both = loadAlertRegistry(new MemoryStorage({}, { get: () => true }));
  assert.equal(both.source, "default");
  assert.deepEqual(codes(both), [`READ_FAILED@${KEY}`, `READ_FAILED@${STAGED}`]);
});

test("hostile storage objects, accessors and proxies never escape exceptions", () => {
  for (const storage of [undefined, null, 0, "storage", Symbol("s"), {}, { getItem: 1, setItem: 1, removeItem: 1 }]) {
    const loaded = loadAlertRegistry(storage);
    assert.equal(loaded.source, "default");
    assert.deepEqual(codes(loaded), ["STORAGE_UNAVAILABLE@null"]);
    assert.equal(saveAlertRegistry(storage, registryOf(def())).error.code, E.STORAGE_UNAVAILABLE);
  }

  // Accessor methods (own or inherited) are rejected without being invoked.
  let touched = 0;
  const accessorProto = { get getItem() { touched += 1; return () => null; }, setItem() {}, removeItem() {} };
  const own = new MemoryStorage();
  Object.defineProperty(own, "setItem", { get() { touched += 1; return () => {}; } });
  assert.equal(loadAlertRegistry(Object.create(accessorProto)).source, "default");
  assert.equal(saveAlertRegistry(Object.create(accessorProto), registryOf(def())).error.code, E.STORAGE_UNAVAILABLE);
  assert.equal(saveAlertRegistry(own, registryOf(def())).error.code, E.STORAGE_UNAVAILABLE);
  assert.deepEqual(own.log, []);
  assert.equal(touched, 0);

  // Non-string reads are not coerced.
  let coerced = false;
  const weird = { toString() { coerced = true; return envelope(1); } };
  for (const value of [weird, 42, true, [envelope(1)], new String(envelope(1))]) {
    const storage = { getItem: (key) => (key === KEY ? value : null), setItem() {}, removeItem() {} };
    const loaded = loadAlertRegistry(storage);
    assert.equal(loaded.source, "default");
    assert.deepEqual(codes(loaded), [`NON_STRING_VALUE@${KEY}`]);
    assert.equal(saveAlertRegistry(storage, registryOf(def())).revision, 1);
  }
  assert.equal(coerced, false);

  // Proxies whose traps throw, revoked proxies and hostile thrown values.
  const thrower = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("trap"); }, getPrototypeOf() { throw new Error("trap"); } });
  const { proxy: revoked, revoke } = Proxy.revocable(new MemoryStorage(), {});
  revoke();
  const hostileError = new Proxy({}, { get() { throw new Error("message getter"); }, getPrototypeOf() { throw new Error("proto"); } });
  const throwsHostile = { getItem() { throw hostileError; }, setItem() { throw hostileError; }, removeItem() { throw hostileError; } };
  for (const storage of [thrower, revoked, throwsHostile]) {
    assert.doesNotThrow(() => loadAlertRegistry(storage));
    assert.doesNotThrow(() => saveAlertRegistry(storage, registryOf(def())));
    assert.equal(loadAlertRegistry(storage).source, "default");
    assert.equal(saveAlertRegistry(storage, registryOf(def())).ok, false);
  }
  assert.equal(saveAlertRegistry(throwsHostile, registryOf(def())).error.code, E.READ_FAILED);

  // A transparent proxy over a real-style storage works normally.
  const target = new MemoryStorage();
  const transparent = new Proxy(target, {});
  assert.equal(saveAlertRegistry(transparent, registryOf(def())).ok, true);
  assert.equal(loadAlertRegistry(transparent).source, "canonical");
});

test("missing optional methods degrade load gracefully; save requires all three", () => {
  const readOnly = { data: { [STAGED]: envelope(3) }, getItem(key) { return this.data[key] ?? null; } };
  const loaded = loadAlertRegistry(readOnly);
  assert.equal(loaded.source, "staged");
  assert.equal(loaded.revision, 3);
  assert.deepEqual(codes(loaded), [`STAGED_RECOVERED@${STAGED}`, `PROMOTE_FAILED@${KEY}`]);

  const noRemove = { data: { [KEY]: envelope(1), [STAGED]: envelope(1) }, getItem(key) { return this.data[key] ?? null; }, setItem() {} };
  assert.deepEqual(codes(loadAlertRegistry(noRemove)), [`CLEANUP_FAILED@${STAGED}`]);

  let writes = 0;
  const partial = { getItem: () => null, setItem: () => { writes += 1; } };
  assert.equal(saveAlertRegistry(partial, registryOf(def())).error.code, E.STORAGE_UNAVAILABLE);
  assert.equal(writes, 0);
});

test("results are deeply frozen and detached; inputs are never mutated", () => {
  const input = { version: 1, alerts: [def(), def({ id: "a2" })] };
  const snapshot = JSON.stringify(input);
  const storage = new MemoryStorage();
  const saved = saveAlertRegistry(storage, input);
  assert.equal(saved.ok, true);
  assert.equal(JSON.stringify(input), snapshot);
  for (const value of [input, input.alerts, ...input.alerts]) assert.ok(!Object.isFrozen(value));

  const a = loadAlertRegistry(storage);
  const b = loadAlertRegistry(storage);
  assertDeepFrozen(a);
  assert.deepEqual(a.registry, b.registry);
  assert.notEqual(a.registry, b.registry);
  assert.notEqual(a.registry.alerts[0], b.registry.alerts[0]);
  assert.notEqual(a.registry.alerts[0], input.alerts[0]);
  assert.notEqual(a.warnings, b.warnings);
  assert.throws(() => { "use strict"; a.registry.alerts[0].title = "x"; }, TypeError);

  const failed = saveAlertRegistry(new MemoryStorage(), null);
  assertDeepFrozen(failed);
  assert.deepEqual(Object.keys(failed), ["ok", "revision", "error", "warnings"]);
  assert.deepEqual(Object.keys(failed.error), ["code", "message"]);
});

test("deterministic JSON refresh round-trip", () => {
  const replay = () => {
    const storage = new MemoryStorage();
    saveAlertRegistry(storage, registryOf(def({ id: "a", message: "第一行\n\t\"引号\"\\" }), def({ id: "b", kind: "price", enabled: false, expiresAt: 0 })));
    return storage;
  };
  const first = replay();
  const second = replay();
  assert.equal(first.map.get(KEY), second.map.get(KEY));

  // Simulated page refresh: only the stored strings survive.
  const refreshed = new MemoryStorage(Object.fromEntries(first.map));
  const loaded = loadAlertRegistry(refreshed);
  assert.equal(loaded.source, "canonical");
  assert.deepEqual(JSON.parse(JSON.stringify(loaded.registry)), JSON.parse(first.map.get(KEY)).registry);
  const resaved = saveAlertRegistry(refreshed, loaded.registry);
  assert.equal(resaved.revision, 2);
  assert.equal(refreshed.map.get(KEY), first.map.get(KEY).replace('"revision":1,', '"revision":2,'));
  // Prototype toJSON pollution cannot change the bytes.
  Object.prototype.toJSON = () => "polluted";
  try {
    const polluted = new MemoryStorage(Object.fromEntries(first.map));
    saveAlertRegistry(polluted, loaded.registry);
    assert.equal(polluted.map.get(KEY), refreshed.map.get(KEY));
  } finally {
    delete Object.prototype.toJSON;
  }
});

test("source hygiene: no ambient globals and whitespace-clean files", () => {
  const files = [
    new URL("../../src/scripts/alert-registry-storage.js", import.meta.url),
    new URL("./alert-registry-storage.test.js", import.meta.url),
  ];
  const source = readFileSync(files[0], "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const banned of ["localStorage", "Date", "Math.random", "console", "fetch", "document", "window", "globalThis", "crypto", "setTimeout"]) {
    assert.ok(!code.includes(banned), `module must not reference ${banned}`);
  }
  for (const file of files) {
    // CRLF checkouts (core.autocrlf) are tolerated, matching `git diff --check`.
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    assert.ok(!text.includes("\r"), `${file} has a stray carriage return`);
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${file} must end with exactly one newline`);
    text.split("\n").forEach((line, index) => {
      assert.ok(!/[ \t]$/.test(line), `${file}:${index + 1} has trailing whitespace`);
      assert.ok(!line.includes("\t"), `${file}:${index + 1} has a tab`);
    });
  }
});
