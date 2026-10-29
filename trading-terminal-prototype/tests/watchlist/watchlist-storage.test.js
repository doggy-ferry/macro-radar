import test from "node:test";
import assert from "node:assert/strict";
import {
  WATCHLIST_STORAGE_CORRUPT_KEY, WATCHLIST_STORAGE_ERRORS, WATCHLIST_STORAGE_KEY, WATCHLIST_STORAGE_MAX_CHARS,
  WATCHLIST_STORAGE_SCHEMA, WATCHLIST_STORAGE_STAGED_KEY, loadWatchlist, saveWatchlist,
} from "../../src/watchlist/watchlist-storage.js";
import { DEFAULT_WATCHLIST, WATCHLIST_LIMIT, addWatchlistEntry, createWatchlist, moveWatchlistEntry, removeWatchlistEntry } from "../../src/watchlist/watchlist.js";

const E = WATCHLIST_STORAGE_ERRORS;
const KEY = WATCHLIST_STORAGE_KEY;
const STAGED = WATCHLIST_STORAGE_STAGED_KEY;
const CORRUPT = WATCHLIST_STORAGE_CORRUPT_KEY;

const entry = (code, extra = {}) => ({ code, name: `${code} name`, exchange: "NASDAQ", ...extra });
const listOf = (...codes) => createWatchlist(codes.map((code) => entry(code)));
const codesOf = (watchlist) => watchlist.entries.map((item) => item.code);
const envelope = (revision, watchlist = listOf("A"), extra = {}) => JSON.stringify({ schema: WATCHLIST_STORAGE_SCHEMA, version: 1, revision, watchlist, ...extra });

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
    if (this.faults.set?.(key, value)) { const error = new Error("quota"); error.name = "QuotaExceededError"; throw error; }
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
const warningCodes = (result) => result.warnings.map((item) => item.code);

test("first run returns the default list without writing", () => {
  const storage = new MemoryStorage();
  const result = loadWatchlist(storage);
  assert.equal(result.source, "default");
  assert.equal(result.revision, 0);
  assert.equal(result.watchlist, DEFAULT_WATCHLIST);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(storage.mutations(), []);
  assertDeepFrozen(result);
});

test("save writes staged before canonical, then removes staged", () => {
  const storage = new MemoryStorage();
  const result = saveWatchlist(storage, listOf("A", "B"));
  assert.equal(result.ok, true);
  assert.equal(result.revision, 1);
  assert.deepEqual(codesOf(result.watchlist), ["A", "B"]);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assert.equal(storage.map.has(STAGED), false);
  assertDeepFrozen(result);
  const loaded = loadWatchlist(storage);
  assert.equal(loaded.source, "canonical");
  assert.equal(loaded.revision, 1);
  assert.deepEqual(loaded.watchlist, result.watchlist);
});

test("serialization is canonical, deterministic and omits quotes and unknown fields", () => {
  const storage = new MemoryStorage();
  const watchlist = { version: 1, entries: [{ code: "BTCUSD", providerCode: "BTC-USD", name: "Bitcoin", exchange: "CRYPTO", type: "加密货币", aliases: "比特币", price: 1, change: 2, extra: "x" }] };
  saveWatchlist(storage, watchlist);
  assert.equal(storage.map.get(KEY), '{"schema":"northstar.watchlist","version":1,"revision":1,"watchlist":{"version":1,"entries":[{"code":"BTCUSD","providerCode":"BTC-USD","name":"Bitcoin","exchange":"CRYPTO","type":"加密货币","aliases":"比特币"}]}}');
  const original = Object.prototype.toJSON;
  try {
    // eslint-disable-next-line no-extend-native
    Object.defineProperty(Object.prototype, "toJSON", { value: () => "polluted", configurable: true, writable: true });
    const second = new MemoryStorage();
    saveWatchlist(second, watchlist);
    assert.equal(second.map.get(KEY), storage.map.get(KEY));
  } finally {
    if (original === undefined) delete Object.prototype.toJSON;
  }
});

test("dynamic remote metadata survives a reload intact", () => {
  const storage = new MemoryStorage();
  const remote = { code: "7203.T", providerCode: "7203.T", name: "Toyota Motor Corporation", exchange: "Tokyo", type: "EQUITY" };
  const fx = { code: "USDJPY", providerCode: "JPY=X", name: "U.S. Dollar / Japanese Yen", exchange: "FX", type: "外汇", aliases: "美元 日元" };
  const next = addWatchlistEntry(addWatchlistEntry(DEFAULT_WATCHLIST, remote), fx);
  assert.equal(saveWatchlist(storage, next).ok, true);
  const loaded = loadWatchlist(storage).watchlist;
  assert.deepEqual(loaded.entries.at(-2), { code: "7203.T", name: "Toyota Motor Corporation", exchange: "Tokyo", type: "EQUITY" });
  assert.deepEqual(loaded.entries.at(-1), fx);
  assert.equal(loaded.entries.length, 12);
});

test("reorder and removal persist; empty list stays empty after reload", () => {
  const storage = new MemoryStorage();
  saveWatchlist(storage, moveWatchlistEntry(DEFAULT_WATCHLIST, "AAPL", 0));
  assert.deepEqual(codesOf(loadWatchlist(storage).watchlist).slice(0, 2), ["AAPL", "NVDA"]);
  let current = loadWatchlist(storage).watchlist;
  for (const code of codesOf(current)) current = removeWatchlistEntry(current, code);
  const saved = saveWatchlist(storage, current);
  assert.equal(saved.ok, true);
  const loaded = loadWatchlist(storage);
  assert.equal(loaded.source, "canonical");
  assert.deepEqual(loaded.watchlist.entries, []);
});

test("revision increments monotonically from the highest valid copy", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(4), [STAGED]: envelope(9, listOf("B")) });
  const result = saveWatchlist(storage, listOf("C"));
  assert.equal(result.revision, 10);
  assert.equal(loadWatchlist(storage).revision, 10);
  assert.equal(saveWatchlist(storage, listOf("D")).revision, 11);
});

test("staged write failure leaves canonical untouched", () => {
  const before = envelope(3, listOf("A"));
  const storage = new MemoryStorage({ [KEY]: before }, { set: (key) => key === STAGED });
  const result = saveWatchlist(storage, listOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.STAGED_WRITE_FAILED);
  assert.equal(result.watchlist, null);
  assert.equal(storage.map.get(KEY), before);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`]);
  assert.deepEqual(codesOf(loadWatchlist(storage).watchlist), ["A"]);
});

test("canonical write failure rolls staged back so the failed change never reappears", () => {
  const before = envelope(3, listOf("A"));
  const storage = new MemoryStorage({ [KEY]: before }, { set: (key) => key === KEY });
  const result = saveWatchlist(storage, listOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assert.deepEqual(storage.mutations(), [`set ${STAGED}`, `set ${KEY}`, `remove ${STAGED}`]);
  assert.equal(storage.map.has(STAGED), false);
  assert.equal(storage.map.get(KEY), before);
  storage.faults = {};
  assert.deepEqual(codesOf(loadWatchlist(storage).watchlist), ["A"]);
});

test("canonical write failure restores a pre-existing staged copy byte-for-byte", () => {
  const priorStaged = envelope(5, listOf("S"));
  let stagedWrites = 0;
  const storage = new MemoryStorage({ [KEY]: envelope(4, listOf("A")), [STAGED]: priorStaged }, {
    set: (key) => key === KEY,
  });
  const originalSet = storage.setItem.bind(storage);
  storage.setItem = (key, value) => { if (key === STAGED) stagedWrites += 1; return originalSet(key, value); };
  const result = saveWatchlist(storage, listOf("Z"));
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assert.equal(stagedWrites, 2);
  assert.equal(storage.map.get(STAGED), priorStaged);
});

test("rollback failure is reported explicitly", () => {
  const storage = new MemoryStorage({}, { set: (key) => key === KEY, remove: (key) => key === STAGED });
  const result = saveWatchlist(storage, listOf("Z"));
  assert.equal(result.ok, false);
  assert.equal(result.error.code, E.CANONICAL_WRITE_FAILED);
  assert.match(result.error.message, /刷新/);
  assert.deepEqual(warningCodes(result), [E.ROLLBACK_FAILED]);
});

test("interrupted write (staged newer than canonical) is recovered and promoted", () => {
  const stagedRaw = envelope(6, listOf("NEW"));
  const storage = new MemoryStorage({ [KEY]: envelope(5, listOf("OLD")), [STAGED]: stagedRaw });
  const result = loadWatchlist(storage);
  assert.equal(result.source, "staged");
  assert.equal(result.revision, 6);
  assert.deepEqual(codesOf(result.watchlist), ["NEW"]);
  assert.deepEqual(warningCodes(result), [E.STAGED_RECOVERED]);
  assert.equal(storage.map.get(KEY), stagedRaw);
  assert.equal(storage.map.has(STAGED), false);
});

test("stale or equal staged copies lose to canonical and are cleaned up", () => {
  for (const stagedRevision of [4, 5]) {
    const storage = new MemoryStorage({ [KEY]: envelope(5, listOf("CANON")), [STAGED]: envelope(stagedRevision, listOf("STAGE")) });
    const result = loadWatchlist(storage);
    assert.equal(result.source, "canonical");
    assert.deepEqual(codesOf(result.watchlist), ["CANON"]);
    assert.equal(storage.map.has(STAGED), false);
  }
});

test("corrupt canonical is backed up and falls back to staged when valid", () => {
  const storage = new MemoryStorage({ [KEY]: "{not json", [STAGED]: envelope(2, listOf("B")) });
  const result = loadWatchlist(storage);
  assert.equal(result.source, "staged");
  assert.deepEqual(codesOf(result.watchlist), ["B"]);
  assert.equal(storage.map.get(CORRUPT), "{not json");
  assert.deepEqual(warningCodes(result), [E.MALFORMED_JSON, E.CORRUPT_BACKED_UP, E.STAGED_RECOVERED]);
  // The backup is written before promotion overwrites canonical.
  assert.deepEqual(storage.mutations(), [`set ${CORRUPT}`, `set ${KEY}`, `remove ${STAGED}`]);
});

test("corrupt canonical without staged backs up and returns defaults; next save keeps backup", () => {
  const corrupt = envelope(3, { version: 1, entries: [entry("A"), entry("A")] });
  const storage = new MemoryStorage({ [KEY]: corrupt });
  const result = loadWatchlist(storage);
  assert.equal(result.source, "default");
  assert.equal(result.watchlist, DEFAULT_WATCHLIST);
  assert.deepEqual(warningCodes(result), [E.INVALID_WATCHLIST, E.CORRUPT_BACKED_UP]);
  assert.equal(storage.map.get(CORRUPT), corrupt);
  assert.equal(saveWatchlist(storage, result.watchlist).revision, 1);
  assert.equal(storage.map.get(CORRUPT), corrupt);
  assert.equal(loadWatchlist(storage).source, "canonical");
});

test("backup failure is a warning only", () => {
  const storage = new MemoryStorage({ [KEY]: "garbage" }, { set: (key) => key === CORRUPT });
  const result = loadWatchlist(storage);
  assert.equal(result.source, "default");
  assert.deepEqual(warningCodes(result), [E.MALFORMED_JSON, E.BACKUP_FAILED]);
});

test("each envelope defect is classified", () => {
  const cases = [
    [JSON.stringify([1]), E.INVALID_ENVELOPE],
    [JSON.stringify({ version: 1, revision: 1, watchlist: listOf("A") }), E.INVALID_ENVELOPE],
    [envelope(1, listOf("A"), { schema: "other" }), E.UNKNOWN_SCHEMA],
    [envelope(1, listOf("A"), { version: 2 }), E.UNSUPPORTED_VERSION],
    [envelope(1, listOf("A"), { version: "1" }), E.INVALID_ENVELOPE],
    [envelope(1, listOf("A"), { extra: true }), E.INVALID_ENVELOPE],
    [envelope(0), E.INVALID_REVISION],
    [envelope(1.5), E.INVALID_REVISION],
    [envelope(1, { version: 1, entries: [{ code: "A" }] }), E.INVALID_WATCHLIST],
    [envelope(1, { version: 1, entries: Array.from({ length: WATCHLIST_LIMIT + 1 }, (_, i) => entry(`S${i}`)) }), E.INVALID_WATCHLIST],
    [envelope(1, { version: 1, entries: [entry("A", { name: "\ud800" })] }), E.INVALID_WATCHLIST],
    ["x".repeat(WATCHLIST_STORAGE_MAX_CHARS + 1), E.PAYLOAD_TOO_LARGE],
  ];
  for (const [raw, code] of cases) {
    const result = loadWatchlist(new MemoryStorage({ [KEY]: raw }));
    assert.equal(result.source, "default", code);
    assert.equal(result.warnings[0].code, code, raw.slice(0, 80));
  }
});

test("non-string storage values are ignored and not backed up", () => {
  const storage = { getItem: (key) => (key === KEY ? 42 : null), setItem() { throw new Error("no"); }, removeItem() {} };
  const result = loadWatchlist(storage);
  assert.equal(result.source, "default");
  assert.deepEqual(warningCodes(result), [E.NON_STRING_VALUE]);
});

test("unreadable canonical blocks save and promotion but load still succeeds", () => {
  const storage = new MemoryStorage({ [STAGED]: envelope(2, listOf("B")) }, { get: (key) => key === KEY });
  const loaded = loadWatchlist(storage);
  assert.equal(loaded.source, "staged");
  assert.deepEqual(warningCodes(loaded), [E.READ_FAILED, E.STAGED_RECOVERED, E.PROMOTE_FAILED]);
  assert.equal(storage.map.has(STAGED), true);
  const saved = saveWatchlist(storage, listOf("C"));
  assert.equal(saved.ok, false);
  assert.equal(saved.error.code, E.READ_FAILED);
  assert.deepEqual(storage.mutations(), []);
});

test("save rejects invalid watchlists without writing", () => {
  for (const bad of [null, { version: 1, entries: [entry("A"), entry("A")] }, { version: 2, entries: [] }, Object.defineProperty({ version: 1 }, "entries", { get() { throw new Error("getter"); }, enumerable: true })]) {
    const storage = new MemoryStorage();
    const result = saveWatchlist(storage, bad);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, E.INVALID_WATCHLIST);
    assert.deepEqual(storage.mutations(), []);
  }
});

test("save does not mutate its input", () => {
  const input = { version: 1, entries: [{ code: " A ", name: " Alpha ", exchange: "NASDAQ", price: 1 }] };
  const copy = JSON.stringify(input);
  const result = saveWatchlist(new MemoryStorage(), input);
  assert.equal(JSON.stringify(input), copy);
  assert.deepEqual(result.watchlist.entries[0], { code: "A", name: "Alpha", exchange: "NASDAQ" });
});

test("revision overflow is refused", () => {
  const storage = new MemoryStorage({ [KEY]: envelope(Number.MAX_SAFE_INTEGER) });
  const result = saveWatchlist(storage, listOf("A"));
  assert.equal(result.error.code, E.REVISION_OVERFLOW);
});

test("load and save never throw for missing or hostile storage", () => {
  const throwingProxy = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("trap"); }, getPrototypeOf() { throw new Error("trap"); } });
  const accessorStorage = Object.defineProperty({ setItem() {}, removeItem() {} }, "getItem", { get() { throw new Error("getter must not run"); } });
  const throwingStorage = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  for (const storage of [undefined, null, 1, "x", {}, { getItem: 1 }, throwingProxy, accessorStorage, throwingStorage]) {
    const loaded = loadWatchlist(storage);
    assert.equal(loaded.source, "default");
    assert.equal(loaded.watchlist, DEFAULT_WATCHLIST);
    const saved = saveWatchlist(storage, listOf("A"));
    assert.equal(saved.ok, false);
    assert.ok([E.STORAGE_UNAVAILABLE, E.READ_FAILED].includes(saved.error.code));
  }
});

test("getItem returning hostile objects never invokes getters", () => {
  const hostile = { get length() { throw new Error("getter must not run"); }, toString() { throw new Error("toString must not run"); } };
  const storage = { getItem: () => hostile, setItem() {}, removeItem() {} };
  assert.equal(loadWatchlist(storage).source, "default");
  assert.equal(saveWatchlist(storage, listOf("A")).ok, true);
});
