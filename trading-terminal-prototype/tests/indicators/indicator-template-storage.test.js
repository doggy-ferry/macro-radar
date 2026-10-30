import test from "node:test";
import assert from "node:assert/strict";
import {
  INDICATOR_TEMPLATE_STORAGE_CORRUPT_KEY, INDICATOR_TEMPLATE_STORAGE_ERRORS, INDICATOR_TEMPLATE_STORAGE_KEY,
  INDICATOR_TEMPLATE_STORAGE_MAX_CHARS, INDICATOR_TEMPLATE_STORAGE_SCHEMA, INDICATOR_TEMPLATE_STORAGE_STAGED_KEY,
  loadIndicatorTemplates, saveIndicatorTemplates,
} from "../../src/indicators/indicator-template-storage.js";
import {
  INDICATOR_TEMPLATE_LIMITS, addIndicatorTemplate, createIndicatorTemplateLibrary, removeIndicatorTemplate,
} from "../../src/indicators/indicator-templates.js";

const E = INDICATOR_TEMPLATE_STORAGE_ERRORS;
const KEY = INDICATOR_TEMPLATE_STORAGE_KEY;
const STAGED = INDICATOR_TEMPLATE_STORAGE_STAGED_KEY;
const CORRUPT = INDICATOR_TEMPLATE_STORAGE_CORRUPT_KEY;

const template = (id, settings = { visible: true, pane: "main", period: 20 }) => ({ id, name: `${id} name`, createdAt: 1, updatedAt: 2, indicators: [{ definitionId: "MA20", settings }] });
const libraryOf = (...ids) => createIndicatorTemplateLibrary(ids.map((id) => template(id)));
const idsOf = (library) => library.templates.map((item) => item.id);
const envelope = (revision, library = libraryOf("A"), extra = {}) => JSON.stringify({ schema: INDICATOR_TEMPLATE_STORAGE_SCHEMA, version: 1, revision, library, ...extra });
const warningCodes = (result) => result.warnings.map((item) => item.code);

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

test("keys are exact and first run returns an empty library without writing", () => {
  assert.equal(KEY, "northstar.indicatorTemplates.v1");
  assert.equal(STAGED, "northstar.indicatorTemplates.v1.staged");
  assert.equal(CORRUPT, "northstar.indicatorTemplates.v1.corrupt");
  const storage = new MemoryStorage();
  const result = loadIndicatorTemplates(storage);
  assert.equal(result.source, "empty");
  assert.equal(result.revision, 0);
  assert.deepEqual(result.library, { version: 1, templates: [] });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(storage.mutations(), []);
  assertDeepFrozen(result);
});

test("save writes staged before canonical, then removes staged", () => {
  const storage = new MemoryStorage();
  const result = saveIndicatorTemplates(storage, libraryOf("A", "B"));
  assert.equal(result.ok, true);
  assert.equal(result.revision, 1);
  assert.equal(result.error, null);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assertDeepFrozen(result);
  const loaded = loadIndicatorTemplates(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.library, result.library);
});

test("serialization is canonical, deterministic and carries no runtime warnings", () => {
  const first = new MemoryStorage();
  const second = new MemoryStorage();
  saveIndicatorTemplates(first, { version: 1, templates: [template("A", { b: 1, a: 2 })] });
  saveIndicatorTemplates(second, { templates: [template("A", { a: 2, b: 1 })], version: 1 });
  assert.equal(first.map.get(KEY), second.map.get(KEY));
  assert.equal(first.map.get(KEY), '{"schema":"northstar.indicatorTemplates","version":1,"revision":1,"library":{"version":1,"templates":[{"id":"A","name":"A name","createdAt":1,"updatedAt":2,"indicators":[{"definitionId":"MA20","settings":{"a":2,"b":1}}]}]}}');
  assert.equal(first.map.get(KEY).includes("warnings"), false);
  Object.defineProperty(Object.prototype, "toJSON", { value: () => "polluted", configurable: true, writable: true });
  try {
    const polluted = new MemoryStorage();
    saveIndicatorTemplates(polluted, libraryOf("Z"));
    assert.ok(polluted.map.get(KEY).startsWith('{"schema":"northstar.indicatorTemplates"'));
  } finally {
    delete Object.prototype.toJSON;
  }
});

test("future settings round trip byte-for-byte across reloads", () => {
  const storage = new MemoryStorage();
  const settings = { visible: false, pane: "sub", subPane: "pane-x", inputs: { len: 3 }, styles: [{ color: "#fff" }], future: { a: [null, true, 1.5] } };
  saveIndicatorTemplates(storage, createIndicatorTemplateLibrary([template("A", settings)]));
  const raw = storage.map.get(KEY);
  const loaded = loadIndicatorTemplates(storage);
  assert.deepEqual(loaded.library.templates[0].indicators[0].settings, settings);
  saveIndicatorTemplates(storage, loaded.library);
  assert.equal(storage.map.get(KEY), raw.replace('"revision":1', '"revision":2'));
});

test("a valid empty library is preserved with its revision", () => {
  const storage = new MemoryStorage();
  const saved = saveIndicatorTemplates(storage, libraryOf("A"));
  const emptied = saveIndicatorTemplates(storage, removeIndicatorTemplate(saved.library, "A"));
  assert.equal(emptied.ok, true);
  const loaded = loadIndicatorTemplates(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.revision, 2);
  assert.deepEqual(loaded.library.templates, []);
});

test("revision increments monotonically from the highest valid copy", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: envelope(9, libraryOf("B")) });
  assert.equal(saveIndicatorTemplates(storage, libraryOf("C")).revision, 10);
  assert.equal(loadIndicatorTemplates(storage).revision, 10);
  assert.equal(saveIndicatorTemplates(storage, libraryOf("D")).revision, 11);
  const library = addIndicatorTemplate(loadIndicatorTemplates(storage).library, template("E"));
  assert.equal(saveIndicatorTemplates(storage, library).revision, 12);
  const full = new MemoryStorage({ [KEY]: envelope(Number.MAX_SAFE_INTEGER) });
  const before = full.snapshot();
  assert.equal(saveIndicatorTemplates(full, libraryOf("A")).error.code, E.REVISION_OVERFLOW);
  assert.equal(full.snapshot(), before);
});

test("staged write failure leaves canonical and staged unchanged", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(3), [STAGED]: envelope(2, libraryOf("S")) }, { set: (key) => key === STAGED });
  const before = storage.snapshot();
  const result = saveIndicatorTemplates(storage, libraryOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.STAGED_WRITE_FAILED);
  assert.equal(result.library, null);
  assert.equal(result.revision, null);
  assert.equal(storage.snapshot(), before);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`]);
});

test("canonical write failure rolls staged back to its prior state", () => {
  const absent = new MemoryStorage({ [KEY]: envelope(3) }, { set: (key) => key === KEY });
  const before = absent.snapshot();
  assert.equal(saveIndicatorTemplates(absent, libraryOf("Z")).error.code, E.CANONICAL_WRITE_FAILED);
  assert.deepEqual(absent.mutations(), [`set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assert.equal(absent.snapshot(), before);
  absent.faults = {};
  assert.deepEqual(idsOf(loadIndicatorTemplates(absent).library), ["A"]);
  for (const prior of [envelope(5, libraryOf("S")), "{corrupt staged"]) {
    const present = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: prior }, { set: (key) => key === KEY });
    const snapshot = present.snapshot();
    assert.equal(saveIndicatorTemplates(present, libraryOf("Z")).error.code, E.CANONICAL_WRITE_FAILED);
    assert.equal(present.snapshot(), snapshot);
  }
});

test("rollback failure is reported explicitly", () => {
  const storage = new MemoryStorage({}, { set: (key) => key === KEY, remove: (key) => key === STAGED });
  const result = saveIndicatorTemplates(storage, libraryOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assert.match(result.error.message, /刷新/);
  assert.deepEqual(warningCodes(result), [E.ROLLBACK_FAILED]);
});

test("staged cleanup failure after a committed save is a warning and heals on load", () => {
  const storage = new MemoryStorage({}, { remove: (key) => key === STAGED });
  const result = saveIndicatorTemplates(storage, libraryOf("A"));
  assert.equal(result.ok, true);
  assert.deepEqual(warningCodes(result), [E.CLEANUP_FAILED]);
  storage.faults = {};
  assert.equal(loadIndicatorTemplates(storage).source, "canonical");
  assert.equal(storage.map.has(STAGED), false);
});

test("interrupted write (staged newer than canonical) is recovered and promoted", () => {
  const stagedRaw = envelope(6, libraryOf("NEW"));
  const storage = new MemoryStorage({ [KEY]: envelope(5, libraryOf("OLD")), [STAGED]: stagedRaw });
  const result = loadIndicatorTemplates(storage);
  assert.equal(result.source, "staged");
  assert.equal(result.revision, 6);
  assert.deepEqual(idsOf(result.library), ["NEW"]);
  assert.deepEqual(warningCodes(result), [E.STAGED_RECOVERED]);
  assert.equal(storage.map.get(KEY), stagedRaw);
  assert.equal(storage.map.has(STAGED), false);
  const interrupted = new MemoryStorage({ [STAGED]: envelope(1, libraryOf("ONLY")) });
  assert.deepEqual(idsOf(loadIndicatorTemplates(interrupted).library), ["ONLY"]);
  const unpromoted = new MemoryStorage({ [STAGED]: stagedRaw }, { set: (key) => key === KEY });
  assert.deepEqual(warningCodes(loadIndicatorTemplates(unpromoted)), [E.STAGED_RECOVERED, E.PROMOTE_FAILED]);
  assert.equal(unpromoted.map.get(STAGED), stagedRaw);
});

test("stale or equal staged copies lose to canonical and are cleaned up", () => {
  for (const stagedRevision of [4, 5]) {
    const storage = new MemoryStorage({ [KEY]: envelope(5, libraryOf("CANON")), [STAGED]: envelope(stagedRevision, libraryOf("STAGE")) });
    const result = loadIndicatorTemplates(storage);
    assert.equal(result.source, "canonical");
    assert.deepEqual(idsOf(result.library), ["CANON"]);
    assert.equal(storage.map.has(STAGED), false);
  }
});

test("corrupt canonical and staged combinations", () => {
  const validStaged = new MemoryStorage({ [KEY]: "{not json", [STAGED]: envelope(2, libraryOf("B")) });
  const recovered = loadIndicatorTemplates(validStaged);
  assert.equal(recovered.source, "staged");
  assert.equal(validStaged.map.get(CORRUPT), "{not json");
  assert.deepEqual(warningCodes(recovered), [E.MALFORMED_JSON, E.CORRUPT_BACKED_UP, E.STAGED_RECOVERED]);
  assert.deepEqual(validStaged.mutations(), [`set ${CORRUPT}`, `set ${KEY}`, `remove ${STAGED}`]);

  const corruptStaged = new MemoryStorage({ [KEY]: envelope(3, libraryOf("A")), [STAGED]: "{bad" });
  const kept = loadIndicatorTemplates(corruptStaged);
  assert.equal(kept.source, "canonical");
  assert.deepEqual(warningCodes(kept), [E.MALFORMED_JSON]);
  assert.equal(corruptStaged.map.has(CORRUPT), false);

  const bothCorrupt = new MemoryStorage({ [KEY]: "{a", [STAGED]: "{b" });
  const fallback = loadIndicatorTemplates(bothCorrupt);
  assert.equal(fallback.source, "empty");
  assert.deepEqual(fallback.library.templates, []);
  assert.deepEqual(warningCodes(fallback), [E.MALFORMED_JSON, E.MALFORMED_JSON, E.CORRUPT_BACKED_UP]);
  assert.equal(bothCorrupt.map.get(CORRUPT), "{a");
  assert.equal(saveIndicatorTemplates(bothCorrupt, fallback.library).revision, 1);
  assert.equal(bothCorrupt.map.get(CORRUPT), "{a");
  assert.equal(loadIndicatorTemplates(bothCorrupt).source, "canonical");
});

test("save backs up corrupt canonical it has not seen through load", () => {
  const storage = new MemoryStorage({ [KEY]: "{corrupt" });
  const result = saveIndicatorTemplates(storage, libraryOf("A"));
  assert.equal(result.ok, true);
  assert.equal(storage.map.get(CORRUPT), "{corrupt");
  assert.deepEqual(storage.mutations(), [`set ${CORRUPT}`, `set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assert.deepEqual(warningCodes(result), [E.MALFORMED_JSON, E.CORRUPT_BACKED_UP]);
});

test("backup failure is a warning, and recovery never overwrites the only corrupt bytes", () => {
  const alone = new MemoryStorage({ [KEY]: "garbage" }, { set: (key) => key === CORRUPT });
  const result = loadIndicatorTemplates(alone);
  assert.equal(result.source, "empty");
  assert.deepEqual(warningCodes(result), [E.MALFORMED_JSON, E.BACKUP_FAILED]);
  const stagedRaw = envelope(2, libraryOf("B"));
  const paired = new MemoryStorage({ [KEY]: "garbage", [STAGED]: stagedRaw }, { set: (key) => key === CORRUPT });
  const recovered = loadIndicatorTemplates(paired);
  assert.equal(recovered.source, "staged");
  assert.deepEqual(warningCodes(recovered), [E.MALFORMED_JSON, E.BACKUP_FAILED, E.STAGED_RECOVERED, E.PROMOTE_FAILED]);
  assert.equal(paired.map.get(KEY), "garbage");
  assert.equal(paired.map.get(STAGED), stagedRaw);
});

test("each envelope defect is classified, including oversized and unsupported schema", () => {
  const tooMany = { version: 1, templates: Array.from({ length: INDICATOR_TEMPLATE_LIMITS.templates + 1 }, (_, index) => template(`T${index}`)) };
  const cases = [
    [JSON.stringify([1]), E.INVALID_ENVELOPE],
    [JSON.stringify({ version: 1, revision: 1, library: libraryOf("A") }), E.INVALID_ENVELOPE],
    [envelope(1, libraryOf("A"), { schema: "other" }), E.UNKNOWN_SCHEMA],
    [envelope(1, libraryOf("A"), { version: 2 }), E.UNSUPPORTED_VERSION],
    [envelope(1, libraryOf("A"), { version: "1" }), E.INVALID_ENVELOPE],
    [envelope(1, libraryOf("A"), { extra: true }), E.INVALID_ENVELOPE],
    [envelope(1, libraryOf("A"), { warnings: [] }), E.INVALID_ENVELOPE],
    [envelope(0), E.INVALID_REVISION],
    [envelope(1.5), E.INVALID_REVISION],
    [envelope(1, { version: 2, templates: [] }), E.INVALID_LIBRARY],
    [envelope(1, tooMany), E.INVALID_LIBRARY],
    [envelope(1, { version: 1, templates: [template("A"), template("A")] }), E.INVALID_LIBRARY],
    [envelope(1, { version: 1, templates: [template("A", { name: "\ud800" })] }), E.INVALID_LIBRARY],
    [envelope(1).replace('"period":20', '"__proto__":{"polluted":1}'), E.INVALID_LIBRARY],
    ["x".repeat(INDICATOR_TEMPLATE_STORAGE_MAX_CHARS + 1), E.PAYLOAD_TOO_LARGE],
  ];
  for (const [raw, code] of cases) {
    const storage = new MemoryStorage({ [KEY]: raw });
    const result = loadIndicatorTemplates(storage);
    assert.equal(result.source, "empty", code);
    assert.equal(result.warnings[0].code, code, raw.slice(0, 80));
    assert.equal(storage.map.get(CORRUPT), raw);
  }
  assert.equal({}.polluted, undefined);
});

test("save rejects invalid or oversized libraries without writing", () => {
  const getter = Object.defineProperty({ version: 1 }, "templates", { get() { throw new Error("getter"); }, enumerable: true });
  for (const bad of [null, { version: 2, templates: [] }, { version: 1, templates: [template("A"), template("A")] }, getter, new Proxy({ version: 1, templates: [] }, {})]) {
    const storage = new MemoryStorage({ [KEY]: envelope(1) });
    const before = storage.snapshot();
    const result = saveIndicatorTemplates(storage, bad);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, E.INVALID_LIBRARY);
    assert.deepEqual(storage.mutations(), []);
    assert.equal(storage.snapshot(), before);
  }
  const quotes = '"'.repeat(4000);
  const indicators = Array.from({ length: 30 }, (_, index) => ({ definitionId: `I${index}`, settings: { a: quotes, b: quotes, c: quotes, d: quotes } }));
  const heavy = { version: 1, templates: Array.from({ length: 10 }, (_, index) => ({ ...template(`H${index}`), indicators })) };
  const storage = new MemoryStorage();
  assert.equal(saveIndicatorTemplates(storage, heavy).error.code, E.PAYLOAD_TOO_LARGE);
  assert.deepEqual(storage.mutations(), []);
});

test("unreadable copies block save and promotion but load still succeeds", () => {
  const storage = new MemoryStorage({ [STAGED]: envelope(2, libraryOf("B")) }, { get: (key) => key === KEY });
  const loaded = loadIndicatorTemplates(storage);
  assert.equal(loaded.source, "staged");
  assert.deepEqual(warningCodes(loaded), [E.READ_FAILED, E.STAGED_RECOVERED, E.PROMOTE_FAILED]);
  assert.equal(storage.map.has(STAGED), true);
  for (const faulted of [KEY, STAGED]) {
    const blocked = new MemoryStorage({ [KEY]: "{corrupt" }, { get: (key) => key === faulted });
    assert.equal(saveIndicatorTemplates(blocked, libraryOf("C")).error.code, E.READ_FAILED);
    assert.deepEqual(blocked.mutations(), []);
  }
});

test("load and save never throw for missing or hostile storage", () => {
  const throwingProxy = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("trap"); }, getPrototypeOf() { throw new Error("trap"); } });
  const accessorStorage = Object.defineProperty({ setItem() {}, removeItem() {} }, "getItem", { get() { throw new Error("getter must not run"); } });
  const throwingStorage = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  for (const storage of [undefined, null, 1, "x", {}, { getItem: 1 }, throwingProxy, accessorStorage, throwingStorage]) {
    const loaded = loadIndicatorTemplates(storage);
    assert.equal(loaded.source, "empty");
    assert.deepEqual(loaded.library.templates, []);
    const saved = saveIndicatorTemplates(storage, libraryOf("A"));
    assert.equal(saved.ok, false);
    assert.ok([E.STORAGE_UNAVAILABLE, E.READ_FAILED].includes(saved.error.code));
  }
  const hostile = { get length() { throw new Error("getter must not run"); }, toString() { throw new Error("toString must not run"); } };
  const objectValues = { getItem: () => hostile, setItem() {}, removeItem() {} };
  assert.deepEqual(warningCodes(loadIndicatorTemplates(objectValues)), [E.NON_STRING_VALUE, E.NON_STRING_VALUE]);
  assert.equal(saveIndicatorTemplates(objectValues, libraryOf("A")).ok, true);
});

test("save does not mutate its input and repeated runs produce identical bytes", () => {
  const input = { version: 1, templates: [{ ...template("A"), name: "  Alpha  " }] };
  const copy = JSON.stringify(input);
  const run = () => { const storage = new MemoryStorage(); saveIndicatorTemplates(storage, input); return storage.snapshot(); };
  const first = run();
  assert.equal(JSON.stringify(input), copy);
  assert.equal(run(), first);
  assert.equal(saveIndicatorTemplates(new MemoryStorage(), input).library.templates[0].name, "Alpha");
});
