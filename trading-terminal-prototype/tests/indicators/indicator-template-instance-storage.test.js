import test from "node:test";
import assert from "node:assert/strict";
import {
  INSTANCE_TEMPLATE_STORAGE_CORRUPT_KEY, INSTANCE_TEMPLATE_STORAGE_ERRORS, INSTANCE_TEMPLATE_STORAGE_KEY,
  INSTANCE_TEMPLATE_STORAGE_MAX_CHARS, INSTANCE_TEMPLATE_STORAGE_SCHEMA, INSTANCE_TEMPLATE_STORAGE_STAGED_KEY,
  loadInstanceTemplates, saveInstanceTemplates,
} from "../../src/indicators/indicator-template-instance-storage.js";
import { createInstanceTemplateLibrary } from "../../src/indicators/indicator-template-instances.js";
import { INDICATOR_TEMPLATE_LIMITS, createIndicatorTemplateLibrary } from "../../src/indicators/indicator-templates.js";
import {
  INDICATOR_TEMPLATE_STORAGE_KEY, INDICATOR_TEMPLATE_STORAGE_SCHEMA, INDICATOR_TEMPLATE_STORAGE_STAGED_KEY,
} from "../../src/indicators/indicator-template-storage.js";

const E = INSTANCE_TEMPLATE_STORAGE_ERRORS;
const KEY = INSTANCE_TEMPLATE_STORAGE_KEY;
const STAGED = INSTANCE_TEMPLATE_STORAGE_STAGED_KEY;
const CORRUPT = INSTANCE_TEMPLATE_STORAGE_CORRUPT_KEY;
const V1_KEY = INDICATOR_TEMPLATE_STORAGE_KEY;
const V1_STAGED = INDICATOR_TEMPLATE_STORAGE_STAGED_KEY;

const template = (id, indicators = [
  { definitionId: "MA", name: "MA 快", settings: { period: 10, pane: "main" } },
  { definitionId: "MA", name: "MA 慢", settings: { period: 50, pane: "sub", subPane: "pane-x" } },
]) => ({ id, name: `${id} name`, createdAt: 1, updatedAt: 2, indicators });
const libraryOf = (...ids) => createInstanceTemplateLibrary(ids.map((id) => template(id)));
const idsOf = (library) => library.templates.map((item) => item.id);
const envelope = (revision, library = libraryOf("A"), extra = {}) => JSON.stringify({ schema: INSTANCE_TEMPLATE_STORAGE_SCHEMA, version: 2, revision, library, ...extra });
const v1Template = (id) => ({ id, name: `${id} v1`, createdAt: 1, updatedAt: 1, indicators: [{ definitionId: "MA20", settings: { period: 20 } }, { definitionId: "RSI", settings: { period: 14 } }] });
const v1Envelope = (revision, ...ids) => JSON.stringify({ schema: INDICATOR_TEMPLATE_STORAGE_SCHEMA, version: 1, revision, library: createIndicatorTemplateLibrary(ids.map(v1Template)) });
const warningCodes = (result) => result.warnings.map((item) => item.code);

class MemoryStorage {
  constructor(entries = {}, faults = {}) {
    this.map = new Map(Object.entries(entries));
    this.log = [];
    this.faults = faults;
  }
  getItem(key) {
    this.log.push(`get ${key}`);
    if (this.faults.get?.(key)) throw new Error("read failed");
    const value = this.map.has(key) ? this.map.get(key) : null;
    return this.faults.corruptRead?.(key, value) ?? value;
  }
  setItem(key, value) {
    this.log.push(`set ${key}`);
    if (this.faults.set?.(key, value)) throw new Error("quota");
    this.map.set(key, String(value));
  }
  removeItem(key) {
    this.log.push(`remove ${key}`);
    if (this.faults.remove?.(key)) throw new Error("remove failed");
    this.map.delete(key);
  }
  snapshot() { return JSON.stringify([...this.map.entries()]); }
  mutations() { return this.log.filter((item) => !item.startsWith("get ")); }
}

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
}

test("keys are independent of v1 and an empty storage loads an empty v2 library without writing", () => {
  assert.equal(KEY, "northstar.indicatorTemplates.v2");
  assert.equal(STAGED, "northstar.indicatorTemplates.v2.staged");
  assert.equal(CORRUPT, "northstar.indicatorTemplates.v2.corrupt");
  assert.equal(new Set([KEY, STAGED, CORRUPT, V1_KEY, V1_STAGED]).size, 5);
  const storage = new MemoryStorage();
  const result = loadInstanceTemplates(storage);
  assert.equal(result.source, "empty");
  assert.equal(result.revision, 0);
  assert.deepEqual(result.library, { version: 2, templates: [] });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(storage.mutations(), []);
  assertDeepFrozen(result);
});

test("save writes staged, verifies, writes primary, then clears staged; roundtrip keeps repeated definitions", () => {
  const storage = new MemoryStorage();
  const result = saveInstanceTemplates(storage, libraryOf("A", "B"));
  assert.equal(result.ok, true);
  assert.equal(result.revision, 1);
  assert.equal(result.error, null);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assert.deepEqual(storage.log.filter((item) => item.startsWith("get ")).slice(-2), [`get ${STAGED}`, `get ${KEY}`]);
  assert.equal(storage.map.has(V1_KEY), false);
  assertDeepFrozen(result);
  const loaded = loadInstanceTemplates(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.library, result.library);
  assert.deepEqual(loaded.library.templates[0].indicators.map((item) => [item.definitionId, item.settings.period]), [["MA", 10], ["MA", 50]]);
  assert.equal(saveInstanceTemplates(storage, loaded.library).revision, 2);
});

test("serialization is canonical and carries no runtime warnings or instance ids", () => {
  const first = new MemoryStorage();
  const second = new MemoryStorage();
  saveInstanceTemplates(first, { version: 2, templates: [template("A", [{ definitionId: "X", name: "x", settings: { b: 1, a: 2 } }])] });
  saveInstanceTemplates(second, { templates: [template("A", [{ settings: { a: 2, b: 1 }, name: "x", definitionId: "X" }])], version: 2 });
  assert.equal(first.map.get(KEY), second.map.get(KEY));
  assert.equal(first.map.get(KEY), '{"schema":"northstar.indicatorTemplateInstances","version":2,"revision":1,"library":{"version":2,"templates":[{"id":"A","name":"A name","createdAt":1,"updatedAt":2,"indicators":[{"definitionId":"X","name":"x","settings":{"a":2,"b":1}}]}]}}');
});

test("revision increments from the highest valid copy; overflow is refused untouched", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: envelope(9, libraryOf("B")) });
  assert.equal(saveInstanceTemplates(storage, libraryOf("C")).revision, 10);
  assert.equal(loadInstanceTemplates(storage).revision, 10);
  const full = new MemoryStorage({ [KEY]: envelope(Number.MAX_SAFE_INTEGER) });
  const before = full.snapshot();
  assert.equal(saveInstanceTemplates(full, libraryOf("A")).error.code, E.REVISION_OVERFLOW);
  assert.equal(full.snapshot(), before);
});

test("staged write failure leaves primary and staged unchanged", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(3), [STAGED]: envelope(2, libraryOf("S")) }, { set: (key) => key === STAGED });
  const before = storage.snapshot();
  const result = saveInstanceTemplates(storage, libraryOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.STAGED_WRITE_FAILED);
  assert.equal(result.library, null);
  assert.equal(result.revision, null);
  assert.equal(storage.snapshot(), before);
  assert.equal(storage.mutations().includes(`set ${KEY}`), false);
});

test("staged read-back mismatch is detected before primary is touched", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(3) }, { corruptRead: (key, value) => (key === STAGED && value !== null ? value.slice(0, -5) : undefined) });
  const before = storage.snapshot();
  const result = saveInstanceTemplates(storage, libraryOf("Z"));
  assert.equal(result.error.code, E.STAGED_VERIFY_FAILED);
  assert.equal(storage.snapshot(), before);
  assert.equal(storage.mutations().includes(`set ${KEY}`), false);
});

test("primary write failure rolls staged back and keeps the old primary", () => {
  const absent = new MemoryStorage({ [KEY]: envelope(3) }, { set: (key) => key === KEY });
  const before = absent.snapshot();
  assert.equal(saveInstanceTemplates(absent, libraryOf("Z")).error.code, E.CANONICAL_WRITE_FAILED);
  assert.equal(absent.snapshot(), before);
  absent.faults = {};
  assert.deepEqual(idsOf(loadInstanceTemplates(absent).library), ["A"]);
  for (const prior of [envelope(5, libraryOf("S")), "{corrupt staged"]) {
    const present = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: prior }, { set: (key) => key === KEY });
    const snapshot = present.snapshot();
    assert.equal(saveInstanceTemplates(present, libraryOf("Z")).error.code, E.CANONICAL_WRITE_FAILED);
    assert.equal(present.snapshot(), snapshot);
  }
});

test("primary read-back mismatch restores the previous primary", () => {
  const old = envelope(3);
  const storage = new MemoryStorage({ [KEY]: old }, { corruptRead: (key, value) => (key === KEY && value !== old ? "tampered" : undefined) });
  const result = saveInstanceTemplates(storage, libraryOf("Z"));
  assert.equal(result.error.code, E.CANONICAL_VERIFY_FAILED);
  assert.equal(storage.map.get(KEY), old);
  assert.equal(storage.map.has(STAGED), false);
});

test("rollback failure is reported explicitly", () => {
  const storage = new MemoryStorage({}, { set: (key) => key === KEY, remove: (key) => key === STAGED });
  const result = saveInstanceTemplates(storage, libraryOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assert.match(result.error.message, /刷新/);
  assert.deepEqual(warningCodes(result), [E.ROLLBACK_FAILED]);
});

test("staged cleanup failure after a committed save is a warning", () => {
  const storage = new MemoryStorage({}, { remove: (key) => key === STAGED });
  const result = saveInstanceTemplates(storage, libraryOf("A"));
  assert.equal(result.ok, true);
  assert.deepEqual(warningCodes(result), [E.CLEANUP_FAILED]);
  assert.equal(loadInstanceTemplates(storage).source, "canonical");
});

test("load is read-only: staged recovery, stale staged and corrupt primary never mutate storage", () => {
  const stagedRaw = envelope(6, libraryOf("NEW"));
  const recovering = new MemoryStorage({ [KEY]: "{not json", [STAGED]: stagedRaw });
  const before = recovering.snapshot();
  const recovered = loadInstanceTemplates(recovering);
  assert.equal(recovered.source, "staged");
  assert.equal(recovered.revision, 6);
  assert.deepEqual(idsOf(recovered.library), ["NEW"]);
  assert.deepEqual(warningCodes(recovered), [E.MALFORMED_JSON, E.STAGED_RECOVERED]);
  assert.equal(recovering.snapshot(), before);
  assert.deepEqual(recovering.mutations(), []);

  const interrupted = new MemoryStorage({ [KEY]: envelope(5, libraryOf("OLD")), [STAGED]: stagedRaw });
  const newer = loadInstanceTemplates(interrupted);
  assert.equal(newer.source, "staged");
  assert.deepEqual(interrupted.mutations(), []);

  for (const stagedRevision of [4, 5]) {
    const storage = new MemoryStorage({ [KEY]: envelope(5, libraryOf("CANON")), [STAGED]: envelope(stagedRevision, libraryOf("STAGE")) });
    const result = loadInstanceTemplates(storage);
    assert.equal(result.source, "canonical");
    assert.deepEqual(idsOf(result.library), ["CANON"]);
    assert.deepEqual(storage.mutations(), []);
  }

  const corruptStaged = new MemoryStorage({ [KEY]: envelope(3, libraryOf("A")), [STAGED]: "{bad" });
  assert.equal(loadInstanceTemplates(corruptStaged).source, "canonical");
  assert.deepEqual(corruptStaged.mutations(), []);
});

test("save backs up a corrupt primary before overwriting it", () => {
  const storage = new MemoryStorage({ [KEY]: "{corrupt" });
  const result = saveInstanceTemplates(storage, libraryOf("A"));
  assert.equal(result.ok, true);
  assert.equal(storage.map.get(CORRUPT), "{corrupt");
  assert.deepEqual(warningCodes(result), [E.MALFORMED_JSON, E.CORRUPT_BACKED_UP]);
  const failing = new MemoryStorage({ [KEY]: "{corrupt" }, { set: (key) => key === CORRUPT });
  const saved = saveInstanceTemplates(failing, libraryOf("A"));
  assert.equal(saved.ok, true);
  assert.deepEqual(warningCodes(saved), [E.MALFORMED_JSON, E.BACKUP_FAILED]);
});

test("v1 fallback migrates in memory without ids and without writing or deleting", () => {
  const storage = new MemoryStorage({ [V1_KEY]: v1Envelope(3, "a", "b") });
  const before = storage.snapshot();
  const result = loadInstanceTemplates(storage);
  assert.equal(result.source, "v1");
  assert.equal(result.revision, 0);
  assert.equal(result.library.version, 2);
  assert.deepEqual(idsOf(result.library), ["a", "b"]);
  assert.deepEqual(result.library.templates[0].indicators.map((item) => [item.definitionId, item.name]), [["MA20", "MA20"], ["RSI", "RSI"]]);
  assert.deepEqual(warningCodes(result), [E.V1_MIGRATED]);
  assert.equal(JSON.stringify(result.library).includes("legacy:"), false);
  assert.equal(storage.snapshot(), before);
  assert.deepEqual(storage.mutations(), []);
  assertDeepFrozen(result);
  // The first v2 save starts at revision 1 and leaves the v1 keys alone.
  const saved = saveInstanceTemplates(storage, result.library);
  assert.equal(saved.revision, 1);
  assert.equal(storage.map.get(V1_KEY), v1Envelope(3, "a", "b"));
  assert.equal(loadInstanceTemplates(storage).source, "canonical");
});

test("v1 fallback prefers the newer valid v1 copy, ignores broken ones, and loses to any valid v2 copy", () => {
  const newerStaged = new MemoryStorage({ [V1_KEY]: v1Envelope(2, "old"), [V1_STAGED]: v1Envelope(3, "new") });
  assert.deepEqual(idsOf(loadInstanceTemplates(newerStaged).library), ["new"]);
  const brokenV1 = new MemoryStorage({ [V1_KEY]: "{bad" });
  const empty = loadInstanceTemplates(brokenV1);
  assert.equal(empty.source, "empty");
  assert.deepEqual(warningCodes(empty), [E.MALFORMED_JSON]);
  const both = new MemoryStorage({ [KEY]: envelope(1, libraryOf("V2")), [V1_KEY]: v1Envelope(1, "v1") });
  assert.deepEqual(idsOf(loadInstanceTemplates(both).library), ["V2"]);
  const corruptV2 = new MemoryStorage({ [KEY]: "{bad", [V1_KEY]: v1Envelope(1, "v1") });
  const fallback = loadInstanceTemplates(corruptV2);
  assert.equal(fallback.source, "v1");
  assert.deepEqual(warningCodes(fallback), [E.MALFORMED_JSON, E.V1_MIGRATED]);
  assert.deepEqual(corruptV2.mutations(), []);
});

test("each envelope defect is classified, including unknown versions and oversize", () => {
  const tooMany = { version: 2, templates: Array.from({ length: INDICATOR_TEMPLATE_LIMITS.templates + 1 }, (_, index) => template(`T${index}`)) };
  const cases = [
    [JSON.stringify([1]), E.INVALID_ENVELOPE],
    [JSON.stringify({ version: 2, revision: 1, library: libraryOf("A") }), E.INVALID_ENVELOPE],
    [envelope(1, libraryOf("A"), { schema: "other" }), E.UNKNOWN_SCHEMA],
    [envelope(1, libraryOf("A"), { version: 3 }), E.UNSUPPORTED_VERSION],
    [envelope(1, libraryOf("A"), { version: 1 }), E.UNSUPPORTED_VERSION],
    [envelope(1, libraryOf("A"), { version: "2" }), E.INVALID_ENVELOPE],
    [envelope(1, libraryOf("A"), { extra: true }), E.INVALID_ENVELOPE],
    [envelope(0), E.INVALID_REVISION],
    [envelope(1.5), E.INVALID_REVISION],
    [envelope(1, { version: 3, templates: [] }), E.UNSUPPORTED_VERSION],
    [envelope(1, { version: 1, templates: [] }), E.UNSUPPORTED_VERSION],
    [envelope(1, tooMany), E.INVALID_LIBRARY],
    [envelope(1, { version: 2, templates: [template("A"), template("A")] }), E.INVALID_LIBRARY],
    [envelope(1, { version: 2, templates: [template("A", [{ id: "inst", definitionId: "MA", name: "m", settings: {} }])] }), E.INVALID_LIBRARY],
    [envelope(1).replace('"period":10', '"__proto__":{"polluted":1}'), E.INVALID_LIBRARY],
    ["x".repeat(INSTANCE_TEMPLATE_STORAGE_MAX_CHARS + 1), E.PAYLOAD_TOO_LARGE],
  ];
  for (const [raw, code] of cases) {
    const storage = new MemoryStorage({ [KEY]: raw });
    const result = loadInstanceTemplates(storage);
    assert.equal(result.source, "empty", code);
    assert.equal(result.warnings[0].code, code, raw.slice(0, 80));
    assert.deepEqual(storage.mutations(), []);
  }
  assert.equal({}.polluted, undefined);
});

test("save rejects invalid or oversized libraries without writing", () => {
  const getter = Object.defineProperty({ version: 2 }, "templates", { get() { throw new Error("getter"); }, enumerable: true });
  for (const bad of [null, { version: 1, templates: [] }, { version: 2, templates: [template("A"), template("A")] }, getter, new Proxy({ version: 2, templates: [] }, {})]) {
    const storage = new MemoryStorage({ [KEY]: envelope(1) });
    const before = storage.snapshot();
    const result = saveInstanceTemplates(storage, bad);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, E.INVALID_LIBRARY);
    assert.deepEqual(storage.mutations(), []);
    assert.equal(storage.snapshot(), before);
  }
  const quotes = '"'.repeat(4000);
  const heavy = Array.from({ length: 30 }, (_, index) => ({ definitionId: `I${index}`, name: "h", settings: { a: quotes, b: quotes, c: quotes, d: quotes } }));
  const storage = new MemoryStorage();
  const result = saveInstanceTemplates(storage, { version: 2, templates: Array.from({ length: 10 }, (_, index) => template(`H${index}`, heavy)) });
  assert.equal(result.error.code, E.PAYLOAD_TOO_LARGE);
  assert.deepEqual(storage.mutations(), []);
});

test("unreadable copies block save but load still succeeds", () => {
  const storage = new MemoryStorage({ [STAGED]: envelope(2, libraryOf("B")) }, { get: (key) => key === KEY });
  const loaded = loadInstanceTemplates(storage);
  assert.equal(loaded.source, "staged");
  assert.deepEqual(warningCodes(loaded), [E.READ_FAILED, E.STAGED_RECOVERED]);
  assert.deepEqual(storage.mutations(), []);
  for (const faulted of [KEY, STAGED]) {
    const blocked = new MemoryStorage({ [KEY]: "{corrupt" }, { get: (key) => key === faulted });
    assert.equal(saveInstanceTemplates(blocked, libraryOf("C")).error.code, E.READ_FAILED);
    assert.deepEqual(blocked.mutations(), []);
  }
});

test("unsupported or hostile storage never throws and is handled deterministically", () => {
  const throwingProxy = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("trap"); }, getPrototypeOf() { throw new Error("trap"); } });
  const accessorStorage = Object.defineProperty({ setItem() {}, removeItem() {} }, "getItem", { get() { throw new Error("getter must not run"); } });
  const throwingStorage = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  for (const storage of [undefined, null, 1, "x", {}, { getItem: 1 }, throwingProxy, accessorStorage, throwingStorage]) {
    const loaded = loadInstanceTemplates(storage);
    assert.equal(loaded.source, "empty");
    assert.deepEqual(loaded.library.templates, []);
    const saved = saveInstanceTemplates(storage, libraryOf("A"));
    assert.equal(saved.ok, false);
    assert.ok([E.STORAGE_UNAVAILABLE, E.READ_FAILED].includes(saved.error.code));
  }
  const missingWrite = { getItem: () => null };
  assert.equal(saveInstanceTemplates(missingWrite, libraryOf("A")).error.code, E.STORAGE_UNAVAILABLE);
  const hostile = { get length() { throw new Error("getter must not run"); }, toString() { throw new Error("toString must not run"); } };
  const objectValues = { getItem: () => hostile, setItem() {}, removeItem() {} };
  assert.deepEqual(warningCodes(loadInstanceTemplates(objectValues)), [E.NON_STRING_VALUE, E.NON_STRING_VALUE, E.NON_STRING_VALUE, E.NON_STRING_VALUE]);
  assert.equal(saveInstanceTemplates(objectValues, libraryOf("A")).error.code, E.STAGED_VERIFY_FAILED);
});

test("capacity limits are enforced on save and load", () => {
  const limit = INDICATOR_TEMPLATE_LIMITS.templates;
  const full = new MemoryStorage();
  assert.equal(saveInstanceTemplates(full, libraryOf(...Array.from({ length: limit }, (_, index) => `t${index}`))).ok, true);
  assert.equal(loadInstanceTemplates(full).library.templates.length, limit);
  const over = new MemoryStorage();
  assert.equal(saveInstanceTemplates(over, { version: 2, templates: Array.from({ length: limit + 1 }, (_, index) => template(`t${index}`)) }).error.code, E.INVALID_LIBRARY);
  assert.deepEqual(over.mutations(), []);
});

test("save does not mutate its input and repeated runs produce identical bytes", () => {
  const input = { version: 2, templates: [{ ...template("A"), name: "  Alpha  " }] };
  const copy = JSON.stringify(input);
  const run = () => { const storage = new MemoryStorage(); saveInstanceTemplates(storage, input); return storage.snapshot(); };
  const first = run();
  assert.equal(JSON.stringify(input), copy);
  assert.equal(run(), first);
});
